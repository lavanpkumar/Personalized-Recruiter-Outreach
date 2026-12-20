import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { db, outreachRuns, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import type { RecruiterContact, Run } from "@workspace/api-zod";
import { awaitingRecruiterSelection, selectRecruiter, getRun, stepNames } from "./pipeline";
import { streamEvents } from "./event-stream";
import { PipelineError } from "./pipeline-error";

test("selection is private, atomic, replayable, and uses only the chosen contact through Gemini and approval", async () => {
  const id = randomUUID();
  const ownerId = `selection-test-${id}`;
  const contacts: RecruiterContact[] = [
    {
      id: randomUUID(), name: "First Recruiter", email: "first@example.com", position: "Recruiter",
      confidence: 95, verificationStatus: "public_web", domain: "example.com", organization: "Example",
      provider: "Gemini Web Research", simulated: false, relevanceScore: 95, matchReason: "General recruiter",
      signalType: "role_matched_recruiter", sourceUrl: null, linkedinUrl: null, emailSource: "public_web",
    },
    {
      id: randomUUID(), name: "Chosen Partner", email: "chosen@example.com", position: "Technical Recruiter",
      confidence: 88, verificationStatus: "public_web", domain: "example.com", organization: "Example",
      provider: "Gemini Web Research", simulated: false, relevanceScore: 88, matchReason: "Tagged in new-hire post",
      signalType: "linkedin_announcement_tag", sourceUrl: null, linkedinUrl: null, emailSource: "public_web",
    },
  ];
  const now = new Date().toISOString();
  const run: Run = {
    id, jobUrl: "https://example.com/job", mode: "live", status: "waiting", createdAt: now, updatedAt: now,
    recruiterContacts: contacts,
    steps: stepNames.map((name, i) => ({
      name, step: i + 1, status: i < 3 ? "completed" : "waiting",
      output: i === 2 ? { contacts } : i === 1 ? { title: "Engineer", company: "Example" } : {},
    })),
    events: [{ runId: id, eventId: 1, step: 3, type: "recruiter_selection_required", timestamp: now, message: "Choose a returned contact." }],
  };
  const originalFetch = globalThis.fetch;
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "unit-test-gemini-key";
  let llmCalls = 0;
  let gmailCalls = 0;
  try {
    await db.insert(outreachRuns).values({
      id, ownerId,
      input: { jobUrl: run.jobUrl, resumeText: "Synthetic engineer resume with more than forty characters.", mode: "live" },
      snapshot: run,
    });
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("gmail.googleapis.com")) {
        gmailCalls++;
        throw new Error("Gmail must wait for separate approval");
      }
      llmCalls++;
      const request = JSON.parse(String(init?.body));
      const prompt = JSON.parse(request.contents[0].parts[0].text);
      assert.deepEqual(prompt.recruiter, contacts[1]);
      assert.ok(!JSON.stringify(prompt).includes("first@example.com"), "Do not pass unchosen candidates to Gemini");
      return new Response(JSON.stringify({
        candidates: [{
          finishReason: "STOP",
          content: {
            parts: [{
              text: JSON.stringify({
                summary: "Engineer role",
                matchSummary: "Supported experience",
                subject: "Engineer role",
                body: "Hi Chosen,\nInterested in the role.",
              }),
            }],
          },
        }],
      }), { headers: { "content-type": "application/json" } });
    };

    const access = { userId: "selection-test", isOwner: false };
    const ownerAccess = { ...access, isOwner: true };
    const persisted = (await getRun(id, ownerId))!;
    assert.equal(awaitingRecruiterSelection(persisted), true, "Startup recovery preserves this durable waiting state");
    assert.equal(persisted.steps[3]?.startedAt, undefined);
    await assert.rejects(selectRecruiter(id, "other-session", contacts[1]!.id, ownerAccess), (e: unknown) => e instanceof PipelineError && e.code === "NOT_FOUND");
    await assert.rejects(selectRecruiter(id, ownerId, contacts[1]!.id), (e: unknown) => e instanceof PipelineError && e.code === "LIVE_AUTH_REQUIRED");
    await assert.rejects(selectRecruiter(id, ownerId, "invented@example.org", ownerAccess), (e: unknown) => e instanceof PipelineError && e.code === "INVALID_CONTACT");
    assert.equal(llmCalls, 0);

    const selected = await selectRecruiter(id, ownerId, contacts[1]!.id, ownerAccess);
    assert.equal(selected.selectedRecruiter?.email, "chosen@example.com");
    await assert.rejects(selectRecruiter(id, ownerId, contacts[0]!.id, ownerAccess), (e: unknown) => e instanceof PipelineError && e.code === "RECRUITER_NOT_WAITING");

    let final: Run | null = null;
    for (let n = 0; n < 100; n++) {
      final = await getRun(id, ownerId);
      if (final?.steps[4]?.output?.approvalRequired === true || final?.status === "failed") break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(final?.status, "waiting", JSON.stringify(final?.events));
    assert.equal(final?.steps[3]?.status, "completed");
    assert.equal(final?.steps[3]?.output?.to, "chosen@example.com");
    assert.equal(final?.steps[4]?.output?.to, "chosen@example.com");
    assert.equal(llmCalls, 1);
    assert.equal(gmailCalls, 0);

    const writes: string[] = [];
    const res = Object.assign(new EventEmitter(), {
      set() {}, setHeader() {}, flushHeaders() {}, write(s: string) { writes.push(s); return true; }, end() {},
    });
    const stream = streamEvents(res as any, () => getRun(id, ownerId), 1);
    await new Promise(resolve => setTimeout(resolve, 25));
    res.emit("close");
    await stream;
    const replayed = writes.filter(w => w.startsWith("id:")).map(w => JSON.parse(w.split("data: ")[1]!).type);
    assert.ok(replayed.includes("recruiter_selected"));
    assert.ok(replayed.includes("draft_confirmation_required"));
  } finally {
    globalThis.fetch = originalFetch;
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;
    await db.delete(outreachRuns).where(eq(outreachRuns.id, id));
    await pool.end();
  }
});
