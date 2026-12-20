import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, outreachRuns, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import type { Run } from "@workspace/api-zod";
import { awaitingDraftApproval, confirmDraft, getRun, stepNames } from "./pipeline";
import { PipelineError } from "./pipeline-error";
import { OAuth2Client } from "google-auth-library";

test("draft approval is private, persists results, and cannot be replayed", async () => {
  const id = randomUUID();
  const owner = `draft-test-${id}`;
  const email = { to: "recruiter@example.com", subject: "Test opportunity", body: "Test-only generated outreach." };
  const approval = { confirmed: true as const, to: "reviewed@example.org", subject: "  Reviewed opportunity — résumé  ", body: "Hi,\n\nReviewed text, not generated.\n\nZoë  " };
  const now = new Date().toISOString();
  const run: Run = {
    id, jobUrl: "https://example.com/job", mode: "live", status: "waiting", createdAt: now, updatedAt: now, events: [],
    steps: stepNames.map((name, i) => ({
      name, step: i + 1, status: i === 4 ? "waiting" : "completed",
      output: i === 4 ? { ...email, approvalRequired: true } : i === 3 ? email : i === 2 ? { email: email.to } : {},
    })),
  };
  const originalFetch = globalThis.fetch;
  const originalGetToken = OAuth2Client.prototype.getAccessToken;
  const prevEnv = {
    GOOGLE_OAUTH_CLIENT_ID: process.env.GOOGLE_OAUTH_CLIENT_ID,
    GOOGLE_OAUTH_CLIENT_SECRET: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
    GMAIL_REFRESH_TOKEN: process.env.GMAIL_REFRESH_TOKEN,
  };
  let calls = 0;
  try {
    process.env.GOOGLE_OAUTH_CLIENT_ID = "test-client";
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = "test-secret";
    process.env.GMAIL_REFRESH_TOKEN = "test-refresh";
    OAuth2Client.prototype.getAccessToken = (async () => ({ token: "test-access-token" })) as any;

    await db.insert(outreachRuns).values({
      id, ownerId: owner,
      input: { jobUrl: run.jobUrl, resumeText: "Synthetic test resume with at least forty characters.", mode: "live" },
      snapshot: run,
    });

    globalThis.fetch = async (input, options) => {
      calls++;
      assert.equal(String(input), "https://gmail.googleapis.com/gmail/v1/users/me/drafts");
      assert.equal(options?.method, "POST");
      const raw = JSON.parse(String(options?.body)).message.raw;
      const message = Buffer.from(raw, "base64url").toString("utf8");
      assert.match(message, /To: reviewed@example\.org\r\n/);
      assert.ok(message.includes(`Subject: =?UTF-8?B?${Buffer.from(approval.subject).toString("base64")}?=`));
      assert.equal(Buffer.from(message.split("\r\n\r\n")[1]!, "base64").toString("utf8"), approval.body.replace(/\n/g, "\r\n"));
      const persisted = await getRun(id, owner);
      assert.deepEqual(persisted?.steps[4]?.output, { to: approval.to, subject: approval.subject, body: approval.body, approved: true, approvalRequired: false });
      await new Promise(resolve => setTimeout(resolve, 100));
      return new Response(JSON.stringify({ id: "mock-persisted-draft" }), { status: 200 });
    };

    const access = { userId: "owner-test", isOwner: true };
    await assert.rejects(confirmDraft(id, owner, approval), (e: unknown) => e instanceof PipelineError && e.code === "LIVE_AUTH_REQUIRED");
    await assert.rejects(confirmDraft(id, "different-browser", approval, access), (e: unknown) => e instanceof PipelineError && e.code === "NOT_FOUND");
    for (const edits of [
      { confirmed: false }, { to: "bad" }, { to: "a@example.com\r\nBcc: victim@example.com" },
      { subject: "" }, { subject: " " }, { subject: "Injected\r\nBcc: victim@example.com" },
      { subject: "x".repeat(201) }, { body: "" }, { body: " \n " },
      { body: "x".repeat(12001) }, { body: "Bad\u0000body" },
    ]) {
      await assert.rejects(confirmDraft(id, owner, { ...approval, ...edits } as typeof approval, access),
        (e: unknown) => e instanceof PipelineError && e.code === "INVALID_EMAIL");
    }
    await assert.rejects(confirmDraft(id, owner, { confirmed: true } as typeof approval, access), PipelineError);
    assert.equal(calls, 0);
    assert.equal(awaitingDraftApproval((await getRun(id, owner))!), true);

    const started = await confirmDraft(id, owner, approval, access);
    assert.equal(started.steps[4]?.status, "running");
    await assert.rejects(confirmDraft(id, owner, { ...approval, body: "Second write" }, access), PipelineError);

    let result: Run | null = null;
    for (let n = 0; n < 100; n++) {
      result = await getRun(id, owner);
      if (result?.status === "completed" || result?.status === "failed") break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(result?.status, "completed");
    assert.equal(result?.steps[4]?.output?.draftCreated, true);
    assert.equal(result?.steps[4]?.output?.draftId, "mock-persisted-draft");
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    OAuth2Client.prototype.getAccessToken = originalGetToken;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await db.delete(outreachRuns).where(eq(outreachRuns.id, id));
    await pool.end();
  }
});
