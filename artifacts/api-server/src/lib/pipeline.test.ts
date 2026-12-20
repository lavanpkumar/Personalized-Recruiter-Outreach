import test from "node:test";
import assert from "node:assert/strict";
import { publicUrl, extractJob } from "./public-page";
import { suitableContacts, findRecruiters } from "./hunter";
import { PipelineError } from "./pipeline-error";
import { performStep } from "./provider-steps";
import type { Run, RunInput } from "@workspace/api-zod";
import https from "node:https";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import type { Response } from "express";
import { streamEvents } from "./event-stream";
import { parseEmail } from "./claude";
import { draftMessage, createGmailDraft } from "./gmail";
import { ReplitConnectors } from "@replit/connectors-sdk";

test("rejects local, reserved, credentialed and non-web URLs", () => {
  for (const url of ["http://localhost/a", "http://127.0.0.1/a", "http://2130706433/a", "http://0x7f000001/a", "http://10.0.0.1/a", "http://169.254.169.254/a", "http://192.168.1.1/a", "http://[::1]/a", "file:///etc/passwd", "https://user:pass@example.com/", "https://example.com:8443/a"]) {
    assert.throws(() => publicUrl(url), PipelineError, url);
  }
  assert.equal(publicUrl("https://example.com/job").hostname, "example.com");
});

test("DNS resolution to private networks is rejected before connecting", async () => {
  await assert.rejects(extractJob("https://127.0.0.1.nip.io/job"), (error: unknown) => error instanceof PipelineError && error.code === "PRIVATE_NETWORK");
});

test("Hunter prefers relevant contacts, never unrelated employees or invented addresses", () => {
  const contacts = suitableContacts({ domain: "example.com", emails: [
    { value: "ceo@example.com", position: "CEO", confidence: 100 },
    { value: "talent@example.com", position: "Talent Acquisition", confidence: 80, first_name: "Test" },
    { value: "hr@example.com", department: "hr", confidence: 99 },
  ] });
  assert.deepEqual(contacts.map(c => c.email), ["talent@example.com", "hr@example.com"]);
  assert.equal(contacts[0]!.simulated, false);
  assert.notEqual(contacts[0]!.id, contacts[1]!.id);
  assert.throws(() => suitableContacts({ emails: [{ value: "ceo@example.com", position: "CEO" }] }), (e: unknown) => e instanceof PipelineError && e.code === "NO_RECRUITER");
  assert.throws(() => suitableContacts({ emails: [{ position: "Recruiter" }] }), (e: unknown) => e instanceof PipelineError && e.code === "NO_CONTACT_EMAIL");
  assert.equal(suitableContacts({ emails: [
    null, { position: "Recruiter", value: "invalid" },
    { position: "Recruiter", value: "talent@example.com" },
    { position: "Recruiter", value: "TALENT@example.com" },
  ] }).length, 1);
});

test("missing Hunter configuration fails without network or fabricated result", async () => {
  await assert.rejects(findRecruiters({ companyDomain: "example.com" }, ""), (e: unknown) => e instanceof PipelineError && e.code === "HUNTER_UNCONFIGURED");
});

test("Hunter uses fixed documented endpoint, safe header auth, and safe errors", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin + url.pathname, "https://api.hunter.io/v2/domain-search");
      assert.equal(url.searchParams.get("domain"), "example.com");
      assert.equal(url.searchParams.has("api_key"), false);
      assert.equal(url.searchParams.get("limit"), "10");
      assert.equal(url.searchParams.get("department"), "hr");
      assert.equal((init?.headers as Record<string, string>)["X-API-KEY"], "unit-test-credential");
      return new Response(JSON.stringify({ data: { emails: [{ value: "talent@example.com", position: "Recruiter" }] } }), { status: 200 });
    };
    assert.equal((await findRecruiters({ companyDomain: "example.com" }, "unit-test-credential"))[0]!.email, "talent@example.com");
    globalThis.fetch = async () => new Response("sensitive provider body", { status: 401 });
    await assert.rejects(findRecruiters({ companyDomain: "example.com" }, "unit-test-credential"), (e: unknown) => e instanceof PipelineError && e.code === "HUNTER_HTTP_401" && !e.message.includes("sensitive"));
  } finally { globalThis.fetch = original; }
});

test("Gmail requires explicit approval, including when a connection is configured", async () => {
  const input: RunInput = { jobUrl: "https://example.com/", resumeText: "Test resume containing at least forty characters.", mode: "live" };
  const run: Run = { id: "test", jobUrl: input.jobUrl, mode: "live", status: "running", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), steps: [], events: [] };
  await assert.rejects(performStep(5, input, run, { userId: "owner-test", isOwner: true }), (e: unknown) => e instanceof PipelineError && e.code === "DRAFT_NOT_APPROVED");
});

