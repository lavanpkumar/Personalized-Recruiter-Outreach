import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import ipaddr from "ipaddr.js";
import { load } from "cheerio";
import { PipelineError } from "./pipeline-error";

export function publicUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new PipelineError("INVALID_URL", "Enter a valid public HTTP or HTTPS job URL."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      (url.port && !["80", "443"].includes(url.port))) {
    throw new PipelineError("UNSAFE_URL", "Only public HTTP/HTTPS URLs on standard ports, without credentials, are supported.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || !host.includes(".")) {
    throw new PipelineError("PRIVATE_NETWORK", "Local and private-network URLs are not allowed.");
  }
  if (ipaddr.isValid(host) && ipaddr.process(host).range() !== "unicast") {
    throw new PipelineError("PRIVATE_NETWORK", "Local, reserved and private-network addresses are not allowed.");
  }
  return url;
}

async function readPage(url: URL, signal: AbortSignal): Promise<{ html?: string; redirect?: string }> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await Promise.race([
    lookup(host, { all: true }),
    new Promise<never>((_, reject) => {
      if (signal.aborted) reject(new Error("aborted"));
      else signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }),
  ]);
  if (!addresses.length || addresses.some(a => ipaddr.process(a.address).range() !== "unicast")) {
    throw new PipelineError("PRIVATE_NETWORK", "The job URL resolves to a private or reserved network.");
  }
  // Pin the validated DNS address at socket creation to prevent DNS rebinding.
  const address = addresses[0]!;
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).get(url, {
      signal,
      agent: false,
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      },
      headers: { "User-Agent": "RecruitingOutreach/1.0", Accept: "text/html,application/xhtml+xml", "Accept-Encoding": "identity" },
    }, response => {
      const status = response.statusCode ?? 500;
      if ([301,302,303,307,308].includes(status)) {
        const redirect = response.headers.location;
        response.destroy();
        if (!redirect) reject(new PipelineError("BAD_REDIRECT", "Job page redirected without a destination."));
        else resolve({ redirect });
        return;
      }
      if (status < 200 || status >= 300) {
        response.destroy(); reject(new PipelineError("PAGE_HTTP_ERROR", `Job page returned HTTP ${status}. It may block automated access.`)); return;
      }
      if (!/text\/html|application\/xhtml\+xml/i.test(response.headers["content-type"] ?? "")) {
        response.destroy(); reject(new PipelineError("UNSUPPORTED_PAGE", "The job URL must return an HTML page, not a PDF or other download.")); return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1_000_000) {
          response.destroy(); reject(new PipelineError("PAGE_TOO_LARGE", "Job page exceeded the 1 MB extraction limit."));
        } else chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => resolve({ html: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
  });
}

const nonEmployerHost = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|workdayjobs\.com|myworkdayjobs\.com|linkedin\.com|indeed\.com|smartrecruiters\.com|workable\.com|recruitee\.com|teamtailor\.com|icims\.com|taleo\.net|jobvite\.com|bamboohr\.com|applytojob\.com|facebook\.com|twitter\.com|x\.com|wikipedia\.org)$/i;
export type CompanyHints = { companyName?: string; companyDomain?: string };

export function normalizeCompanyHints(input: CompanyHints): CompanyHints {
  const result: CompanyHints = {};
  if (input.companyName !== undefined) {
    const name = input.companyName.trim();
    if (!name || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name)) {
      throw new PipelineError("INVALID_COMPANY", "Enter a company name of 1–200 characters without control characters.");
    }
    result.companyName = name;
  }
  if (input.companyDomain !== undefined) {
    const raw = input.companyDomain.trim();
    try {
      if (!raw || raw.length > 2048) throw new Error("Invalid domain");
      const url = publicUrl(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
      const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
      if (ipaddr.isValid(host) || !/^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,63}$/.test(host) || nonEmployerHost.test(host)) throw new Error("Not an employer domain");
      result.companyDomain = host.replace(/^(careers|jobs)\./, "");
    } catch {
      throw new PipelineError("INVALID_COMPANY", "Enter the hiring company's own website or domain, such as example.com—not a job-board URL, email address or IP address.");
    }
  }
  return result;
}

