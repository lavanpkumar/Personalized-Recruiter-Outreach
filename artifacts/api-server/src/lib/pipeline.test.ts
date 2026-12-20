import test from "node:test";
import assert from "node:assert/strict";
import { publicUrl, extractJob } from "./public-page";
import { PipelineError } from "./pipeline-error";
import { performStep } from "./provider-steps";
import type { Run, RunInput } from "@workspace/api-zod";
import https from "node:https";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import type { Response as ExpressResponse } from "express";
import { streamEvents } from "./event-stream";
import { parseEmail, generateEmail } from "./gemini";
import { draftMessage, createGmailDraft } from "./gmail";
import { OAuth2Client } from "google-auth-library";

test("rejects local, reserved, credentialed and non-web URLs", () => {
  for (const url of ["http://localhost/a", "http://127.0.0.1/a", "http://2130706433/a", "http://0x7f000001/a", "http://10.0.0.1/a", "http://169.254.169.254/a", "http://192.168.1.1/a", "http://[::1]/a", "file:///etc/passwd", "https://user:pass@example.com/", "https://example.com:8443/a"]) {
    assert.throws(() => publicUrl(url), PipelineError, url);
  }
  assert.equal(publicUrl("https://example.com/job").hostname, "example.com");
});

test("DNS resolution to private networks is rejected before connecting", async () => {
  await assert.rejects(extractJob("https://127.0.0.1.nip.io/job"), (error: unknown) => error instanceof PipelineError && error.code === "PRIVATE_NETWORK");
});

test("Gmail requires explicit approval, including when a connection is configured", async () => {
  const input: RunInput = { jobUrl: "https://example.com/", resumeText: "Test resume containing at least forty characters.", mode: "live" };
  const run: Run = { id: "test", jobUrl: input.jobUrl, mode: "live", status: "running", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), steps: [], events: [] };
  await assert.rejects(performStep(5, input, run, { userId: "owner-test", isOwner: true }), (e: unknown) => e instanceof PipelineError && e.code === "DRAFT_NOT_APPROVED");
});

test("Gemini result validation rejects incomplete JSON and header injection", () => {
  const valid = { summary: "Job summary", matchSummary: "Resume evidence and gaps", subject: "Interest in your role", body: "Hello, I would like to discuss this position." };
  assert.equal(parseEmail(JSON.stringify(valid)).subject, valid.subject);
  assert.equal(parseEmail(`\`\`\`json\n${JSON.stringify(valid)}\n\`\`\``).subject, valid.subject);
  assert.throws(() => parseEmail("not json"), PipelineError);
  assert.throws(() => parseEmail(JSON.stringify({ ...valid, subject: "Role\r\nBcc: attacker@example.com" })), PipelineError);
  assert.throws(() => parseEmail(JSON.stringify({ subject: "Role" })), PipelineError);
});

