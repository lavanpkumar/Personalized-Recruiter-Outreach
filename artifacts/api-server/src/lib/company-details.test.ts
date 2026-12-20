import assert from "node:assert/strict";
import test from "node:test";
import https from "node:https";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { extractJob, normalizeCompanyHints } from "./public-page";
import { PipelineError } from "./pipeline-error";
import { findRecruiters } from "./hunter";

test("manual company hints accept a name or employer URL and reject boards, credentials and private hosts", () => {
  assert.deepEqual(normalizeCompanyHints({ companyName: " Acme, Inc. ", companyDomain: "https://www.example.com/careers" }),
    { companyName: "Acme, Inc.", companyDomain: "example.com" });
  assert.deepEqual(normalizeCompanyHints({ companyDomain: "careers.example.com" }), { companyDomain: "example.com" });
  for (const domain of ["localhost", "127.0.0.1", "169.254.169.254", "jobs.lever.co/acme", "www.linkedin.com/company/acme", "someone@example.com", "https://user:pass@example.com", ""]) {
    assert.throws(() => normalizeCompanyHints({ companyDomain: domain }), (e: unknown) =>
      e instanceof PipelineError && e.code === "INVALID_COMPANY");
  }
  for (const name of [" ", "x".repeat(201), "Acme\r\nInjected"]) {
    assert.throws(() => normalizeCompanyHints({ companyName: name }), PipelineError);
  }
});

test("extraction resolves referenced organizations, excludes job boards and honors explicit company corrections", async () => {
  const original = https.get;
  let organization: unknown = { "@id": "#employer" };
  const description = "Build reliable distributed services with a collaborative engineering team. Work on TypeScript and React products.";
  try {
    https.get = ((...args: any[]) => {
      const response = new Readable({ read() {} }) as Readable & { statusCode: number; headers: Record<string, string> };
      response.statusCode = 200;
      response.headers = { "content-type": "text/html" };
      queueMicrotask(() => {
        args[2](response);
        response.push(`<html><script type="application/ld+json">${JSON.stringify({ "@graph": [
          { "@type": "JobPosting", title: "Platform Engineer", hiringOrganization: organization, description },
          { "@id": "#employer", "@type": "Organization", name: "Acme", sameAs: ["https://linkedin.com/company/acme", "https://www.example.com"] },
        ] })}</script><main>${description}</main></html>`);
        response.push(null);
      });
      return new EventEmitter();
    }) as typeof https.get;
    const job = await extractJob("https://jobs.lever.co/posting");
    assert.equal(job.company, "Acme");
    assert.equal(job.companyDomain, "example.com");
    assert.match(String(job.companySource), /hiring organization/);
    const byName = await extractJob("https://jobs.lever.co/posting", { companyName: "Correct Employer" });
    assert.equal(byName.company, "Correct Employer");
    assert.equal(byName.companyDomain, null, "manual name must not be ignored in favor of a detected domain");
    const byDomain = await extractJob("https://jobs.lever.co/posting", { companyDomain: "https://employer.example/careers" });
    assert.equal(byDomain.companyDomain, "employer.example");
    assert.match(String(byDomain.companySource), /User-provided/);
    organization = "Named Employer";
    assert.equal((await extractJob("https://jobs.lever.co/posting")).company, "Named Employer");
    organization = { name: "Social Only", sameAs: "https://linkedin.com/company/social-only" };
    assert.equal((await extractJob("https://jobs.lever.co/posting")).companyDomain, null);
    organization = undefined;
    const unknown = await extractJob("https://jobs.lever.co/posting");
    assert.equal(unknown.company, null);
    assert.equal(unknown.companyDomain, null);
  } finally { https.get = original; }
});

test("Hunter searches the user-provided company name when no employer domain is available", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async input => {
      calls++;
      const url = new URL(String(input));
      assert.equal(url.origin, "https://api.hunter.io");
      assert.equal(url.searchParams.get("company"), "Acme");
      assert.equal(url.searchParams.has("domain"), false);
      return new Response(JSON.stringify({ data: { emails: [{ value: "talent@example.com", position: "Recruiter" }] } }));
    };
    const contacts = await findRecruiters({ company: "Acme", companyDomain: null }, "synthetic-unit-key");
    assert.equal(contacts[0]?.email, "talent@example.com");
    await assert.rejects(findRecruiters({ company: " ", companyDomain: "" }, "synthetic-unit-key"),
      (e: unknown) => e instanceof PipelineError && e.code === "COMPANY_UNKNOWN");
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});
