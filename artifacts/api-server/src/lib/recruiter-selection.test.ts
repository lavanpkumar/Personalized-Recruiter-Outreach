import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { db, outreachRuns, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import type { Run } from "@workspace/api-zod";
import { awaitingRecruiterSelection, selectRecruiter, getRun, stepNames } from "./pipeline";
import { suitableContacts } from "./hunter";
import { streamEvents } from "./event-stream";
import { PipelineError } from "./pipeline-error";
import { ReplitConnectors } from "@replit/connectors-sdk";

test("selection is private, atomic, replayable, and uses only the chosen contact through Claude and approval", async () => {
  const id = randomUUID();
  const ownerId = `selection-test-${id}`;
  const contacts = suitableContacts({ domain: "example.com", emails: [
    { value: "first@example.com", first_name: "First", position: "Recruiter", confidence: 99 },
    { value: "chosen@example.com", first_name: "Chosen", position: "Talent Partner", confidence: 80 },
  ] });
  const now = new Date().toISOString();
  const run: Run = {
    id, jobUrl: "https://example.com/job", mode: "live", status: "waiting", createdAt: now, updatedAt: now,
    recruiterContacts: contacts,
    steps: stepNames.map((name, i) => ({ name, step: i + 1, status: i < 3 ? "completed" : "waiting",
      output: i === 2 ? { contacts } : i === 1 ? { title: "Engineer", company: "Example" } : {} })),
    events: [{ runId: id, eventId: 1, step: 3, type: "recruiter_selection_required", timestamp: now, message: "Choose a returned contact." }],
  };
  const originalFetch = globalThis.fetch;
  const originalProxy = ReplitConnectors.prototype.proxy;
  let llmCalls = 0;
  let gmailCalls = 0;
  try {
    await db.insert(outreachRuns).values({ id, ownerId, input: {
      jobUrl: run.jobUrl, resumeText: "Synthetic engineer resume with more than forty characters.", mode: "live",
    }, snapshot: run });
    globalThis.fetch = async (_url, init) => {
      llmCalls++;
      const request = JSON.parse(String(init?.body));
      const prompt = JSON.parse(request.messages[0].content);
      assert.deepEqual(prompt.recruiter, contacts[1]);
      assert.ok(!JSON.stringify(prompt).includes("first@example.com"), "Do not pass unchosen candidates to Claude");
      return new Response(JSON.stringify({
        id: "msg_test", type: "message", role: "assistant", model: "test", stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
        content: [{ type: "text", text: JSON.stringify({ summary: "Engineer role", matchSummary: "Supported experience", subject: "Engineer role", body: "Hi Chosen,\nInterested in the role." }) }],
      }), { headers: { "content-type": "application/json" } });
    };
    ReplitConnectors.prototype.proxy = async () => { gmailCalls++; throw new Error("Gmail must wait for separate approval"); };
    const access = { userId: "selection-test", isOwner: false };
    // Public-user personal keys are not used in this test; owner access uses the configured proxy,
    // but all network traffic is intercepted above and no provider is contacted.
    const ownerAccess = { ...access, isOwner: true };
    const persisted = (await getRun(id, ownerId))!;
    assert.equal(awaitingRecruiterSelection(persisted), true, "Startup recovery preserves this durable waiting state");
    assert.equal(persisted.steps[3]?.startedAt, undefined);
    await assert.rejects(selectRecruiter(id, "other-session", contacts[1]!.id, ownerAccess), (e: unknown) => e instanceof PipelineError && e.code === "NOT_FOUND");
    await assert.rejects(selectRecruiter(id, ownerId, contacts[1]!.id), (e: unknown) => e instanceof PipelineError && e.code === "LIVE_AUTH_REQUIRED");
    await assert.rejects(selectRecruiter(id, ownerId, "invented@example.org", ownerAccess), (e: unknown) => e instanceof PipelineError && e.code === "INVALID_CONTACT");
    assert.equal(llmCalls, 0);
    const attempts = await Promise.allSettled([
      selectRecruiter(id, ownerId, contacts[1]!.id, ownerAccess),
      selectRecruiter(id, ownerId, contacts[1]!.id, ownerAccess),
    ]);
    assert.equal(attempts.filter(a => a.status === "fulfilled").length, 1);
    let result: Run | null = null;
    for (let n = 0; n < 120; n++) {
      result = await getRun(id, ownerId);
      if (result?.steps[4]?.output?.approvalRequired || result?.status === "failed") break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(result?.status, "waiting", JSON.stringify(result?.events));
    assert.equal(result?.selectedRecruiter?.email, "chosen@example.com");
    assert.equal(result?.steps[2]?.output?.email, "chosen@example.com");
    assert.equal(result?.steps[3]?.output?.to, "chosen@example.com");
    assert.equal(result?.steps[4]?.output?.to, "chosen@example.com");
    assert.equal(result?.steps[4]?.startedAt, undefined);
    assert.equal(llmCalls, 1);
    assert.equal(gmailCalls, 0);
    assert.deepEqual(result!.events.map(e => e.eventId), result!.events.map((_, i) => i + 1));
    assert.equal(result!.events.filter(e => e.type === "recruiter_selected").length, 1);
    await assert.rejects(selectRecruiter(id, ownerId, contacts[0]!.id, ownerAccess), PipelineError);
    // Replay the persisted selection and generation events after a prior cursor.
    const response = new EventEmitter() as any;
    let output = "";
    response.set = response.flushHeaders = response.end = () => {};
    response.write = (chunk: string) => { output += chunk; };
    await streamEvents(response, async () => ({ ...result!, status: "completed" }), 1);
    assert.match(output, /recruiter_selected/);
    assert.match(output, /draft_confirmation_required/);
    assert.ok(!output.includes("id: 1\n"));
  } finally {
    globalThis.fetch = originalFetch;
    ReplitConnectors.prototype.proxy = originalProxy;
    await db.delete(outreachRuns).where(eq(outreachRuns.id, id));
    await pool.end();
  }
});
