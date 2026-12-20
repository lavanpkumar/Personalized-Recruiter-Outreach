import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

// Only synthetic records in a newly created private session are deleted.
const require = createRequire(new URL("../../../lib/db/package.json", import.meta.url));
const { Pool } = require("pg");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const base = process.env.TEST_BASE_URL || "http://127.0.0.1:3001/api";
const ids = [];
let ownerId;
async function session() {
  const response = await fetch(`${base}/session`);
  assert.equal(response.status, 200);
  return { cookie: response.headers.get("set-cookie").split(";")[0], csrf: (await response.json()).csrfToken };
}
async function request(s, path = "", method = "GET", body, token = s.csrf) {
  return fetch(`${base}/runs${path}`, {
    method, headers: { Cookie: s.cookie, "X-CSRF-Token": token, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
async function seed(status = "completed", size = 1, mode = "demo") {
  const result = [];
  for (let i = 0; i < size; i++) {
    const id = randomUUID();
    const now = new Date().toISOString();
    const run = { id, jobUrl: "https://example.com/deletion-fixture", mode, status, createdAt: now, updatedAt: now, steps: [], events: [] };
    ids.push(id);
    await pool.query("INSERT INTO outreach_runs(id,owner_id,input,snapshot) VALUES($1,$2,$3,$4)", [
      id, ownerId, { jobUrl: run.jobUrl, resumeText: "Synthetic private resume content for deletion regression only.", mode }, run,
    ]);
    result.push(id);
  }
  return result;
}
const input = { jobUrl: "https://example.com/deletion-test", resumeText: "Synthetic engineer resume with sufficient plain text for this test.", mode: "demo", demoFailureStep: 1 };
try {
  const a = await session();
  const b = await session();
  assert.equal((await fetch(`${base}/runs`, { method: "DELETE" })).status, 401);
  const started = await request(a, "", "POST", input);
  assert.equal(started.status, 201);
  const first = await started.json();
  ids.push(first.id);
  ownerId = (await pool.query("SELECT owner_id FROM outreach_runs WHERE id=$1", [first.id])).rows[0].owner_id;
  assert.equal((await request(a, `/${first.id}`, "DELETE")).status, 409);
  assert.equal((await request(a, "", "DELETE")).status, 409);
  assert.equal((await request(a, `/${first.id}`, "DELETE", null, "")).status, 403);
  assert.equal((await request(a, "", "DELETE", null, "")).status, 403);
  assert.equal((await request(b, `/${first.id}`, "DELETE")).status, 404);
  assert.equal((await request(a, "/invalid", "DELETE")).status, 400);
  for (let i = 0; i < 40; i++) {
    const run = await (await request(a, `/${first.id}`)).json();
    if (run.status === "failed") break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const [copy] = await seed("failed");
  await pool.query("UPDATE outreach_runs SET snapshot=jsonb_set(snapshot,'{retryOf}',to_jsonb($1::text)) WHERE id=$2", [first.id, copy]);
  assert.equal((await request(a, `/${first.id}`, "DELETE")).status, 204);
  assert.equal((await request(a, `/${first.id}`)).status, 404);
  assert.equal((await request(a, `/${first.id}/retry`, "POST")).status, 404);
  assert.equal((await request(a, `/${first.id}/events`)).status, 404);
  assert.equal((await request(a, `/${first.id}`, "DELETE")).status, 404);
  assert.equal((await pool.query("SELECT id FROM outreach_runs WHERE id=$1", [first.id])).rowCount, 0);
  assert.equal((await request(a, `/${copy}`)).status, 200, "Retry copy must remain independently deletable");
  const [waiting] = await seed("waiting");
  assert.equal((await request(a, "", "DELETE")).status, 409);
  assert.equal((await request(a, `/${waiting}`, "DELETE")).status, 409);
  assert.equal((await request(a, `/${copy}`)).status, 200, "Bulk conflict must not delete terminal rows");
  await pool.query("UPDATE outreach_runs SET snapshot=jsonb_set(snapshot,'{status}','\"failed\"') WHERE id=$1", [waiting]);
  await seed("completed", 102);
  assert.equal((await (await request(a)).json()).length, 100);
  assert.equal((await request(b, "", "DELETE")).status, 204);
  assert.equal((await pool.query("SELECT id FROM outreach_runs WHERE owner_id=$1", [ownerId])).rowCount, 104, "Other sessions must not delete these rows");
  assert.equal((await request(a, "", "DELETE")).status, 204);
  assert.deepEqual(await (await request(a)).json(), []);
  assert.equal((await pool.query("SELECT id FROM outreach_runs WHERE owner_id=$1", [ownerId])).rowCount, 0, "Delete all must remove inputs and snapshots beyond the history window");
  assert.equal((await request(a, "", "DELETE")).status, 204, "Empty history deletion is idempotent");
  const quota = await request(a, "", "POST", input);
  assert.equal(quota.status, 429, "Deletion must not reset session quotas");
  assert.equal((await quota.json()).code, "RATE_LIMIT");
  // Exercise workspace live quota without making a network/provider request.
  await pool.query("DELETE FROM deleted_run_usage WHERE owner_id=$1", [ownerId]);
  const liveIds = await seed("failed", 25, "live");
  assert.equal((await request(a, "", "DELETE")).status, 204);
  const liveQuota = await request(b, "", "POST", { ...input, mode: "live", demoFailureStep: undefined });
  assert.equal(liveQuota.status, 429);
  assert.equal((await liveQuota.json()).code, "RATE_LIMIT");
  assert.equal((await pool.query("SELECT id FROM outreach_runs WHERE id=ANY($1::uuid[])", [liveIds])).rowCount, 0);
  console.log("Deletion passed: session/CSRF, ownership, active guards, atomic bulk rejection, retry isolation, persisted erasure, >100 rows, and retained daily quotas.");
} finally {
  await pool.query("DELETE FROM outreach_runs WHERE id=ANY($1::uuid[])", [ids]);
  await pool.query("DELETE FROM deleted_run_usage WHERE id=ANY($1::uuid[])", [ids]);
  await pool.end();
}
