import test from "node:test";
import assert from "node:assert/strict";
import { ownerEmailMatches, requireLiveIdentity } from "./access";
import { seal, unseal } from "./service-vault";
import { performStep } from "./provider-steps";
import { PipelineError } from "./pipeline-error";
import type { Run, RunInput } from "@workspace/api-zod";
import { pool } from "@workspace/db";

test("owner privilege requires the configured email to be verified; first sign-up gets nothing", () => {
  const target = "owner@example.com";
  assert.equal(ownerEmailMatches([{ emailAddress: target, verification: { status: "verified" } }], target), true);
  assert.equal(ownerEmailMatches([{ emailAddress: target, verification: { status: "unverified" } }], target), false);
  assert.equal(ownerEmailMatches([{ emailAddress: "other@example.com", verification: { status: "verified" } }], target), false);
  assert.equal(ownerEmailMatches([{ emailAddress: target, verification: { status: "verified" } }], ""), false);
  assert.throws(() => requireLiveIdentity(undefined), (e: unknown) => e instanceof PipelineError && e.code === "LIVE_AUTH_REQUIRED");
});

test("encrypted provider credentials cannot be moved between accounts or providers", () => {
  const sealed = seal("alice", "hunter", { apiKey: "fake-test-key" });
  assert.ok(!sealed.includes("fake-test-key"));
  assert.equal(unseal("alice", "hunter", sealed).apiKey, "fake-test-key");
  assert.throws(() => unseal("bob", "hunter", sealed), PipelineError);
  assert.throws(() => unseal("alice", "anthropic", sealed), PipelineError);
  assert.notEqual(sealed, seal("alice", "hunter", { apiKey: "fake-test-key" }));
});

test("anonymous live requests and public users without personal keys never invoke workspace providers", async () => {
  const input: RunInput = { jobUrl: "https://example.com/job", resumeText: "Synthetic resume with at least forty characters for tests.", mode: "live" };
  const run = { id: "test", mode: "live", selectedRecruiter: { email: "recruiter@example.com" }, steps: [{}, { output: { companyDomain: "example.com" } }, { output: { email: "recruiter@example.com" } }], events: [] } as unknown as Run;
  const original = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw new Error("Network should not be used"); };
  try {
    for (const step of [1, 2, 3, 4, 5]) {
      await assert.rejects(performStep(step, input, run), (e: unknown) => e instanceof PipelineError && e.code === "LIVE_AUTH_REQUIRED");
    }
    await assert.rejects(performStep(3, input, run, { userId: "nonexistent-access-test-user", isOwner: false }),
      (e: unknown) => e instanceof PipelineError && e.code === "PERSONAL_CONNECTION_REQUIRED");
    await assert.rejects(performStep(4, input, run, { userId: "nonexistent-access-test-user", isOwner: false }),
      (e: unknown) => e instanceof PipelineError && e.code === "PERSONAL_CONNECTION_REQUIRED");
    assert.equal(networkCalls, 0);
  } finally { globalThis.fetch = original; await pool.end(); }
});
