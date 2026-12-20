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
      if ([301, 302, 303, 307, 308].includes(status)) {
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
const ignoredLocalPart = /^(no-?reply|donotreply|privacy|legal|support|help|security|abuse|press|media|pr|marketing|sales|billing|accounts|info|hello|contact|admin|webmaster|accessibility|accommodations?|eeo|compliance|dmca|copyright|dpo|gdpr|feedback|newsletter)$/i;

export type CompanyHints = { companyName?: string; companyDomain?: string };

export type DirectPageContact = {
  name: string | null;
  email: string | null;
  role: string | null;
  linkedinUrl: string | null;
};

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

export function classifySeniority(title: string, text: string): string {
  const t = title.toLowerCase();
  if (/\b(intern|internship|co-?op)\b/.test(t)) return "intern";
  if (/\b(new grad|university grad|campus|early career|entry[- ]level|graduate)\b/.test(t)) return "new_grad";
  if (/\b(vp|vice president|chief|cto|ceo|cpo|cfo|svp|evp|head of)\b/.test(t)) return "executive";
  if (/\b(director|manager|engineering manager|em\b|team lead|tech lead manager)\b/.test(t)) return "manager";
  if (/\b(staff|principal|distinguished|fellow|architect)\b/.test(t)) return "staff_principal";
  if (/\b(senior|sr\.?|lead|iii|iv|l5|l6)\b/.test(t)) return "senior";
  if (/\b(junior|jr\.?|associate|i\b)\b/.test(t)) return "junior";
  if (/\b(summer 20\d\d|fall 20\d\d|internship program)\b/i.test(text.slice(0, 1200))) return "intern";
  return "mid";
}

export function classifyFunctionArea(title: string, department: string | null, seniority: string): string {
  if (seniority === "intern" || seniority === "new_grad") return "campus_early_career";
  const combined = `${title} ${department ?? ""}`.toLowerCase();
  if (/\b(machine learning|ml\b|ai\b|artificial intelligence|llm|nlp|computer vision|research scientist|deep learning)\b/.test(combined)) return "ml_ai";
  if (/\b(security|appsec|infosec|cybersecurity|trust & safety|threat|penetration)\b/.test(combined)) return "security";
  if (/\b(data scien|data engineer|analytics|business intelligence|bi\b|quantitative)\b/.test(combined)) return "data";
  if (/\b(engineer|developer|software|swe\b|backend|frontend|full[- ]?stack|ios|android|mobile|devops|sre|infrastructure|platform|systems|embedded|firmware|cloud|qa\b|test automation)\b/.test(combined)) return "engineering";
  if (/\b(product manager|product management|pm\b|tpm\b|technical program|program manager)\b/.test(combined)) return "product";
  if (/\b(design|ux\b|ui\b|product designer|brand designer|user research|ux research)\b/.test(combined)) return "design";
  if (/\b(sales|account executive|ae\b|sdr\b|bdr\b|solutions engineer|sales engineer|go-to-market|gtm\b|partnerships|customer success|revenue)\b/.test(combined)) return "sales_gtm";
  if (/\b(marketing|growth|communications|demand gen|content|brand|seo|product marketing)\b/.test(combined)) return "marketing";
  if (/\b(legal|counsel|attorney|paralegal|privacy|compliance)\b/.test(combined)) return "legal";
  if (/\b(finance|accounting|operations|strategy|bizops|fp&a|supply chain|procurement)\b/.test(combined)) return "finance_ops";
  return "general";
}

function extractLocationFromJsonLd(job: Record<string, any> | undefined): string | null {
  if (!job) return null;
  const rawLoc = Array.isArray(job.jobLocation) ? job.jobLocation[0] : job.jobLocation;
  const addr = rawLoc?.address;
  const parts: string[] = [];
  if (typeof addr === "string" && addr.trim()) parts.push(addr.trim());
  else if (addr && typeof addr === "object") {
    for (const k of ["addressLocality", "addressRegion", "addressCountry"]) {
      const v = typeof addr[k] === "string" ? addr[k].trim() : typeof addr[k]?.name === "string" ? addr[k].name.trim() : "";
      if (v && !parts.includes(v)) parts.push(v);
    }
  }
  if (!parts.length && typeof job.jobLocationType === "string" && /telecommute|remote/i.test(job.jobLocationType)) {
    return "Remote";
  }
  return parts.length ? parts.join(", ").slice(0, 120) : null;
}

function extractDepartment(title: string, job: Record<string, any> | undefined, text: string): string | null {
  for (const field of [job?.department, job?.occupationalCategory, job?.industry]) {
    if (typeof field === "string" && field.trim() && field.trim().length <= 80) return field.trim();
  }
  const headingMatch = text.slice(0, 2000).match(/\b(?:Team|Department|Organization|Division)\s*:\s*([A-Z][A-Za-z0-9 &/,-]{2,55})(?:\s{2,}|\.|;|\||$)/);
  if (headingMatch?.[1]) return headingMatch[1].trim();
  // Title suffix like "Senior Software Engineer, Payments" or "Backend Engineer - Core Infrastructure"
  const suffixMatch = title.match(/(?:,|—|–|\s-\s|\()\s*([A-Z][A-Za-z0-9 &/]{2,40})\)?$/);
  if (suffixMatch?.[1] && !/^(remote|hybrid|onsite|us|usa|uk|eu|full[- ]?time|contract|intern|new grad)$/i.test(suffixMatch[1].trim())) {
    return suffixMatch[1].trim();
  }
  return null;
}

function extractDirectContacts($: ReturnType<typeof load>, job: Record<string, any> | undefined, text: string): { directContacts: DirectPageContact[]; observedEmails: string[] } {
  const directContacts: DirectPageContact[] = [];
  const observedEmails = new Set<string>();
  const seenKeys = new Set<string>();

  const addContact = (c: DirectPageContact) => {
    const email = c.email?.trim().toLowerCase() || null;
    if (email) {
      const local = email.split("@")[0] ?? "";
      if (ignoredLocalPart.test(local)) return;
      observedEmails.add(email);
    }
    const key = (email || c.linkedinUrl?.toLowerCase() || c.name?.toLowerCase() || "").trim();
    if (!key || seenKeys.has(key)) return;
    seenKeys.add(key);
    directContacts.push({ ...c, email });
  };

  // 1. JSON-LD applicationContact
  const rawContacts = Array.isArray(job?.applicationContact) ? job.applicationContact : job?.applicationContact ? [job.applicationContact] : [];
  for (const c of rawContacts) {
    if (!c || typeof c !== "object") continue;
    const email = typeof c.email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email.trim()) ? c.email.trim() : null;
    const name = typeof c.name === "string" && c.name.trim() ? c.name.trim().slice(0, 100) : null;
    const role = typeof c.contactType === "string" && c.contactType.trim() ? c.contactType.trim().slice(0, 100) : "Application Contact";
    if (email || name) addContact({ name, email, role, linkedinUrl: null });
  }

  // 2. HTML mailto: and LinkedIn /in/ links
  $('a[href^="mailto:"]').each((_, el) => {
    const href = $(el).attr("href") ?? "";
    const email = href.replace(/^mailto:/i, "").split("?")[0]?.trim() ?? "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
    const linkText = $(el).text().trim();
    const looksLikeName = /^[A-Z][a-z]+(?:\s+[A-Z][a-z'-]+){1,2}$/.test(linkText);
    addContact({
      name: looksLikeName ? linkText : null,
      email,
      role: /recruit|talent|hiring|career|jobs/i.test(email) ? "Recruiting Contact" : "Job Posting Contact",
      linkedinUrl: null,
    });
  });

  $('a[href*="linkedin.com/in/"]').each((_, el) => {
    const href = $(el).attr("href") ?? "";
    const match = href.match(/https?:\/\/(?:www\.)?linkedin\.com\/in\/[A-Za-z0-9_-]+/i);
    if (!match) return;
    const linkText = $(el).text().trim();
    const looksLikeName = /^[A-Z][a-z]+(?:\s+[A-Z][a-z'-]+){1,2}$/.test(linkText);
    addContact({
      name: looksLikeName ? linkText : null,
      email: null,
      role: "Linked on Job Posting",
      linkedinUrl: match[0],
    });
  });

  // 3. Explicit recruiter / hiring manager lines in text
  const namedRegex = /\b(Recruiter|Talent Partner|Hiring Manager|Point of Contact)\s*:\s*([A-Z][a-z]+(?:\s+[A-Z][a-z'-]+){1,2})(?:\s*\(?([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\)?)?/g;
  for (const m of text.matchAll(namedRegex)) {
    const role = m[1]!.trim();
    const name = m[2]!.trim();
    const email = m[3]?.trim() || null;
    addContact({ name, email, role, linkedinUrl: null });
  }

  // 4. Plain-text email mentions in body
  const emailRegex = /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
  for (const m of text.matchAll(emailRegex)) {
    const email = m[1]!.toLowerCase();
    const local = email.split("@")[0] ?? "";
    if (!ignoredLocalPart.test(local)) observedEmails.add(email);
  }

  return { directContacts: directContacts.slice(0, 6), observedEmails: [...observedEmails].slice(0, 10) };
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
      const rawCompanyName = (typeof org === "string" ? org : typeof org?.name === "string" ? org.name : "").trim().slice(0, 200);
      const company = rawCompanyName.replace(/^\d{1,5}\s*[-–—]?\s+(?=[A-Za-z])/, "").trim();
      // Do not mistake a job board's domain for the hiring company.
      if (!companyDomain && !nonEmployerHost.test(url.hostname)) {
        try { companyDomain = normalizeCompanyHints({ companyDomain: url.hostname }).companyDomain; } catch { /* No safe employer domain. */ }
      }

      const location = extractLocationFromJsonLd(job);
      const department = extractDepartment(title, job, text);
      const seniority = classifySeniority(title, text);
      const functionArea = classifyFunctionArea(title, department, seniority);
      const visibleText = ($("main").text() || $("body").text()).replace(/\s+/g, " ").trim().slice(0, 15000);
      const { directContacts, observedEmails } = extractDirectContacts($, job, `${text}\n${visibleText}`);

      return {
        title,
        description: text,
        sourceUrl: url.href,
        company: manual.companyName || company || null,
        companyDomain: manual.companyDomain || (manual.companyName ? null : companyDomain || null),
        companySource: manual.companyDomain || manual.companyName ? "User-provided company override" : company ? "JobPosting hiring organization" : companyDomain ? "Company careers-page domain" : "Unknown — add company details and retry",
        department,
        location,
        seniority,
        functionArea,
        directContacts,
        observedEmails,
        extraction: job ? "JobPosting structured metadata" : "Public page text (verify company before outreach)",
        simulated: false,
      };
    }
    throw new PipelineError("TOO_MANY_REDIRECTS", "The job page exceeded four safe redirects.");
  } catch (error) {
    if (error instanceof PipelineError) throw error;
    throw new PipelineError("PAGE_UNAVAILABLE", "Could not retrieve the public job page within 15 seconds. Check the link or try another posting.");
  }
}
