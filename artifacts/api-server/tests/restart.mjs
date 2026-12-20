import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

// Use the database package's declared pg dependency; never print connection values.
const require = createRequire(new URL("../../../lib/db/package.json", import.meta.url));
const { Pool } = require("pg");
const statePath = new URL("../../../.local/restart-fixture.json", import.meta.url);
const base = "http://localhost:80/api";
if (process.argv[2] === "prepare") {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const id = randomUUID();
  const now = new Date().toISOString();
  const snapshot = {
    id, jobUrl: "https://example.com/restart-test", mode: "demo", status: "running",
    createdAt: now, updatedAt: now, retryOf: null,
    steps: ["Ingest link & resume", "Scrape job details", "Find role-specific recruiters", "Generate outreach with Gemini", "Prepare Gmail draft"].map((name, i) => ({ name, step: i + 1, status: i === 0 ? "running" : "waiting", ...(i === 0 ? { startedAt: now } : {}) })),
    events: [{ runId: id, eventId: 1, step: 0, type: "run_started", timestamp: now, message: "Interrupted-run recovery test fixture." }],
  };
  try {
    await pool.query("INSERT INTO outreach_runs (id,input,snapshot) VALUES ($1,$2,$3)", [id, { jobUrl: snapshot.jobUrl, resumeText: "Recovery test resume with forty or more characters of plain text.", mode: "demo" }, snapshot]);
    fs.writeFileSync(statePath, JSON.stringify({ id }));
    console.log("Prepared an interrupted-run fixture. Restart the managed API workflow, then run this script with check.");
  } finally { await pool.end(); }
} else if (process.argv[2] === "check") {
  const { id } = JSON.parse(fs.readFileSync(statePath, "utf8"));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const { rows } = await pool.query("SELECT snapshot FROM outreach_runs WHERE id=$1", [id]);
    const run = rows[0].snapshot;
    assert.equal(run.status, "failed");
    assert.equal(run.steps[0].status, "failed");
    assert.ok(run.steps.slice(1).every(s => s.status === "skipped"));
    assert.equal(run.events.at(-1).errorCode, "SERVER_RESTARTED");
    assert.deepEqual(run.events.map(e => e.eventId), run.events.map((_, i) => i + 1));
    const previous = await pool.query("SELECT count(*)::int AS total FROM outreach_runs WHERE snapshot->>'status'='completed'");
    assert.ok(previous.rows[0].total > 0);
    console.log("Interrupted-run recovery, ordered recovery events, and previous run persistence passed.");
  } finally { await pool.end(); }
} else throw new Error("Usage: node tests/restart.mjs prepare|check");
