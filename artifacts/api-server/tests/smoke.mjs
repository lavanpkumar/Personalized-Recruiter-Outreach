import assert from "node:assert/strict";

const base = process.env.TEST_BASE_URL || "http://127.0.0.1:3001/api";
const resumeText = "Test resume: Software engineer building reliable TypeScript services and thoughtful React interfaces.";
async function session() {
  const res = await fetch(base + "/session");
  assert.equal(res.status, 200);
  const cookie = res.headers.get("set-cookie").split(";")[0];
  const { csrfToken } = await res.json();
  return (path, options = {}) => fetch(base + path, { ...options, headers: { Cookie: cookie, "X-CSRF-Token": csrfToken, ...options.headers } });
}
const apiFetch = await session();
async function request(path, body, expected = 200) {
  const res = await apiFetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await res.json();
  assert.equal(res.status, expected, JSON.stringify(result));
  return result;
}
const create = (extra = {}) => request("/runs", { jobUrl: "https://example.com/job", resumeText, mode: "demo", ...extra }, 201);
async function finish(id) {
  for (let i = 0; i < 160; i++) {
    const run = await request(`/runs/${id}`);
    if (run.status === "waiting" && run.recruiterContacts?.length && !run.selectedRecruiter) {
      await request(`/runs/${id}/recruiter`, { contactId: run.recruiterContacts[0].id }, 202);
    }
    if (["completed", "failed"].includes(run.status)) {
      assert.deepEqual(run.events.map(e => e.eventId), run.events.map((_, i) => i + 1));
      for (const e of run.events) {
        assert.equal(e.runId, id);
        assert.ok(!Number.isNaN(Date.parse(e.timestamp)));
        assert.equal(typeof e.message, "string");
      }
      return run;
    }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("Run did not finish in time");
}
assert.equal((await request("/healthz")).status, "ok");
const providers = await request("/providers");
assert.equal(typeof providers.recruiterSearch, "boolean");
assert.equal(typeof providers.llm, "boolean");
assert.equal(typeof providers.gmail, "boolean");
await request("/runs", { jobUrl: "file:///etc/passwd", resumeText, mode: "demo" }, 400);
await request("/runs", { jobUrl: "http://127.0.0.1/job", resumeText, mode: "live" }, 400);
await request("/runs", { jobUrl: "https://example.com/job", resumeText: "short", mode: "demo" }, 400);
await request("/runs", { jobUrl: "https://example.com/job", resumeText, mode: "live", demoFailureStep: 2 }, 400);
await request("/runs", { jobUrl: "https://example.com/job", resumeText, mode: "demo", demoFailureStep: 2.5 }, 400);
const initial = await create();
const strangerFetch = await session();
assert.equal((await fetch(base + "/runs")).status, 401);
assert.equal((await fetch(base + "/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 401);
assert.equal((await strangerFetch(`/runs/${initial.id}`)).status, 404);
assert.equal((await strangerFetch(`/runs/${initial.id}/events`)).status, 404);
assert.equal((await strangerFetch(`/runs/${initial.id}/retry`, { method: "POST" })).status, 404);
assert.equal((await strangerFetch("/runs")).status, 200);
assert.ok(!(await (await strangerFetch("/runs")).json()).some(r => r.id === initial.id));
assert.equal((await apiFetch("/runs", { method: "POST", headers: { "X-CSRF-Token": "" } })).status, 403);
assert.equal((await apiFetch("/runs", { headers: { Origin: "https://untrusted.example" } })).status, 403);
const cors = await fetch(base + "/runs", { method: "OPTIONS", headers: { Origin: "https://untrusted.example", "Access-Control-Request-Method": "POST" } });
assert.equal(cors.headers.get("access-control-allow-origin"), null);
const streamResponse = await apiFetch(`/runs/${initial.id}/events`);
const streamText = streamResponse.text();
const run = await finish(initial.id);
const stream = await streamText;
assert.equal(run.status, "completed");
assert.ok(run.steps.every(s => s.status === "completed" && s.durationMs >= 0));
assert.equal(run.steps[4].output.draftCreated, false);
assert.equal(run.steps[4].output.simulated, true);
assert.ok(run.steps[3].output.body.includes("Test resume"));
assert.ok(stream.includes("event: pipeline") && stream.includes("run_completed"));
const replay = await (await apiFetch(`/runs/${run.id}/events?after=5`)).text();
const replayIds = [...replay.matchAll(/^id: (\d+)$/gm)].map(m => Number(m[1]));
assert.deepEqual(replayIds, run.events.filter(e => e.eventId > 5).map(e => e.eventId));
const headerReplay = await (await apiFetch(`/runs/${run.id}/events`, { headers: { "Last-Event-ID": "10" } })).text();
assert.ok(!headerReplay.includes("id: 9\n"));
await request(`/runs/${run.id}/retry`, {}, 409);
for (let step = 1; step <= 5; step++) {
  const failed = await finish((await create({ demoFailureStep: step })).id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.steps[step - 1].status, "failed");
  assert.ok(failed.steps.slice(step).every(s => s.status === "skipped"));
  assert.equal(failed.events.at(-1).errorCode, "DEMO_FAILURE");
  if (step === 3) {
    const retry = await request(`/runs/${failed.id}/retry`, {}, 201);
    assert.equal(retry.retryOf, failed.id);
    assert.equal((await finish(retry.id)).status, "completed");
  }
}
// This explicitly selected live request exercises public extraction and the authorized real Hunter API.
const live = await finish((await create({ jobUrl: "https://example.com/", mode: "live" })).id);
assert.equal(live.status, "failed");
assert.equal(live.steps[0].status, "completed");
assert.equal(live.steps[1].status, "completed", JSON.stringify(live.steps[1]));
assert.ok(live.steps.some(s => s.status === "failed"));
assert.ok(!live.steps.some(s => s.output?.simulated === true));
assert.equal(live.steps[4].status, "skipped");
assert.ok((await request("/runs")).some(r => r.id === run.id));
console.log(JSON.stringify({ passed: true, completedDemoId: run.id, liveFailure: live.events.at(-1).errorCode, liveSteps: live.steps.map(s => ({ step: s.step, status: s.status })) }));