export async function extractJob(raw: string, hints: CompanyHints = {}): Promise<Record<string, unknown>> {
  const manual = normalizeCompanyHints(hints);
  const signal = AbortSignal.timeout(15_000);
  let url = publicUrl(raw);
  try {
    for (let redirects = 0; redirects <= 4; redirects++) {
      const page = await readPage(url, signal);
      if (page.redirect) {
        url = publicUrl(new URL(page.redirect, url).href);
        continue;
      }
      const $ = load(page.html!);
      let job: Record<string, any> | undefined;
      const organizations = new Map<string, Record<string, any>>();
      let nodes = 0;
      const visit = (value: any, depth = 0): void => {
        if (depth > 12 || !value || typeof value !== "object" || nodes++ > 2000) return;
        if (Array.isArray(value)) { value.forEach(v => visit(v, depth + 1)); return; }
        if (typeof value["@id"] === "string" && (value.name || value.url || value.sameAs)) organizations.set(value["@id"], value);
        if (!job && (value["@type"] === "JobPosting" || (Array.isArray(value["@type"]) && value["@type"].includes("JobPosting")))) job = value;
        for (const child of Object.values(value)) visit(child, depth + 1);
      };
      $('script[type="application/ld+json"]').each((_, el) => {
        try { visit(JSON.parse($(el).text())); } catch { /* Ignore malformed publisher metadata. */ }
      });
      $("script,style,nav,footer,header,noscript").remove();
      const text = (job?.description ? load(String(job.description)).text() : $("main").text() || $("body").text()).replace(/\s+/g, " ").trim().slice(0, 15000);
      const title = String(job?.title || $("h1").first().text() || $("title").text()).trim().slice(0, 300);
      if (!title || text.length < 80) throw new PipelineError("NO_JOB_DETAILS", "Could not extract enough job details. Try a public job posting with readable text.");
      const rawOrg = Array.isArray(job?.hiringOrganization) ? job.hiringOrganization[0] : job?.hiringOrganization;
      const org = rawOrg && typeof rawOrg === "object" && typeof rawOrg["@id"] === "string"
        ? { ...organizations.get(rawOrg["@id"]), ...rawOrg } : rawOrg;
      let companyDomain: string | undefined;
      for (const candidate of [org?.url, ...(Array.isArray(org?.sameAs) ? org.sameAs : [org?.sameAs])]) {
        if (typeof candidate !== "string") continue;
        try { companyDomain = normalizeCompanyHints({ companyDomain: candidate }).companyDomain; break; } catch { /* Ignore social/job-board links; name search remains possible. */ }
      }
      const company = (typeof org === "string" ? org : typeof org?.name === "string" ? org.name : "").trim().slice(0, 200);
      // Do not mistake a job board's domain for the hiring company.
      if (!companyDomain && !nonEmployerHost.test(url.hostname)) {
        try { companyDomain = normalizeCompanyHints({ companyDomain: url.hostname }).companyDomain; } catch { /* No safe employer domain. */ }
      }
      return { title, description: text, sourceUrl: url.href,
        company: manual.companyName || company || null,
        companyDomain: manual.companyDomain || (manual.companyName ? null : companyDomain || null),
        companySource: manual.companyDomain || manual.companyName ? "User-provided company override" : company ? "JobPosting hiring organization" : companyDomain ? "Company careers-page domain" : "Unknown — add company details and retry",
        extraction: job ? "JobPosting structured metadata" : "Public page text (verify company before outreach)", simulated: false };
    }
    throw new PipelineError("TOO_MANY_REDIRECTS", "The job page exceeded four safe redirects.");
  } catch (error) {
    if (error instanceof PipelineError) throw error;
    throw new PipelineError("PAGE_UNAVAILABLE", "Could not retrieve the public job page within 15 seconds. Check the link or try another posting.");
  }
}