test("Claude result validation rejects incomplete JSON and header injection", () => {
  const valid = { summary: "Job summary", matchSummary: "Resume evidence and gaps", subject: "Interest in your role", body: "Hello, I would like to discuss this position." };
  assert.equal(parseEmail(JSON.stringify(valid)).subject, valid.subject);
  assert.throws(() => parseEmail("not json"), PipelineError);
  assert.throws(() => parseEmail(JSON.stringify({ ...valid, subject: "Role\r\nBcc: attacker@example.com" })), PipelineError);
  assert.throws(() => parseEmail(JSON.stringify({ subject: "Role" })), PipelineError);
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

test("Gmail creates drafts only and does not retry an uncertain response", async () => {
  const original = ReplitConnectors.prototype.proxy;
  const email = { to: "talent@example.com", subject: "Role", body: "Hello, I am interested." };
  let calls = 0;
  try {
    ReplitConnectors.prototype.proxy = async (connector, path, options) => {
      calls++;
      assert.equal(connector, "google-mail");
      assert.equal(path, "/gmail/v1/users/me/drafts");
      assert.equal(options?.method, "POST");
      const payload = JSON.parse(String(options?.body));
      assert.equal(typeof payload.message.raw, "string");
      return new Response(JSON.stringify({ id: "draft-unit-test" }), { status: 200 });
    };
    const result = await createGmailDraft("test-run", email);
    assert.equal(result.draftCreated, true);
    assert.equal(result.simulated, false);
    assert.equal(calls, 1);
    ReplitConnectors.prototype.proxy = async () => { calls++; throw new Error("connection interrupted"); };
    await assert.rejects(createGmailDraft("test-run-2", email), (e: unknown) => e instanceof PipelineError && e.code === "GMAIL_DRAFT_UNCERTAIN");
    assert.equal(calls, 2);
  } finally { ReplitConnectors.prototype.proxy = original; }
});

test("public extraction parses structured jobs, rejects unsafe redirects and bounds page size", async () => {
  const original = https.get;
  let mode = "job";
  try {
    https.get = ((...args: any[]) => {
      const callback = args[2];
      const response = new Readable({ read() {} }) as Readable & { statusCode: number; headers: Record<string, string> };
      response.statusCode = mode === "redirect" ? 302 : 200;
      response.headers = mode === "redirect" ? { location: "http://169.254.169.254/metadata" } : { "content-type": "text/html" };
      const request = new EventEmitter();
      queueMicrotask(() => {
        callback(response);
        if (response.destroyed) return;
        response.push(mode === "large" ? "x".repeat(1_000_001) : `<html><script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title: "Platform Engineer", hiringOrganization: { name: "Test Company", sameAs: "https://example.com" }, description: "Build reliable distributed services with a collaborative engineering team. Work on TypeScript and React products." })}</script><body>Public posting</body></html>`);
        response.push(null);
      });
      return request;
    }) as typeof https.get;
    const job = await extractJob("https://example.com/job");
    assert.equal(job.title, "Platform Engineer");
    assert.equal(job.companyDomain, "example.com");
    assert.equal(job.simulated, false);
    mode = "redirect";
    await assert.rejects(extractJob("https://example.com/job"), (e: unknown) => e instanceof PipelineError && e.code === "PRIVATE_NETWORK");
    mode = "large";
    await assert.rejects(extractJob("https://example.com/job"), (e: unknown) => e instanceof PipelineError && e.code === "PAGE_TOO_LARGE");
  } finally { https.get = original; }
});

test("SSE disconnect during first DB read stops without writing or further reads", async () => {
  const response = new EventEmitter() as EventEmitter & { destroyed: boolean; end: () => void };
  response.destroyed = false;
  response.end = () => assert.fail("Must not write to a disconnected response");
  let release!: (run: Run | null) => void;
  let reads = 0;
  const work = streamEvents(response as unknown as Response, () => { reads++; return new Promise(resolve => { release = resolve; }); }, 0);
  response.emit("close");
  release(null);
  await work;
  assert.equal(reads, 1);
  assert.equal(response.listenerCount("close"), 0);
});

test("SSE disconnect cancels its poll timer immediately", async () => {
  const response = new EventEmitter() as any;
  response.destroyed = false;
  response.set = () => {};
  response.flushHeaders = () => {};
  response.end = () => assert.fail("Must not write to a disconnected response");
  response.write = () => { queueMicrotask(() => response.emit("close")); return true; };
  let reads = 0;
  const run: Run = { id: "test", jobUrl: "https://example.com", mode: "demo", status: "running", createdAt: "", updatedAt: "", events: [], steps: [] };
  await streamEvents(response, async () => { reads++; return run; }, 0);
  assert.equal(reads, 1);
  assert.equal(response.listenerCount("close"), 0);
});