test("Gemini generateEmail uses safe header auth, structured JSON, and safe error handling", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, "https://generativelanguage.googleapis.com");
      assert.equal(url.searchParams.has("key"), false, "API key must be passed in header, not URL");
      assert.equal((init?.headers as Record<string, string>)["x-goog-api-key"], "test-gemini-key");
      return new Response(JSON.stringify({
        candidates: [{
          finishReason: "STOP",
          content: {
            parts: [{
              text: JSON.stringify({
                summary: "Backend engineering role",
                matchSummary: "Strong TypeScript & Node.js background",
                subject: "Backend Engineer — Candidate",
                body: "Hi Priya,\n\nI would love to connect about the Backend Engineer role.",
              }),
            }],
          },
        }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const out = await generateEmail(
      "Synthetic resume with more than forty characters of TypeScript experience.",
      { title: "Backend Engineer", company: "Acme" },
      { name: "Priya", email: "priya@acme.com" },
      "test-gemini-key",
    );
    assert.equal(out.provider, "Google Gemini");
    assert.equal(out.simulated, false);
    assert.equal(out.to, "priya@acme.com");

    globalThis.fetch = async () => new Response("secret body", { status: 403 });
    await assert.rejects(
      generateEmail("Synthetic resume with more than forty characters.", {}, { email: "a@b.com" }, "bad-key"),
      (e: unknown) => e instanceof PipelineError && e.code === "LLM_AUTH_ERROR" && !e.message.includes("secret"),
    );

    // Stale retired GEMINI_MODEL (HTTP 404) automatically falls back to gemini-helium and ignores thought parts
    const prevModel = process.env.GEMINI_MODEL;
    process.env.GEMINI_MODEL = "gemini-2.5-flash";
    const tried: string[] = [];
    try {
      globalThis.fetch = async (input) => {
        const m = String(input).match(/\/models\/([^:]+):generateContent/);
        const modelName = m?.[1] ? decodeURIComponent(m[1]) : "";
        tried.push(modelName);
        if (modelName === "gemini-2.5-flash") {
          return new Response('{"error":{"code":404,"message":"model no longer available"}}', { status: 404 });
        }
        return new Response(JSON.stringify({
          candidates: [{
            finishReason: "STOP",
            content: {
              parts: [
                { thought: true, text: "Internal reasoning about the candidate." },
                {
                  text: JSON.stringify({
                    summary: "AI Builder internship",
                    matchSummary: "Strong AI & TypeScript background",
                    subject: "Summer Intern — AI Builder",
                    body: "Hi Christina,\n\nI would love to connect about the AI Builder internship.",
                  }),
                },
              ],
            },
          }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      };
      const recovered = await generateEmail(
        "Synthetic resume with more than forty characters of AI experience.",
        { title: "Summer Intern - AI Builder", company: "Salesforce" },
        { name: "Christina", email: "christina@salesforce.com" },
        "test-gemini-key",
      );
      assert.deepEqual(tried, ["gemini-2.5-flash", "gemini-helium"]);
      assert.equal(recovered.model, "gemini-helium");
      assert.equal(recovered.subject, "Summer Intern — AI Builder");

      // Transient HTTP 503 overload on gemini-helium retries once, then falls back to gemini-4-hydrogen
      process.env.GEMINI_MODEL = "gemini-helium";
      const tried503: string[] = [];
      globalThis.fetch = async (input) => {
        const m = String(input).match(/\/models\/([^:]+):generateContent/);
        const modelName = m?.[1] ? decodeURIComponent(m[1]) : "";
        tried503.push(modelName);
        if (modelName === "gemini-helium") {
          return new Response('{"error":{"code":503,"message":"overloaded"}}', { status: 503 });
        }
        return new Response(JSON.stringify({
          candidates: [{
            finishReason: "STOP",
            content: {
              parts: [{
                text: JSON.stringify({
                  summary: "AI Builder internship",
                  matchSummary: "Strong background",
                  subject: "AI Builder Intern — Follow-up",
                  body: "Hi Christina,\n\nReaching out about the AI Builder internship.",
                }),
              }],
            },
          }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      };
      const recovered503 = await generateEmail(
        "Synthetic resume with more than forty characters of AI experience.",
        { title: "Summer Intern - AI Builder", company: "Salesforce" },
        { name: "Christina", email: "cfromson@salesforce.com" },
        "test-gemini-key",
      );
      assert.deepEqual(tried503, ["gemini-helium", "gemini-helium", "gemini-4-hydrogen"]);
      assert.equal(recovered503.model, "gemini-4-hydrogen");
    } finally {
      if (prevModel === undefined) delete process.env.GEMINI_MODEL;
      else process.env.GEMINI_MODEL = prevModel;
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("Gemini grounded search falls back to gemini-2.5-flash-lite when primary model rejects search grounding", async () => {
  const { geminiGroundedSearch } = await import("./gemini");
  const original = globalThis.fetch;
  const calledModels: string[] = [];
  try {
    globalThis.fetch = async (input) => {
      const url = String(input);
      const m = url.match(/\/models\/([^:]+):generateContent/);
      if (m?.[1]) calledModels.push(decodeURIComponent(m[1]));
      if (calledModels.length === 1) {
        return new Response("Search grounding requires billing on this model", { status: 400 });
      }
      return new Response(JSON.stringify({
        candidates: [{
          content: { parts: [{ text: '{"candidates":[]}' }] },
          groundingMetadata: { webSearchQueries: ["acme recruiter"], groundingChunks: [{ web: { uri: "https://example.com", title: "Example" } }] },
        }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const res = await geminiGroundedSearch("find recruiters", "test-key");
    assert.equal(res?.text, '{"candidates":[]}');
    assert.deepEqual(calledModels, ["gemini-helium", "gemini-2.5-flash-lite"]);
  } finally {
    globalThis.fetch = original;
  }
});

test("draft MIME preserves Unicode, uses the reviewed recipient, and rejects header injection", () => {
  const email = { to: "talent@example.com", subject: "Développeur — interest", body: "Hello,\nMy experience includes TypeScript.\nThank you." };
  const mime = Buffer.from(draftMessage("test-run", email), "base64url").toString("utf8");
  assert.match(mime, /To: talent@example.com\r\n/);
  assert.match(mime, /Message-ID: <outreach-test-run@draft.local>/);
  assert.equal(Buffer.from(mime.split("\r\n\r\n")[1]!, "base64").toString("utf8"), email.body.replace(/\n/g, "\r\n"));
  assert.throws(() => draftMessage("test-run", { ...email, to: "a@example.com\r\nBcc: b@example.com" }), PipelineError);
  assert.throws(() => draftMessage("test-run", { ...email, subject: "x\r\nBcc: b@example.com" }), PipelineError);
});

test("Gmail supports zero-OAuth compose fallback and creates real drafts without retrying uncertain responses", async () => {
  const originalFetch = globalThis.fetch;
  const originalGetToken = OAuth2Client.prototype.getAccessToken;
  const prevEnv = {
    GOOGLE_OAUTH_CLIENT_ID: process.env.GOOGLE_OAUTH_CLIENT_ID,
    GOOGLE_OAUTH_CLIENT_SECRET: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
    GMAIL_REFRESH_TOKEN: process.env.GMAIL_REFRESH_TOKEN,
  };
  const email = { to: "talent@example.com", subject: "Role", body: "Hello, I am interested." };
  let calls = 0;
  try {
    // 1. Without Gmail OAuth configured, returns ready-to-copy + Gmail Compose URL with zero network calls
    delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    delete process.env.GMAIL_REFRESH_TOKEN;
    const fallback = await createGmailDraft("test-compose", email);
    assert.equal(fallback.draftCreated, false);
    assert.equal(fallback.readyToCopy, true);
    assert.match(String(fallback.gmailComposeUrl), /^https:\/\/mail\.google\.com\/mail\/\?view=cm/);

    // 2. With Gmail OAuth env vars configured, posts draft once and never retries uncertain responses
    process.env.GOOGLE_OAUTH_CLIENT_ID = "test-client";
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = "test-secret";
    process.env.GMAIL_REFRESH_TOKEN = "test-refresh-token";
    OAuth2Client.prototype.getAccessToken = (async () => ({ token: "test-access-token" })) as any;
    globalThis.fetch = async (input, init) => {
      calls++;
      assert.equal(String(input), "https://gmail.googleapis.com/gmail/v1/users/me/drafts");
      assert.equal(init?.method, "POST");
      assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer test-access-token");
      const payload = JSON.parse(String(init?.body));
      assert.equal(typeof payload.message.raw, "string");
      return new Response(JSON.stringify({ id: "draft-unit-test" }), { status: 200 });
    };
    const result = await createGmailDraft("test-run", email);
    assert.equal(result.draftCreated, true);
    assert.equal(result.simulated, false);
    assert.equal(calls, 1);

    globalThis.fetch = async () => { calls++; throw new Error("connection interrupted"); };
    await assert.rejects(createGmailDraft("test-run-2", email), (e: unknown) => e instanceof PipelineError && e.code === "GMAIL_DRAFT_UNCERTAIN");
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
    OAuth2Client.prototype.getAccessToken = originalGetToken;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("public extraction parses structured jobs, direct contacts, rejects unsafe redirects and bounds page size", async () => {
  const original = https.get;
  let mode = "job";
  try {
    https.get = ((...args: any[]) => {
      const callback = args[2];
      const response = new Readable({ read() {} }) as Readable & { statusCode: number; headers: Record<string, string> };
      response.statusCode = mode === "redirect" ? 302 : 200;
      response.headers = mode === "redirect" ? { location: "http://169.254.169.254/metadata" } : { "content-type": "text/html" };
      queueMicrotask(() => {
        callback(response);
        if (mode === "job") {
          response.push('<html><script type="application/ld+json">{"@type":"JobPosting","title":"Backend Engineer, Payments","hiringOrganization":{"name":"Example Co","url":"https://www.example.com"},"jobLocation":{"address":{"addressLocality":"San Francisco","addressRegion":"CA"}},"description":"Build reliable distributed APIs and services using Node.js and PostgreSQL with our payments team."}</script><main>Recruiter: Elena Gomez (elena.gomez@example.com)</main></html>');
          response.push(null);
        } else if (mode === "large") {
          response.push("a".repeat(1_000_001));
          response.push(null);
        } else response.push(null);
      });
      return new EventEmitter();
    }) as typeof https.get;
    const extracted = await extractJob("https://example.com/posting");
    assert.equal(extracted.title, "Backend Engineer, Payments");
    assert.equal(extracted.company, "Example Co");
    assert.equal(extracted.companyDomain, "example.com");
    assert.equal(extracted.department, "Payments");
    assert.equal(extracted.location, "San Francisco, CA");
    assert.equal(extracted.functionArea, "engineering");
    assert.equal((extracted.directContacts as any[])[0]?.email, "elena.gomez@example.com");

    mode = "redirect";
    await assert.rejects(extractJob("https://example.com/posting"), (e: unknown) => e instanceof PipelineError && e.code === "PRIVATE_NETWORK");
    mode = "large";
    await assert.rejects(extractJob("https://example.com/posting"), (e: unknown) => e instanceof PipelineError && e.code === "PAGE_TOO_LARGE");
  } finally { https.get = original; }
});

function fakeSseResponse() {
  const res = new EventEmitter() as EventEmitter & { headers: Record<string, string>; writes: string[]; ended: boolean; set: (k: string, v: string) => void; setHeader: (k: string, v: string) => void; flushHeaders: () => void; write: (s: string) => boolean; end: () => void };
  res.headers = {}; res.writes = []; res.ended = false;
  res.set = (k, v) => { res.headers[k] = v; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.flushHeaders = () => {};
  res.write = (s) => { res.writes.push(s); return true; };
  res.end = () => { res.ended = true; };
  return res;
}

test("SSE disconnect during first DB read stops without writing or further reads", async () => {
  const res = fakeSseResponse();
  let reads = 0;
  let finishRead!: (run: Run) => void;
  const loadRun = () => {
    reads++;
    return new Promise<Run | null>(resolve => { finishRead = resolve; });
  };
  const running = streamEvents(res as unknown as ExpressResponse, loadRun, 0);
  res.emit("close");
  finishRead({ id: "sse-1", jobUrl: "https://example.com/job", mode: "demo", status: "running", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), steps: [], events: [{ runId: "sse-1", eventId: 1, step: 0, type: "run_created", timestamp: new Date().toISOString(), message: "Created" }] });
  await running;
  assert.equal(reads, 1);
  assert.deepEqual(res.writes, []);
});

test("SSE disconnect cancels its poll timer immediately", async () => {
  const res = fakeSseResponse();
  let reads = 0;
  const run: Run = { id: "sse-2", jobUrl: "https://example.com/job", mode: "demo", status: "running", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), steps: [], events: [] };
  const running = streamEvents(res as unknown as ExpressResponse, async () => { reads++; return run; }, 0);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(reads, 1);
  const start = Date.now();
  res.emit("close");
  await running;
  assert.ok(Date.now() - start < 100);
  assert.equal(reads, 1);
});
