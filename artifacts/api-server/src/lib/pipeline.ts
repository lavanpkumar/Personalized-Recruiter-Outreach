import { randomUUID } from "node:crypto";
import { db, outreachRuns, deletedRunUsage } from "@workspace/db";
import { and, count, desc, eq, gte, lt, inArray, sql } from "drizzle-orm";
import type { Run, RunEvent, RunInput } from "@workspace/api-zod";
import { GetRunResponse, ConfirmRunDraftBody } from "@workspace/api-zod";
import type { DraftApproval } from "@workspace/api-zod";
import { draftMessage } from "./gmail";
import { publicUrl, normalizeCompanyHints, type CompanyHints } from "./public-page";
import { performStep } from "./provider-steps";
import { PipelineError } from "./pipeline-error";
import { logger } from "./logger";
import { requireLiveIdentity, type ServiceAccess } from "./access";

export const stepNames = ["Ingest link & resume", "Scrape job details", "Find role-specific recruiters", "Generate outreach with Gemini", "Prepare Gmail draft"];
let active = 0;
const draftLocks = new Set<string>();

export function awaitingRecruiterSelection(run: Run): boolean {
  return run.status === "waiting" && run.steps[2]?.status === "completed" &&
    run.steps[3]?.status === "waiting" && Boolean(run.recruiterContacts?.length) && !run.selectedRecruiter;
}

export function awaitingDraftApproval(run: Run): boolean {
  return run.mode === "live" && run.status === "waiting" && run.steps[4]?.status === "waiting" &&
    run.steps[4]?.output?.approvalRequired === true && run.steps[3]?.status === "completed";
}

export function validateInput(input: RunInput): RunInput {
  publicUrl(input.jobUrl);
  const resumeText = input.resumeText.trim();
  if (resumeText.length < 40 || resumeText.length > 50000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/.test(resumeText)) {
    throw new PipelineError("INVALID_RESUME", "Provide 40–50,000 characters of plain-text resume content. PDF, DOCX and binary files are not supported.");
  }
  if (input.mode === "live" && input.demoFailureStep !== undefined) throw new PipelineError("INVALID_MODE", "Intentional failure injection is only available in demo mode.");
  if (input.demoFailureStep !== undefined && !Number.isInteger(input.demoFailureStep)) throw new PipelineError("INVALID_STEP", "Choose a whole-number demo failure step.");
  return { ...input, resumeText, ...normalizeCompanyHints(input) };
}

export async function getRun(id: string, ownerId: string): Promise<Run | null> {
  const [row] = await db.select().from(outreachRuns).where(and(eq(outreachRuns.id, id), eq(outreachRuns.ownerId, ownerId)));
  return row ? GetRunResponse.parse(row.snapshot) : null;
}
export async function listRuns(ownerId: string): Promise<Run[]> {
  const rows = await db.select({ snapshot: outreachRuns.snapshot }).from(outreachRuns).where(eq(outreachRuns.ownerId, ownerId)).orderBy(desc(outreachRuns.createdAt)).limit(100);
  return rows.map(row => GetRunResponse.parse(row.snapshot));
}
export async function deleteRuns(ownerId: string, id?: string): Promise<void> {
  await db.transaction(async tx => {
    const owned = id ? and(eq(outreachRuns.ownerId, ownerId), eq(outreachRuns.id, id)) : eq(outreachRuns.ownerId, ownerId);
    // Lock exactly the rows being deleted, and delete that set only. A concurrently
    // created run must not slip into a later broad DELETE without an active check.
    const rows = await tx.select().from(outreachRuns).where(owned).for("update");
    if (id && rows.length === 0) throw new PipelineError("NOT_FOUND", "Run not found.");
    if (rows.some(row => !["completed", "failed"].includes(GetRunResponse.parse(row.snapshot).status))) {
      throw new PipelineError("RUN_ACTIVE", "Wait for all selected runs to finish before deleting. Nothing was deleted.");
    }
    const dayStart = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await tx.delete(deletedRunUsage).where(lt(deletedRunUsage.createdAt, dayStart));
    const recent = rows.filter(row => row.createdAt >= dayStart);
    if (recent.length) await tx.insert(deletedRunUsage).values(recent.map(row => ({
      id: row.id, ownerId: row.ownerId, mode: GetRunResponse.parse(row.snapshot).mode, createdAt: row.createdAt,
    })));
    if (rows.length) await tx.delete(outreachRuns).where(and(eq(outreachRuns.ownerId, ownerId), inArray(outreachRuns.id, rows.map(row => row.id))));
  });
}
async function save(run: Run): Promise<void> {
  run.updatedAt = new Date().toISOString();
  await db.update(outreachRuns).set({ snapshot: run }).where(eq(outreachRuns.id, run.id));
}
async function emit(run: Run, type: RunEvent["type"], step: number, message: string, extra: Partial<RunEvent> = {}): Promise<void> {
  run.events.push({ runId: run.id, eventId: run.events.length + 1, step, type, timestamp: new Date().toISOString(), message, ...extra });
  await save(run);
}
async function fail(run: Run, error: PipelineError): Promise<void> {
  const current = run.steps.find(s => s.status === "running") ?? run.steps.find(s => s.status === "waiting");
  if (current) {
    current.status = "failed";
    current.error = error.message;
    current.durationMs = current.startedAt ? Math.max(0, Date.now() - Date.parse(current.startedAt)) : 0;
    await emit(run, "step_failed", current.step, error.message, { durationMs: current.durationMs, errorCode: error.code });
  }
  for (const step of run.steps.filter(s => s.status === "waiting")) {
    step.status = "skipped";
    step.error = "Skipped because an earlier step failed.";
    await emit(run, "step_skipped", step.step, step.error);
  }
  run.status = "failed";
  await emit(run, "run_failed", 0, error.message, { errorCode: error.code, durationMs: Date.now() - Date.parse(run.createdAt) });
}

