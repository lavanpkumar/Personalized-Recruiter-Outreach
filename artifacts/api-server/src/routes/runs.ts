import { Router, type IRouter } from "express";
import { CreateRunBody, CreateRunResponse, GetRunParams, GetRunResponse, ListRunsResponse, RetryRunResponse, RetryRunBody, ConfirmRunDraftBody, DeleteRunParams, SelectRunRecruiterBody } from "@workspace/api-zod";
import { createRun, getRun, listRuns, retryRun, confirmDraft, deleteRuns, selectRecruiter } from "../lib/pipeline";
import { PipelineError } from "../lib/pipeline-error";
import { requireSession } from "../lib/session";
import { streamEvents } from "../lib/event-stream";
import { createHash } from "node:crypto";
import { clerkConfigured, resolveAccess } from "../lib/access";
import connectionsRouter, { providerStatus } from "./connections";

const router: IRouter = Router();
router.get("/providers", async (req, res) => {
  res.json(await providerStatus(await resolveAccess(req)));
});
router.use("/connections", connectionsRouter);
router.use("/runs", requireSession);
router.use("/runs", async (req, res, next) => {
  const access = await resolveAccess(req);
  res.locals.access = access;
  if (access && clerkConfigured()) res.locals.ownerId = `account:${createHash("sha256").update(access.userId).digest("hex")}`;
  next();
});
router.delete("/runs{/:id}", async (req, res): Promise<void> => {
  const params = req.params.id === undefined ? null : DeleteRunParams.safeParse(req.params);
  if (params && !params.success) { res.status(400).json({ error: "Invalid run ID." }); return; }
  try {
    await deleteRuns(res.locals.ownerId, params?.data?.id);
    res.status(204).end();
  } catch (error) {
    if (!(error instanceof PipelineError)) throw error;
    res.status(error.code === "NOT_FOUND" ? 404 : 409).json({ error: error.message, code: error.code });
  }
});
router.get("/runs", async (_req, res): Promise<void> => {
  res.json(ListRunsResponse.parse(await listRuns(res.locals.ownerId)));
});
router.post("/runs", async (req, res): Promise<void> => {
  const parsed = CreateRunBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Provide a public job URL, 40–50,000 characters of resume text, a demo/live mode, and an optional demo failure step from 1 to 5." }); return; }
  try {
    if (parsed.data.mode === "live") {
      const status = await providerStatus(res.locals.access);
      if (!status.canLive) { res.status(status.signedIn ? 403 : 401).json({ error: status.signedIn ? "Add a free Google Gemini API key in Connections (or GEMINI_API_KEY in .env) before starting a live run." : "Sign in to use Live mode. Anonymous visitors cannot use the owner's services.", code: "LIVE_ACCESS_DENIED" }); return; }
    }
    res.status(201).json(CreateRunResponse.parse(await createRun(parsed.data, res.locals.ownerId, undefined, res.locals.access)));
  }
  catch (error) { if (!(error instanceof PipelineError)) throw error; res.status(error.code === "LIVE_AUTH_REQUIRED" ? 401 : ["BUSY", "RATE_LIMIT"].includes(error.code) ? 429 : 400).json({ error: error.message, code: error.code }); }
});
router.get("/runs/:id", async (req, res): Promise<void> => {
  const params = GetRunParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: "Invalid run ID." }); return; }
  const run = await getRun(params.data.id, res.locals.ownerId);
  if (!run) { res.status(404).json({ error: "Run not found." }); return; }
  res.json(GetRunResponse.parse(run));
});
router.post("/runs/:id/retry", async (req, res): Promise<void> => {
  const params = GetRunParams.safeParse(req.params);
  const hints = RetryRunBody.safeParse(req.body ?? {});
  if (!params.success || !hints.success) { res.status(400).json({ error: "Provide a valid run ID and optional company name or website." }); return; }
  try {
    const previous = await getRun(params.data.id, res.locals.ownerId);
    if (previous?.mode === "live" && !(await providerStatus(res.locals.access)).canLive) {
      res.status(res.locals.access ? 403 : 401).json({ error: "Add a Google Gemini API key before retrying a live run.", code: "LIVE_ACCESS_DENIED" }); return;
    }
    res.status(201).json(RetryRunResponse.parse(await retryRun(params.data.id, res.locals.ownerId, res.locals.access, hints.data)));
  }
  catch (error) { if (!(error instanceof PipelineError)) throw error; res.status(error.code === "NOT_FOUND" ? 404 : error.code === "INVALID_COMPANY" ? 400 : ["BUSY", "RATE_LIMIT"].includes(error.code) ? 429 : 409).json({ error: error.message, code: error.code }); }
});
router.post("/runs/:id/recruiter", async (req, res): Promise<void> => {
  const params = GetRunParams.safeParse(req.params);
  const selection = SelectRunRecruiterBody.safeParse(req.body);
  if (!params.success || !selection.success) {
    res.status(400).json({ error: "Choose a contact returned for this run." }); return;
  }
  try {
    res.status(202).json(GetRunResponse.parse(await selectRecruiter(params.data.id, res.locals.ownerId, selection.data.contactId, res.locals.access)));
  } catch (error) {
    if (!(error instanceof PipelineError)) throw error;
    res.status(error.code === "LIVE_AUTH_REQUIRED" ? 401 : error.code === "NOT_FOUND" ? 404 : error.code === "INVALID_CONTACT" ? 400 : error.code === "BUSY" ? 429 : 409).json({ error: error.message, code: error.code });
  }
});
router.post("/runs/:id/draft", async (req, res): Promise<void> => {
  const params = GetRunParams.safeParse(req.params);
  const approval = ConfirmRunDraftBody.safeParse(req.body);
  if (!params.success || !approval.success) {
    res.status(400).json({ error: "Confirm a valid recipient, a single-line subject (1–200 characters), and a body (1–12,000 characters) before saving a draft." }); return;
  }
  try { res.status(202).json(GetRunResponse.parse(await confirmDraft(params.data.id, res.locals.ownerId, approval.data, res.locals.access))); }
  catch (error) {
    if (!(error instanceof PipelineError)) throw error;
    res.status(error.code === "LIVE_AUTH_REQUIRED" ? 401 : error.code === "NOT_FOUND" ? 404 : error.code === "INVALID_EMAIL" ? 400 : error.code === "BUSY" ? 429 : 409).json({ error: error.message, code: error.code });
  }
});
router.get("/runs/:id/events", async (req, res): Promise<void> => {
  const params = GetRunParams.safeParse(req.params);
  const rawCursor = req.query.after ?? req.headers["last-event-id"] ?? "0";
  const cursor = Number(rawCursor);
  if (!params.success || typeof rawCursor !== "string" || !Number.isSafeInteger(cursor) || cursor < 0) { res.status(400).json({ error: "Invalid run ID or event cursor." }); return; }
  try {
    await streamEvents(res, () => getRun(params.data.id, res.locals.ownerId), cursor);
  } catch { req.log.warn({ runId: params.data.id }, "Event stream interrupted"); }
});
export default router;
