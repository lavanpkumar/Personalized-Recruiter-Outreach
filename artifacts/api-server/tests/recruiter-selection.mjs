import assert from "node:assert/strict";

// Uses synthetic demo data only; never calls Hunter, Claude, or Gmail.
const base = process.env.TEST_BASE_URL || "http://127.0.0.1:3001/api";
async function session() {
  const res = await fetch(`${base}/session`);
  assert.equal(res.status, 200);
  const cookie = res.headers.get("set-cookie").split(";")[0];
  const { csrfToken } = await res.json();
  return (path, method = "GET", data, headers = {}) => fetch(base + path, {
    method, headers: { Cookie: cookie, "X-CSRF-Token": csrfToken, "Content-Type": "application/json", ...headers },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
}
const api = await session();
const stranger = await session();
const ids = [];
async function read(id) {
  const res = await api(`/runs/${id}`);
  assert.equal(res.status, 200);
  return res.json();
}
async function wait(id, predicate) {
  for (let n = 0; n < 120; n++) {
    const run = await read(id);
    if (predicate(run)) return run;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Demo did not reach the expected state");
}
try {
  for (const failureStep of [undefined, 4, 5]) {
    const created = await api("/runs", "POST", {
      jobUrl: "https://example.com/job", resumeText: "Synthetic resume: engineer building TypeScript services and React interfaces.",
      mode: "demo", ...(failureStep ? { demoFailureStep: failureStep } : {}),
    });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    ids.push(id);
    const run = await wait(id, r => r.status === "waiting" && r.recruiterContacts?.length);
    assert.equal(run.steps[3].startedAt, undefined);
    assert.equal(run.selectedRecruiter, undefined);
    assert.ok(run.recruiterContacts.every(c => c.simulated));
    const chosen = run.recruiterContacts[1];
    const path = `/runs/${id}/recruiter`;
    assert.equal((await stranger(path, "POST", { contactId: chosen.id })).status, 404);
    assert.equal((await api(path, "POST", { contactId: chosen.id }, { "X-CSRF-Token": "" })).status, 403);
    assert.equal((await api(path, "POST", { contactId: chosen.id }, { Origin: "https://untrusted.example" })).status, 403);
    assert.equal((await api(path, "POST", {})).status, 400);
    assert.equal((await api(path, "POST", { contactId: "invented@example.org" })).status, 400);
    // Reloading a persisted waiting run must not choose a default or start generation.
    const before = await read(id);
    assert.equal(before.status, "waiting");
    assert.equal(before.steps[3].startedAt, undefined);
    assert.equal(before.events.at(-1).type, "recruiter_selection_required");
    const responses = await Promise.all([
      api(path, "POST", { contactId: chosen.id }),
      api(path, "POST", { contactId: chosen.id }),
    ]);
    assert.deepEqual(responses.map(r => r.status).sort(), [202, 409]);
    const done = await wait(id, r => ["completed", "failed"].includes(r.status));
    assert.equal(done.status, failureStep ? "failed" : "completed");
    assert.equal(done.selectedRecruiter.email, chosen.email);
    assert.equal(done.events.filter(e => e.type === "recruiter_selected").length, 1);
    if (!failureStep) {
      assert.equal(done.steps[3].output.to, chosen.email);
      assert.ok(done.steps[3].output.body.includes(chosen.name));
      assert.equal(done.steps[4].output.to, chosen.email);
      assert.equal(done.steps[4].output.draftCreated, false);
    } else {
      assert.equal(done.steps[failureStep - 1].status, "failed");
      assert.equal(done.events.at(-1).errorCode, "DEMO_FAILURE");
    }
    const cursor = run.events.at(-1).eventId;
    const replay = await (await api(`/runs/${id}/events?after=${cursor}`)).text();
    const replayIds = [...replay.matchAll(/^id: (\d+)$/gm)].map(m => Number(m[1]));
    assert.deepEqual(replayIds, done.events.filter(e => e.eventId > cursor).map(e => e.eventId));
    assert.match(replay, /recruiter_selected/);
    assert.equal((await stranger(`/runs/${id}/events?after=${cursor}`)).status, 404);
  }
  console.log("Passed demo selection, second-contact consistency, ownership, CSRF, duplicate selection, replay, and downstream failure checks.");
} finally {
  for (const id of ids) {
    const res = await api(`/runs/${id}`, "DELETE");
    assert.equal(res.status, 204, "Remove only this script's terminal synthetic runs");
  }
}