export async function recoverInterruptedRuns(): Promise<void> {
  // Query all nonterminal snapshots, including runs outside the history display window.
  const rows = await db.select().from(outreachRuns);
  for (const row of rows) {
    const run = GetRunResponse.parse(row.snapshot);
    if (awaitingDraftApproval(run) || awaitingRecruiterSelection(run)) continue;
    if (run.status === "running" || run.status === "waiting") {
      await fail(run, new PipelineError("SERVER_RESTARTED", run.mode === "live" && run.steps[4]?.startedAt
        ? "The server restarted during Gmail draft creation. A draft may exist; check Gmail Drafts before starting another run. No email was sent."
        : "The server restarted during this run. Retry to start a new attempt; no email was sent."));
    }
  }
}

export async function createRun(raw: RunInput, ownerId: string, retryOf?: string, access?: ServiceAccess): Promise<Run> {
  const input = validateInput(raw);
  if (input.mode === "live") requireLiveIdentity(access);
  if (active >= 3) throw new PipelineError("BUSY", "Three runs are already executing. Wait for one to finish.");
  active++;
  try {
    // Persisted quotas bound live API usage, even if cookies are reset.
    const dayStart = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [sessionCount] = await db.select({ total: count() }).from(outreachRuns).where(and(eq(outreachRuns.ownerId, ownerId), gte(outreachRuns.createdAt, dayStart)));
    const [deletedSessionCount] = await db.select({ total: count() }).from(deletedRunUsage).where(and(eq(deletedRunUsage.ownerId, ownerId), gte(deletedRunUsage.createdAt, dayStart)));
    if (sessionCount!.total + deletedSessionCount!.total >= 50) throw new PipelineError("RATE_LIMIT", "This browser session has reached its 50-run daily limit.");
    if (input.mode === "live") {
      const [liveCount] = await db.select({ total: count() }).from(outreachRuns).where(and(gte(outreachRuns.createdAt, dayStart), sql`${outreachRuns.snapshot}->>'mode' = 'live'`));
      const [deletedLiveCount] = await db.select({ total: count() }).from(deletedRunUsage).where(and(gte(deletedRunUsage.createdAt, dayStart), eq(deletedRunUsage.mode, "live")));
      if (liveCount!.total + deletedLiveCount!.total >= 25) throw new PipelineError("RATE_LIMIT", "The workspace has reached its 25-live-run daily safety limit. Try demo mode or return tomorrow.");
    }
    const now = new Date().toISOString();
    const run: Run = {
      id: randomUUID(), jobUrl: input.jobUrl, mode: input.mode, status: "waiting",
      createdAt: now, updatedAt: now, retryOf: retryOf ?? null,
      steps: stepNames.map((name, i) => ({ name, step: i + 1, status: "waiting" })), events: [],
    };
    run.events.push({ runId: run.id, eventId: 1, step: 0, type: "run_created", timestamp: now, message: `${input.mode === "demo" ? "Simulated demo" : "Live"} run created. No email will be sent.` });
    await db.insert(outreachRuns).values({ id: run.id, ownerId, input, snapshot: run });
    const response = structuredClone(run);
    void execute(run, input, access).catch(() => {
      logger.error({ runId: run.id }, "Pipeline persistence failed; restart recovery will mark the run interrupted");
    }).finally(() => { active--; });
    return response;
  } catch (error) { active--; throw error; }
}
export async function retryRun(id: string, ownerId: string, access?: ServiceAccess, corrections: CompanyHints = {}): Promise<Run> {
  const [row] = await db.select().from(outreachRuns).where(and(eq(outreachRuns.id, id), eq(outreachRuns.ownerId, ownerId)));
  if (!row) throw new PipelineError("NOT_FOUND", "Run not found.");
  if (GetRunResponse.parse(row.snapshot).status !== "failed") throw new PipelineError("NOT_FAILED", "Only failed runs can be retried.");
  const previous = GetRunResponse.parse(row.snapshot);
  if (previous.mode === "live" && previous.steps[4]?.startedAt) throw new PipelineError("CHECK_GMAIL_DRAFTS", "Draft creation was already attempted. Check Gmail Drafts before manually starting a new run to avoid duplicate drafts.");
  const input = row.input as RunInput;
  const hints = normalizeCompanyHints(corrections);
  return createRun({ jobUrl: input.jobUrl, resumeText: input.resumeText, mode: input.mode,
    companyName: hints.companyName ?? input.companyName,
    companyDomain: hints.companyDomain ?? (hints.companyName ? undefined : input.companyDomain),
  }, ownerId, id, access);
}

export async function selectRecruiter(id: string, ownerId: string, contactId: string, access?: ServiceAccess): Promise<Run> {
  if (active >= 3) throw new PipelineError("BUSY", "Three runs are already executing. Wait for one to finish.");
  active++;
  let handedOff = false;
  try {
    const { run, input } = await db.transaction(async tx => {
      const [row] = await tx.select().from(outreachRuns)
        .where(and(eq(outreachRuns.id, id), eq(outreachRuns.ownerId, ownerId))).for("update");
      if (!row) throw new PipelineError("NOT_FOUND", "Run not found.");
      const run = GetRunResponse.parse(row.snapshot);
      if (run.mode === "live") requireLiveIdentity(access);
      if (!awaitingRecruiterSelection(run)) throw new PipelineError("RECRUITER_NOT_WAITING", "This run is not awaiting a recruiter. Refresh to see its current state.");
      const contact = run.recruiterContacts!.find(c => c.id === contactId);
      if (!contact) throw new PipelineError("INVALID_CONTACT", "Choose a contact returned for this run. No address can be supplied or invented.");
      run.selectedRecruiter = contact;
      run.steps[2]!.output = { ...run.steps[2]!.output, ...contact };
      run.status = "running";
      run.updatedAt = new Date().toISOString();
      run.events.push({ runId: id, eventId: run.events.length + 1, step: 3, type: "recruiter_selected",
        timestamp: run.updatedAt, message: `${run.mode === "demo" ? "Simulated recruiter" : "Recruiter"} selected. Email generation can now begin. Nothing has been sent.` });
      await tx.update(outreachRuns).set({ snapshot: run }).where(eq(outreachRuns.id, id));
      return { run, input: row.input as RunInput };
    });
    const response = structuredClone(run);
    handedOff = true;
    void execute(run, input, access, 4).catch(() => {
      logger.error({ runId: id }, "Selected recruiter generation result could not be persisted");
    }).finally(() => { active--; });
    return response;
  } finally {
    if (!handedOff) active--;
  }
}

export async function confirmDraft(id: string, ownerId: string, approval: DraftApproval, access?: ServiceAccess): Promise<Run> {
  requireLiveIdentity(access);
  if (draftLocks.has(id)) throw new PipelineError("DRAFT_BUSY", "Draft creation is already being processed.");
  if (active >= 3) throw new PipelineError("BUSY", "Three runs are already executing. Wait for one to finish.");
  draftLocks.add(id);
  active++;
  let handedOff = false;
  try {
    const run = await db.transaction(async tx => {
      const [row] = await tx.select().from(outreachRuns)
        .where(and(eq(outreachRuns.id, id), eq(outreachRuns.ownerId, ownerId))).for("update");
      if (!row) throw new PipelineError("NOT_FOUND", "Run not found.");
      const run = GetRunResponse.parse(row.snapshot);
      if (!awaitingDraftApproval(run)) throw new PipelineError("DRAFT_NOT_WAITING", "This run is not awaiting draft approval. Refresh to see its current state.");
      const parsed = ConfirmRunDraftBody.safeParse(approval);
      if (!parsed.success) throw new PipelineError("INVALID_EMAIL", "Confirm a valid recipient, subject and body. No Gmail request was made.");
      const { to, subject, body } = parsed.data;
      // Validate before claiming the write; never substitute the generated content.
      draftMessage(id, { to, subject, body });
      const step = run.steps[4]!;
      step.output = { to, subject, body, approved: true, approvalRequired: false };
      step.status = "running";
      step.startedAt = new Date().toISOString();
      run.status = "running";
      run.updatedAt = step.startedAt;
      run.events.push({ runId: id, eventId: run.events.length + 1, step: 5, type: "step_started",
        timestamp: step.startedAt, message: "Reviewed recipient and email confirmed. Creating a Gmail draft; no email will be sent." });
      // Persist the reviewed content and claim atomically, including across server processes.
      await tx.update(outreachRuns).set({ snapshot: run }).where(eq(outreachRuns.id, id));
      return run;
    });
    const step = run.steps[4]!;
    const response = structuredClone(run);
    // Load no resume data for this step: only the already-reviewed email is used.
    handedOff = true;
    void (async () => {
      try {
        step.output = await performStep(5, { jobUrl: run.jobUrl, resumeText: "", mode: "live" }, run, access);
        step.status = "completed";
        step.durationMs = Date.now() - Date.parse(step.startedAt!);
        const saved = step.output?.draftCreated === true;
        await emit(run, "step_completed", 5, saved ? "Gmail draft saved. No email was sent." : "Reviewed outreach finalized and ready to copy or open in Gmail Compose. No email was sent.", { durationMs: step.durationMs });
        run.status = "completed";
        await emit(run, "run_completed", 0, saved ? "Live run finished. Review the saved draft in the connected Gmail account. No email was sent." : "Live run finished. Copy your reviewed email or open Gmail Compose to send manually. No email was sent.", { durationMs: Date.now() - Date.parse(run.createdAt) });
      } catch (error) {
        // Preserve successful output if persistence failed after Gmail accepted it.
        if (step.output?.draftCreated === true) step.status = "running";
        await fail(run, error instanceof PipelineError ? error : new PipelineError("GMAIL_DRAFT_UNCERTAIN", "Draft creation or its saved result was interrupted. Check Gmail Drafts before trying again. No email was sent."));
      }
    })().catch(() => {
      logger.error({ runId: id }, "Draft result could not be persisted; check Gmail before retrying");
    }).finally(() => { draftLocks.delete(id); active--; });
    return response;
  } finally {
    if (!handedOff) { draftLocks.delete(id); active--; }
  }
}

async function execute(run: Run, input: RunInput, access?: ServiceAccess, fromStep = 1): Promise<void> {
  try {
    run.status = "running";
    if (fromStep === 1) await emit(run, "run_started", 0, "Sequential execution started.");
    for (const step of run.steps.filter(s => s.step >= fromStep)) {
      if (input.mode === "live" && step.step === 5) {
        run.status = "waiting";
        step.output = { approvalRequired: true, to: run.selectedRecruiter!.email, subject: run.steps[3]!.output!.subject, body: run.steps[3]!.output!.body };
        await emit(run, "draft_confirmation_required", 5, "Review the recipient and generated email, then confirm to finalize your draft. Nothing has been sent.");
        return;
      }
      step.status = "running";
      step.startedAt = new Date().toISOString();
      await emit(run, "step_started", step.step, step.name);
      if (input.mode === "demo") await new Promise(resolve => setTimeout(resolve, 750));
      if (input.mode === "demo" && input.demoFailureStep === step.step) {
        throw new PipelineError("DEMO_FAILURE", `Intentional demo failure at step ${step.step}. Retry clears this simulated failure.`);
      }
      step.output = await performStep(step.step, input, run, access);
      if (step.step === 3) {
        run.recruiterContacts = GetRunResponse.shape.recruiterContacts.parse(step.output.contacts);
        if (!run.recruiterContacts?.length) throw new PipelineError("NO_RECRUITER", "No suitable returned recruiter is available. No contact was invented.");
      }
      step.status = "completed";
      step.durationMs = Date.now() - Date.parse(step.startedAt);
      await emit(run, "step_completed", step.step, `${step.name} completed${input.mode === "demo" ? " (simulated)" : ""}.`, { durationMs: step.durationMs });
      if (step.step === 3) {
        run.status = "waiting";
        await emit(run, "recruiter_selection_required", 3, `${input.mode === "demo" ? "Choose a fictional demo contact" : "Choose a matched recruiter contact"} before Gemini generates outreach. No email has been generated or sent.`);
        return;
      }
    }
    run.status = "completed";
    await emit(run, "run_completed", 0, "Demo finished. All provider outputs were simulated; no Gmail draft was created and no email was sent.", { durationMs: Date.now() - Date.parse(run.createdAt) });
  } catch (error) {
    await fail(run, error instanceof PipelineError ? error : new PipelineError("INTERNAL_ERROR", "This step could not finish. Retry the run; no email was sent."));
  }
}

