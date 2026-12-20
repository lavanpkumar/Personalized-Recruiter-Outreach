import { randomUUID } from "node:crypto";
import { resolveMx } from "node:dns/promises";
import { load } from "cheerio";
import type { RecruiterContact } from "@workspace/api-zod";
import { geminiJsonCompletion } from "./gemini";
import { classifyFunctionArea, classifySeniority, normalizeCompanyHints, type DirectPageContact } from "./public-page";
import { PipelineError } from "./pipeline-error";
import { logger } from "./logger";

export type EmailPattern = "first.last" | "flast" | "first_last" | "firstlast" | "first";

export type SignalType =
  | "job_posting_direct"
  | "linkedin_hiring_post"
  | "linkedin_announcement_tag"
  | "role_matched_recruiter"
  | "hiring_manager"
  | "company_recruiting";

export type JobProfile = {
  title: string;
  company: string;
  companyDomain: string | null;
  department: string | null;
  location: string | null;
  seniority: string;
  functionArea: string;
  targetRecruiterTitles: string[];
  teamKeywords: string[];
  locationTokens: string[];
  sourceUrl: string | null;
  directContacts: DirectPageContact[];
  observedEmails: string[];
};

export type RawCandidate = {
  name: string;
  position: string;
  email: string | null;
  emailSource: "published_on_job_page" | "public_web" | "inferred_company_pattern" | null;
  organization: string | null;
  domain: string | null;
  signalType: SignalType;
  evidence: string;
  sourceUrl: string | null;
  linkedinUrl: string | null;
  location: string | null;
  provider: string;
};

export type WebSearchHit = {
  url: string;
  title: string;
  content: string;
  queryKind: "profile" | "post";
};

const mxCache = new Map<string, boolean>();

const PLACEHOLDER_NAMES = /^(jane doe|john doe|john smith|jane smith|test user|recruiter name|hiring manager|unknown|n\/a|name not provided|recruiter|talent acquisition)$/i;

const SPECIALTY_MAP: Record<string, { titles: string[]; regex: RegExp }> = {
  campus_early_career: {
    titles: ["University Recruiter", "Campus Recruiter", "Early Career Recruiter", "Emerging Talent Recruiter"],
    regex: /\b(university|campus|early career|emerging talent|student|intern|new grad|graduate|futureforce)\b/i,
  },
  ml_ai: {
    titles: ["AI/ML Recruiter", "Technical Recruiter", "Research Recruiter", "Engineering Recruiter"],
    regex: /\b(ai|ml|machine learning|research|technical|engineering|staffing)\b/i,
  },
  security: {
    titles: ["Security Recruiter", "Technical Recruiter", "Engineering Recruiter"],
    regex: /\b(security|infosec|trust|technical|engineering)\b/i,
  },
  data: {
    titles: ["Data Recruiter", "Technical Recruiter", "Analytics Recruiter", "Engineering Recruiter"],
    regex: /\b(data|analytics|ml|technical|engineering)\b/i,
  },
  engineering: {
    titles: ["Technical Recruiter", "Engineering Recruiter", "Staffing Recruiter", "R&D Recruiter"],
    regex: /\b(technical|engineering|swe|software|r&d|staffing|infra|platform|product & engineering|epd)\b/i,
  },
  product: {
    titles: ["Product Recruiter", "EPD Recruiter", "Technical Recruiter", "Product & Design Recruiter"],
    regex: /\b(product|epd|pm|program|technical)\b/i,
  },
  design: {
    titles: ["Design Recruiter", "Product Design Recruiter", "EPD Recruiter", "Creative Recruiter"],
    regex: /\b(design|ux|creative|brand|epd|product)\b/i,
  },
  sales_gtm: {
    titles: ["GTM Recruiter", "Sales Recruiter", "Commercial Recruiter", "Business Recruiter"],
    regex: /\b(gtm|go-to-market|sales|commercial|revenue|business|field)\b/i,
  },
  marketing: {
    titles: ["Marketing Recruiter", "GTM Recruiter", "Business Recruiter", "Growth Recruiter"],
    regex: /\b(marketing|growth|brand|gtm|business|commercial)\b/i,
  },
  legal: {
    titles: ["Legal Recruiter", "G&A Recruiter", "Corporate Recruiter"],
    regex: /\b(legal|g&a|corporate|business)\b/i,
  },
  finance_ops: {
    titles: ["G&A Recruiter", "Finance Recruiter", "Business Recruiter", "Corporate Recruiter"],
    regex: /\b(finance|g&a|operations|business|corporate)\b/i,
  },
  general: {
    titles: ["Technical Recruiter", "Talent Acquisition Partner", "Senior Recruiter", "Recruiting Lead"],
    regex: /\b(recruit\w*|talent|staffing|sourc\w*)\b/i,
  },
};

const TEAM_KEYWORD_CANDIDATES = [
  "payments", "infrastructure", "platform", "security", "cloud", "search", "ads", "growth",
  "ios", "android", "mobile", "frontend", "backend", "fullstack", "devops", "sre", "core",
  "ai", "ml", "llm", "data", "analytics", "enterprise", "fintech", "billing", "checkout",
  "identity", "trust", "safety", "marketplace", "supply chain", "logistics", "robotics",
  "embedded", "firmware", "hardware", "compiler", "database", "storage", "networking",
  "developer", "api", "sdk", "commerce", "consumer", "healthcare", "climate", "gaming",
  "agentforce", "mulesoft", "tableau", "slack", "crm",
];

export function cleanCompanyForSearch(raw: string): string {
  return raw
    .trim()
    .replace(/^\d{1,5}\s*[-–—]?\s+(?=[A-Za-z])/, "")
    .replace(/(?:,?\s+\b(?:inc\.?|llc\.?|l\.l\.c\.?|ltd\.?|limited|corp\.?|corporation|co\.?|company|plc\.?|gmbh|s\.?a\.?|holdings|group|technologies|international|usa|us)\b\.?)+$/i, "")
    .replace(/[,\s]+$/, "")
    .trim() || raw.trim();
}

export function analyzeJobProfile(job: Record<string, unknown>): JobProfile {
  const title = typeof job.title === "string" ? job.title.trim() : "";
  const description = typeof job.description === "string" ? job.description : "";
  const rawCompany = typeof job.company === "string" ? job.company.trim() : "";
  const rawDomain = typeof job.companyDomain === "string" ? job.companyDomain.trim().toLowerCase() : null;
  const company = rawCompany
    ? cleanCompanyForSearch(rawCompany)
    : (rawDomain ? rawDomain.split(".")[0]!.replace(/(^|\s)\w/g, m => m.toUpperCase()) : "");
  const department = typeof job.department === "string" && job.department.trim() ? job.department.trim() : null;
  const location = typeof job.location === "string" && job.location.trim() ? job.location.trim() : null;
  const seniority = typeof job.seniority === "string" && job.seniority.trim()
    ? job.seniority.trim()
    : classifySeniority(title, description);
  const functionArea = typeof job.functionArea === "string" && job.functionArea.trim()
    ? job.functionArea.trim()
    : classifyFunctionArea(title, department, seniority);

  const specialty = SPECIALTY_MAP[functionArea] ?? SPECIALTY_MAP.general!;
  const sourceUrl = typeof job.sourceUrl === "string" ? job.sourceUrl : null;
  const haystack = `${title} ${department ?? ""} ${sourceUrl ?? ""} ${description.slice(0, 1500)}`.toLowerCase();
  const teamKeywords = new Set<string>();
  if (department) {
    for (const token of department.toLowerCase().split(/[^a-z0-9+]+/)) {
      if (token.length >= 3 && !["the", "and", "for", "team", "department", "group", "org", "engineering"].includes(token)) {
        teamKeywords.add(token);
      }
    }
  }
  for (const kw of [...TEAM_KEYWORD_CANDIDATES, "futureforce"]) {
    if (new RegExp(`\\b${kw.replace(/\s+/g, "\\s+")}\\b`, "i").test(haystack)) {
      teamKeywords.add(kw);
    }
  }

  const locationTokens = location
    ? [...new Set(
        location
          .split(/[,/|-]/)
          .map(s => s.trim().toLowerCase())
          .filter(s => s.length >= 2 && !/^(united states|united states of america|usa|remote|hybrid)$/.test(s)),
      )]
    : [];

  const directContacts = Array.isArray(job.directContacts) ? (job.directContacts as DirectPageContact[]) : [];
  const observedEmails = Array.isArray(job.observedEmails)
    ? job.observedEmails.filter((e): e is string => typeof e === "string")
    : [];

  return {
    title,
    company,
    companyDomain: rawDomain || null,
    department,
    location,
    seniority,
    functionArea,
    targetRecruiterTitles: specialty.titles,
    teamKeywords: [...teamKeywords].slice(0, 6),
    locationTokens: locationTokens.slice(0, 4),
    sourceUrl,
    directContacts,
    observedEmails,
  };
}

function normalizeAsciiToken(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function detectEmailPattern(emails: string[], domain: string, hint?: string | null): EmailPattern {
  const target = domain.toLowerCase();
  const counts: Record<EmailPattern, number> = {
    "first.last": 0,
    "flast": 0,
    "first_last": 0,
    "firstlast": 0,
    "first": 0,
  };
  const generic = /^(careers|jobs|recruiting|talent|hr|people|hello|info|contact|team|hiring|apply|support|press|legal|privacy|admin|noreply)$/i;

  for (const raw of emails) {
    const email = raw.trim().toLowerCase();
    const [local, host] = email.split("@");
    if (!local || host !== target || generic.test(local)) continue;
    if (/^[a-z]{2,}\.[a-z]{2,}$/.test(local)) counts["first.last"] += 2;
    else if (/^[a-z]{2,}_[a-z]{2,}$/.test(local)) counts["first_last"] += 2;
    else if (/^[a-z][a-z]{3,}$/.test(local)) counts["flast"] += 1;
  }

  const best = (Object.entries(counts) as Array<[EmailPattern, number]>).sort((a, b) => b[1] - a[1])[0];
  if (best && best[1] > 0) return best[0];

  if (hint) {
    const h = hint.toLowerCase().replace(/\s+/g, "");
    if (h.includes("first.last") || h.includes("firstname.lastname")) return "first.last";
    if (h.includes("first_last") || h.includes("firstname_lastname")) return "first_last";
    if (h.includes("flast") || h.includes("f.last") || h.includes("firstinitial")) return "flast";
    if (h.includes("firstlast")) return "firstlast";
    if (h === "first" || h === "firstname@domain") return "first";
  }

  return "first.last";
}

export function formatCorporateEmail(name: string, domain: string, pattern: EmailPattern): string | null {
  const parts = name
    .trim()
    .replace(/\([^)]*\)/g, " ")
    .replace(/,.*$/, "")
    .split(/\s+/)
    .map(normalizeAsciiToken)
    .filter(Boolean);
  if (parts.length < 2) return null;
  const first = parts[0]!;
  const last = parts[parts.length - 1]!;
  if (first.length < 2 || last.length < 2) return null;

  let local: string;
  switch (pattern) {
    case "flast":
      local = `${first[0]}${last}`;
      break;
    case "first_last":
      local = `${first}_${last}`;
      break;
    case "firstlast":
      local = `${first}${last}`;
      break;
    case "first":
      local = first;
      break;
    case "first.last":
    default:
      local = `${first}.${last}`;
      break;
  }

  const candidate = `${local}@${domain.toLowerCase()}`;
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(candidate) ? candidate : null;
}

export async function verifyDomainMx(domain: string): Promise<boolean> {
  const host = domain.toLowerCase();
  if (mxCache.has(host)) return mxCache.get(host)!;
  try {
    const records = await Promise.race([
      resolveMx(host),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000)),
    ]);
    const ok = Array.isArray(records) && records.length > 0;
    mxCache.set(host, ok);
    return ok;
  } catch {
    mxCache.set(host, false);
    return false;
  }
}

export function scoreCandidate(candidate: RawCandidate, profile: JobProfile): { relevanceScore: number; matchReason: string } {
  let score = 0;
  const reasons: string[] = [];
  const text = `${candidate.position} ${candidate.evidence} ${candidate.location ?? ""}`.toLowerCase();
  const specialty = SPECIALTY_MAP[profile.functionArea] ?? SPECIALTY_MAP.general!;

  switch (candidate.signalType) {
    case "job_posting_direct":
      score += 48;
      reasons.push("Listed directly on the job posting");
      break;
    case "linkedin_hiring_post":
      score += 34;
      reasons.push("Publicly posted about hiring for this role/team");
      break;
    case "linkedin_announcement_tag":
      score += 32;
      reasons.push("Tagged/thanked in a LinkedIn new-hire post for this company");
      break;
    case "hiring_manager":
      score += 24;
      reasons.push("Likely hiring manager or team lead");
      break;
    case "role_matched_recruiter":
      score += 18;
      break;
    case "company_recruiting":
      score += 8;
      reasons.push("Company recruiting inbox");
      break;
  }

  const isHiringMgr = /\b(hiring manager|engineering manager|director of|head of|vp of|team lead|staff engineer)\b/i.test(candidate.position);
  const isSpecialist = specialty.regex.test(candidate.position) && /\b(recruit\w*|talent|staffing|sourc\w*)\b/i.test(candidate.position);
  const isGeneralRecruiter = /\b(recruit\w*|talent acquisition|talent partner|sourc\w*|staffing)\b/i.test(candidate.position);
  const isGenericHr = /\b(human resources|people ops|people operations|\bhr\b)\b/i.test(candidate.position);

  if (isSpecialist) {
    score += 28;
    reasons.push(`Matches ${profile.functionArea.replace(/_/g, " ")} recruiting specialty`);
  } else if (isHiringMgr && candidate.signalType !== "company_recruiting") {
    score += 22;
    if (!reasons.some(r => r.includes("hiring manager"))) reasons.push("Hiring lead for this function");
  } else if (isGeneralRecruiter) {
    score += 14;
    reasons.push("Recruiting / talent acquisition role");
  } else if (isGenericHr) {
    score += 4;
    reasons.push("General HR / People Ops");
  }

  const matchedKeywords = profile.teamKeywords.filter(kw => new RegExp(`\\b${kw.replace(/\s+/g, "\\s+")}\\b`, "i").test(text));
  if (matchedKeywords.length > 0) {
    score += Math.min(16, 10 + (matchedKeywords.length - 1) * 3);
    reasons.push(`Team match (${matchedKeywords.slice(0, 2).join(", ")})`);
  }

  const matchedLocation = profile.locationTokens.find(loc => loc.length >= 3 && text.includes(loc));
  if (matchedLocation) {
    score += 10;
    reasons.push(`Location match (${matchedLocation.replace(/(^|\s)\w/g, m => m.toUpperCase())})`);
  }

  if (candidate.emailSource === "published_on_job_page") {
    score += 8;
  } else if (candidate.emailSource === "public_web") {
    score += 5;
  } else if (candidate.emailSource === "inferred_company_pattern") {
    score += 2;
  }

  if (candidate.evidence && reasons.length < 2) {
    reasons.push(candidate.evidence.slice(0, 110));
  }

  const relevanceScore = Math.max(10, Math.min(candidate.signalType === "job_posting_direct" && candidate.emailSource === "published_on_job_page" ? 100 : 98, score));
  return {
    relevanceScore,
    matchReason: reasons.join(" · ") || "Matched company recruiting search",
  };
}

function isValidRealName(name: string): boolean {
  const clean = name.trim();
  if (clean.length < 4 || clean.length > 80) return false;
  if (PLACEHOLDER_NAMES.test(clean)) return false;
  const parts = clean.split(/\s+/);
  return parts.length >= 2 && parts.length <= 4 && /^[A-Za-zÀ-ÖØ-öø-ÿ'-]+$/.test(parts[0]!) && /^[A-Za-zÀ-ÖØ-öø-ÿ'-]{2,}$/.test(parts[parts.length - 1]!);
}

function sanitizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

export function extractJsonFromText(text: string): Record<string, unknown> | null {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

// ── Free Web Search Providers (Tavily Keyless / Keyed + Optional Serper) ──

type SearchBatchResult = {
  hits: WebSearchHit[];
  rateLimited: boolean;
  errorStatus: number | null;
};

const SEARCH_CACHE_TTL_MS = 30 * 60 * 1000;
const webSearchCache = new Map<string, { hits: WebSearchHit[]; expiresAt: number }>();

export function clearRecruiterSearchCache(): void {
  webSearchCache.clear();
}

async function searchTavily(query: string, queryKind: "profile" | "post"): Promise<SearchBatchResult> {
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : { "X-Tavily-Access-Mode": "keyless" }),
  };
  try {
    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers,
      body: JSON.stringify({
        query,
        search_depth: "basic",
        max_results: 6,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      logger.warn({ status: response.status, queryKind, keyless: !apiKey }, "Tavily search returned non-OK status");
      return {
        hits: [],
        rateLimited: response.status === 429 || response.status === 432,
        errorStatus: response.status,
      };
    }
    const payload = await response.json() as { results?: Array<{ url?: string; title?: string; content?: string }> };
    const hits = (payload.results ?? [])
      .filter(r => typeof r.url === "string" && typeof r.content === "string")
      .map(r => ({
        url: r.url!,
        title: String(r.title ?? ""),
        content: String(r.content ?? "").slice(0, 1500),
        queryKind,
      }));
    return { hits, rateLimited: false, errorStatus: null };
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : "unknown", queryKind }, "Tavily search request failed");
    return { hits: [], rateLimited: false, errorStatus: null };
  }
}

async function searchSerper(query: string, queryKind: "profile" | "post"): Promise<SearchBatchResult> {
  const apiKey = process.env.SERPER_API_KEY?.trim();
  if (!apiKey) return { hits: [], rateLimited: false, errorStatus: null };
  try {
    const response = await fetch("https://google.serper.dev/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-KEY": apiKey,
      },
      body: JSON.stringify({ q: query, num: 6 }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      return { hits: [], rateLimited: response.status === 429, errorStatus: response.status };
    }
    const payload = await response.json() as { organic?: Array<{ link?: string; title?: string; snippet?: string }> };
    const hits = (payload.organic ?? [])
      .filter(r => typeof r.link === "string")
      .map(r => ({
        url: r.link!,
        title: String(r.title ?? ""),
        content: String(r.snippet ?? "").slice(0, 1000),
        queryKind,
      }));
    return { hits, rateLimited: false, errorStatus: null };
  } catch {
    return { hits: [], rateLimited: false, errorStatus: null };
  }
}

async function runLiveWebSearches(profile: JobProfile): Promise<SearchBatchResult> {
  const specialties = profile.targetRecruiterTitles.slice(0, 2);
  if (profile.teamKeywords.includes("futureforce")) specialties.push("Futureforce");
  const specialtyClause = specialties.length > 1
    ? `(${specialties.map(t => `"${t}"`).join(" OR ")})`
    : `"${specialties[0] ?? "Technical Recruiter"}"`;

  const locationOrTeam = profile.locationTokens[0] ?? profile.teamKeywords.find(k => k !== "futureforce") ?? "";
  const rawShortRole = profile.title.split(/[-,|—–(]/)[0]?.trim() || profile.functionArea.replace(/_/g, " ");
  const cleanRole = rawShortRole
    .replace(/\b(spring|summer|fall|autumn|winter|co-?op|20\d{2})\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim() || (profile.functionArea === "campus_early_career" ? "Intern" : profile.functionArea.replace(/_/g, " "));

  const cacheKey = [profile.company.toLowerCase(), profile.functionArea, locationOrTeam.toLowerCase(), cleanRole.toLowerCase()].join("|");
  const cached = webSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { hits: cached.hits, rateLimited: false, errorStatus: null };
  }

  const roleClause = profile.teamKeywords.includes("futureforce")
    ? `("Futureforce" OR "${cleanRole}")`
    : `"${cleanRole}"`;

  const profileQuery = `site:linkedin.com/in "${profile.company}" ${specialtyClause} ${locationOrTeam ? `"${locationOrTeam}"` : ""}`.trim();
  const postQuery = `site:linkedin.com/posts "${profile.company}" ("recruiter" OR "thank you" OR "hiring") ${roleClause}`.trim();

  const tasks: Promise<SearchBatchResult>[] = [
    searchTavily(profileQuery, "profile"),
    searchTavily(postQuery, "post"),
  ];
  if (process.env.SERPER_API_KEY?.trim()) {
    tasks.push(searchSerper(profileQuery, "profile"), searchSerper(postQuery, "post"));
  }

  const settled = await Promise.all(tasks);
  const seenUrls = new Set<string>();
  const hits: WebSearchHit[] = [];
  let rateLimited = false;
  let errorStatus: number | null = null;
  const absorb = (batch: SearchBatchResult) => {
    if (batch.rateLimited) rateLimited = true;
    if (batch.errorStatus) errorStatus = batch.errorStatus;
    for (const hit of batch.hits) {
      const key = hit.url.toLowerCase();
      if (seenUrls.has(key)) continue;
      seenUrls.add(key);
      hits.push(hit);
    }
  };
  for (const batch of settled) absorb(batch);

  // If the city/team-scoped profile query returned no LinkedIn profiles (and we're not rate-limited), broaden to company + specialty
  if (locationOrTeam && !rateLimited && !hits.some(h => /linkedin\.com\/in\//i.test(h.url))) {
    const broadProfileQuery = `site:linkedin.com/in "${profile.company}" ${specialtyClause}`;
    absorb(await searchTavily(broadProfileQuery, "profile"));
  }

  if (hits.length > 0) {
    if (webSearchCache.size >= 100) webSearchCache.clear();
    webSearchCache.set(cacheKey, { hits, expiresAt: Date.now() + SEARCH_CACHE_TTL_MS });
  }

  return { hits, rateLimited, errorStatus };
}

// ── Deterministic Parser for Tavily / Serper LinkedIn Results ──

const NON_NAME_WORDS = /^(and|the|for|with|from|team|who|that|this|was|were|are|our|their|my|your|at|in|on|of|to|as|by|is|be|has|have|had|will|would|could|should|really|very|super|huge|big|special|entire|global|university|campus|recruiting|talent|hiring|salesforce|futureforce)$/i;

export function parseWebSearchHits(hits: WebSearchHit[], profile: JobProfile): RawCandidate[] {
  const companyLower = profile.company.toLowerCase();
  const candidates: RawCandidate[] = [];

  for (const hit of hits) {
    const url = sanitizeHttpUrl(hit.url);
    if (!url) continue;

    if (/linkedin\.com\/in\//i.test(url)) {
      // Tavily returns structured markdown: "# Name\nHeadline: ...\nLocation: ...\n## Experience\n- ..."
      const nameMatch = hit.content.match(/^#\s+([^\n]+)/m) ?? hit.title.match(/^([^-–—|]+)/);
      const name = (nameMatch?.[1] ?? "").replace(/\([^)]*\)/g, " ").replace(/,.*$/, "").replace(/\s+/g, " ").trim();
      if (!isValidRealName(name)) continue;

      const headlineMatch = hit.content.match(/^Headline:\s*([^\n]+)/im);
      const currentRoleMatch = hit.content.match(/^Current role:\s*([^\n]+)/im);
      const locationMatch = hit.content.match(/^Location:\s*([^\n]+)/im);
      const experiencePresent = hit.content.match(/^-\s+([^\n]*(?:to\s+present|[-–—]\s*present)[^\n]*)/im);

      const titleRole = hit.title.replace(/\s*\|\s*LinkedIn.*$/i, "").split(/\s+[-–—]\s+/).slice(1).join(" · ").trim();
      const headline = headlineMatch?.[1]?.trim() || (/^https?:\/\//i.test(hit.title) ? "" : titleRole);
      const currentContext = `${headline} ${currentRoleMatch?.[1] ?? ""} ${experiencePresent?.[1] ?? ""}`.toLowerCase();

      // Exclude former employees whose current headline/role is at a different company!
      if (headline && !currentContext.includes(companyLower)) continue;
      if (!headline && !hit.content.toLowerCase().includes(companyLower)) continue;
      if (!/recruit|talent|staffing|hiring|sourc|people|engineering manager|director/i.test(`${headline} ${currentContext} ${hit.content.slice(0, 400)}`)) continue;

      const isActivelyHiring = /\b(#hiring|we're hiring|i'm hiring|hiring for|hiring software|hiring engineers|open roles)\b/i.test(hit.content);
      const isHiringMgr = /\b(engineering manager|hiring manager|director of|head of)\b/i.test(headline);
      const cleanLocation = locationMatch?.[1]?.trim().slice(0, 80) ?? null;
      const cleanPosition = (headline || currentRoleMatch?.[1] || `${profile.targetRecruiterTitles[0] ?? "Recruiter"} at ${profile.company}`).slice(0, 140);
      const cleanEvidence = [cleanPosition, cleanLocation].filter(Boolean).join(" · ").slice(0, 220);

      candidates.push({
        name,
        position: cleanPosition,
        email: null,
        emailSource: null,
        organization: profile.company,
        domain: profile.companyDomain,
        signalType: isActivelyHiring ? "linkedin_hiring_post" : isHiringMgr ? "hiring_manager" : "role_matched_recruiter",
        evidence: cleanEvidence,
        sourceUrl: url,
        linkedinUrl: url,
        location: cleanLocation,
        provider: "Tavily Web Search",
      });
    } else if (/linkedin\.com\/posts\//i.test(url)) {
      const combined = `${hit.title} ${hit.content}`;
      if (!combined.toLowerCase().includes(companyLower)) continue;

      // Check for new-hire announcement posts thanking a named recruiter or manager
      const thankMatches = [...hit.content.matchAll(/\b(?:my\s+)?(recruiter|hiring manager|manager)[:,]?\s+([A-Z][a-zA-Z'-]+\s+[A-Z][a-zA-Z'-]{2,})\b/g)];
      if (thankMatches.length > 0) {
        for (const m of thankMatches) {
          const role = m[1]!.toLowerCase().includes("manager") ? `Hiring Manager (${profile.company})` : `Recruiter (${profile.company})`;
          const name = m[2]!.trim();
          const nameParts = name.split(/\s+/);
          if (!isValidRealName(name) || nameParts.some(p => NON_NAME_WORDS.test(p))) continue;
          candidates.push({
            name,
            position: role,
            email: null,
            emailSource: null,
            organization: profile.company,
            domain: profile.companyDomain,
            signalType: "linkedin_announcement_tag",
            evidence: hit.content.replace(/\s+/g, " ").slice(0, 220),
            sourceUrl: url,
            linkedinUrl: null,
            location: null,
            provider: "LinkedIn Announcement Signal",
          });
        }
        continue;
      }

      // Check for hiring post author
      const authorMatch = hit.content.match(/^#\s+([A-Z][a-zA-Z'-]+\s+[A-Z][a-zA-Z'-]{2,})[’']s Post/m)
        ?? hit.title.match(/\|\s*([A-Z][a-zA-Z'-]+\s+[A-Z][a-zA-Z'-]{2,})\s*(?:\||$)/);
      const author = authorMatch?.[1]?.trim() ?? "";
      const isHiringPost = /\b(we're hiring|we are hiring|i'm hiring|is hiring|hiring for|open role|referral)\b/i.test(combined);
      if (author && isValidRealName(author) && isHiringPost) {
        candidates.push({
          name: author,
          position: `Hiring / Referral Contact — ${profile.title || profile.company}`,
          email: null,
          emailSource: null,
          organization: profile.company,
          domain: profile.companyDomain,
          signalType: "linkedin_hiring_post",
          evidence: hit.content.replace(/\s+/g, " ").slice(0, 220),
          sourceUrl: url,
          linkedinUrl: null,
          location: null,
          provider: "LinkedIn Hiring Post",
        });
      }
    }
  }

  return candidates;
}

// ── AI-Assisted Extraction from Real Search Hits (Plain Ungrounded Free Gemini) ──

async function refineCandidatesWithGemini(
  hits: WebSearchHit[],
  profile: JobProfile,
  apiKey: string,
): Promise<{ candidates: RawCandidate[]; emailPatternHint: string | null; detectedDomain: string | null }> {
  if (!hits.length || !apiKey.trim()) return { candidates: [], emailPatternHint: null, detectedDomain: null };

  const validUrls = new Set(hits.map(h => h.url));
  const systemPrompt = [
    "You extract ONLY real, currently employed recruiters or hiring managers from the provided web search results who are most likely in charge of hiring for the target job.",
    "STRICT RULES:",
    "1. NEVER invent a person, name, email, or URL not explicitly present in the search results.",
    "2. EXCLUDE former employees (anyone whose current headline/role is at a different company, or whose tenure at the target company already ended).",
    "3. INCLUDE recruiters or hiring managers explicitly thanked/named in LinkedIn new-hire announcement posts for the target company (only if their full first and last name with 2+ chars is given).",
    "4. Note seniority/team fit in evidence (e.g., if a recruiter explicitly states they hire for Senior+ or Intern/University roles or a matching city/team).",
    "5. Set email to null unless an email address literally appears in the search snippet.",
    "Return ONLY valid JSON: { \"companyDomain\": string|null, \"emailPatternHint\": \"first.last\"|\"flast\"|\"first_last\"|\"firstlast\"|\"first\"|null, \"candidates\": [{ \"name\": string, \"position\": string, \"email\": string|null, \"signalType\": \"linkedin_hiring_post\"|\"linkedin_announcement_tag\"|\"role_matched_recruiter\"|\"hiring_manager\", \"evidence\": string, \"sourceUrl\": string, \"linkedinUrl\": string|null, \"location\": string|null }] }",
  ].join("\n");

  const userContent = JSON.stringify({
    targetJob: {
      company: profile.company,
      companyDomain: profile.companyDomain,
      title: profile.title,
      department: profile.department,
      location: profile.location,
      seniority: profile.seniority,
      functionArea: profile.functionArea,
      teamKeywords: profile.teamKeywords,
    },
    searchResults: hits.slice(0, 10),
  });

  const rawText = await geminiJsonCompletion(systemPrompt, userContent, apiKey);
  if (!rawText) return { candidates: [], emailPatternHint: null, detectedDomain: null };

  const parsed = extractJsonFromText(rawText);
  if (!parsed) return { candidates: [], emailPatternHint: null, detectedDomain: null };

  let detectedDomain: string | null = null;
  if (typeof parsed.companyDomain === "string" && parsed.companyDomain.trim()) {
    try {
      detectedDomain = normalizeCompanyHints({ companyDomain: parsed.companyDomain }).companyDomain ?? null;
    } catch { /* Ignore invalid domain */ }
  }
  const emailPatternHint = typeof parsed.emailPatternHint === "string" ? parsed.emailPatternHint.trim() : null;

  const validSignals = new Set<SignalType>(["linkedin_hiring_post", "linkedin_announcement_tag", "role_matched_recruiter", "hiring_manager"]);
  const candidates: RawCandidate[] = [];

  for (const item of Array.isArray(parsed.candidates) ? parsed.candidates : []) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    const position = typeof rec.position === "string" ? rec.position.trim() : "";
    if (!isValidRealName(name) || !position) continue;

    // Ground every candidate strictly to an actual search result URL
    const sourceUrl = sanitizeHttpUrl(rec.sourceUrl);
    if (!sourceUrl || !validUrls.has(sourceUrl)) continue;

    const rawLinkedin = sanitizeHttpUrl(rec.linkedinUrl);
    const linkedinUrl = rawLinkedin && /linkedin\.com\/in\//i.test(rawLinkedin) && validUrls.has(rawLinkedin)
      ? rawLinkedin
      : /linkedin\.com\/in\//i.test(sourceUrl)
        ? sourceUrl
        : null;

    const rawEmail = typeof rec.email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rec.email.trim())
      ? rec.email.trim().toLowerCase()
      : null;

    const signalType: SignalType = typeof rec.signalType === "string" && validSignals.has(rec.signalType as SignalType)
      ? (rec.signalType as SignalType)
      : "role_matched_recruiter";

    candidates.push({
      name,
      position: position.slice(0, 140),
      email: rawEmail,
      emailSource: rawEmail ? "public_web" : null,
      organization: profile.company,
      domain: profile.companyDomain ?? detectedDomain,
      signalType,
      evidence: typeof rec.evidence === "string" ? rec.evidence.trim().slice(0, 220) : `Matched ${profile.company} ${profile.functionArea} search`,
      sourceUrl,
      linkedinUrl,
      location: typeof rec.location === "string" ? rec.location.trim().slice(0, 80) : null,
      provider: "Tavily + Gemini Analysis",
    });
  }

  return { candidates, emailPatternHint, detectedDomain };
}

// Legacy helper kept exported for HTML parsing tests
export function parseLinkedInSearchHtml(html: string, profile: JobProfile, queryKind: "profile" | "post"): RawCandidate[] {
  const $ = load(html);
  const hits: WebSearchHit[] = [];
  $("a.result-link, a.result__a").each((_, el) => {
    const title = $(el).text().trim();
    const rawHref = $(el).attr("href") ?? "";
    let href = rawHref;
    try {
      const parsed = new URL(rawHref, "https://lite.duckduckgo.com");
      const uddg = parsed.searchParams.get("uddg");
      if (uddg) href = uddg;
    } catch { /* keep rawHref */ }
    const url = sanitizeHttpUrl(href);
    if (!url || !/linkedin\.com\/(in|posts)\//i.test(url)) return;
    const snippet = $(el).closest("tr, .result").next().text().trim() || $(el).closest(".result").find(".result__snippet").text().trim();
    const authorFromTitle = title.match(/^([A-Z][a-zA-Z'-]+\s+[A-Z][a-zA-Z'-]{2,})\s+(?:on LinkedIn|posted)/i)?.[1];
    const content = queryKind === "post" && authorFromTitle ? `# ${authorFromTitle}'s Post\n${title}\n${snippet}` : `${title}\n${snippet}`;
    hits.push({ url, title, content, queryKind });
  });
  return parseWebSearchHits(hits, profile);
}

export type FindRecruitersOptions = {
  geminiApiKey?: string;
  skipPublicFallback?: boolean;
};

export async function findRecruiters(job: Record<string, unknown>, options: FindRecruitersOptions = {}): Promise<RecruiterContact[]> {
  const profile = analyzeJobProfile(job);
  if (!profile.company && !profile.companyDomain) {
    throw new PipelineError("COMPANY_UNKNOWN", "Could not identify the hiring company from this job page. Enter its name or website in Company details below and retry.");
  }

  const rawCandidates: RawCandidate[] = [];
  const allObservedEmails = [...profile.observedEmails];

  // 1. Direct job-page contacts (highest signal, always free)
  for (const dc of profile.directContacts) {
    if (!dc.name && !dc.email) continue;
    rawCandidates.push({
      name: dc.name || (dc.email ? dc.email.split("@")[0]! : "Job Posting Contact"),
      position: dc.role || "Listed on Job Posting",
      email: dc.email,
      emailSource: dc.email ? "published_on_job_page" : null,
      organization: profile.company || null,
      domain: profile.companyDomain ?? (dc.email?.split("@")[1] ?? null),
      signalType: dc.name ? "job_posting_direct" : "company_recruiting",
      evidence: "Found directly on the job posting page",
      sourceUrl: dc.linkedinUrl ?? profile.sourceUrl,
      linkedinUrl: dc.linkedinUrl,
      location: profile.location,
      provider: "Job Posting Page",
    });
  }

  // 2. Live Free Web Search (Tavily keyless or TAVILY_API_KEY + optional SERPER_API_KEY)
  let detectedDomain = profile.companyDomain;
  let emailPatternHint: string | null = null;
  let searchRateLimited = false;
  let searchErrorStatus: number | null = null;
  if (!options.skipPublicFallback) {
    const searchResult = await runLiveWebSearches(profile);
    const hits = searchResult.hits;
    searchRateLimited = searchResult.rateLimited;
    searchErrorStatus = searchResult.errorStatus;
    const geminiKey = (options.geminiApiKey ?? "").trim();

    if (hits.length > 0) {
      if (geminiKey) {
        const refined = await refineCandidatesWithGemini(hits, profile, geminiKey);
        if (!detectedDomain && refined.detectedDomain) detectedDomain = refined.detectedDomain;
        emailPatternHint = refined.emailPatternHint;
        for (const c of refined.candidates) {
          if (c.email) allObservedEmails.push(c.email);
          rawCandidates.push(c);
        }
      }
      // Deterministic parser acts as zero-LLM fallback or supplements Gemini if few results
      if (rawCandidates.filter(c => c.signalType !== "company_recruiting").length < 2) {
        rawCandidates.push(...parseWebSearchHits(hits, { ...profile, companyDomain: detectedDomain }));
      }
    }
  }

  // 3. Resolve corporate emails (published first; otherwise MX-checked corporate email pattern)
  let effectiveDomain = detectedDomain;
  let mxOk = effectiveDomain ? await verifyDomainMx(effectiveDomain) : false;

  // For ATS job boards (e.g. Workday, Greenhouse, Lever) that omit companyDomain, try MX-verified <brand>.com
  if (!effectiveDomain && rawCandidates.length > 0 && profile.company) {
    const slug = normalizeAsciiToken(profile.company);
    if (slug.length >= 3 && slug.length <= 24 && !/\s/.test(profile.company.trim())) {
      const candidateDomain = `${slug}.com`;
      if (await verifyDomainMx(candidateDomain)) {
        effectiveDomain = candidateDomain;
        mxOk = true;
      }
    }
  }

  const pattern = effectiveDomain ? detectEmailPattern(allObservedEmails, effectiveDomain, emailPatternHint) : "first.last";

  const enrichedProfile: JobProfile = { ...profile, companyDomain: effectiveDomain };
  const merged = new Map<string, { candidate: RawCandidate; score: number; reason: string }>();

  for (const c of rawCandidates) {
    let email = c.email;
    let emailSource = c.emailSource;
    const domain = c.domain ?? effectiveDomain;

    if (!email && domain && isValidRealName(c.name)) {
      email = formatCorporateEmail(c.name, domain, pattern);
      if (email) emailSource = "inferred_company_pattern";
    }

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;

    const normalized: RawCandidate = { ...c, email: email.toLowerCase(), emailSource, domain };
    const { relevanceScore, matchReason } = scoreCandidate(normalized, enrichedProfile);
    const dedupeKey = isValidRealName(normalized.name)
      ? `name:${normalizeAsciiToken(normalized.name)}`
      : `email:${normalized.email}`;

    const existing = merged.get(dedupeKey);
    if (!existing || relevanceScore > existing.score) {
      merged.set(dedupeKey, {
        candidate: {
          ...normalized,
          linkedinUrl: normalized.linkedinUrl ?? existing?.candidate.linkedinUrl ?? null,
          sourceUrl: normalized.sourceUrl ?? existing?.candidate.sourceUrl ?? null,
          email: normalized.emailSource === "published_on_job_page" || existing?.candidate.emailSource !== "published_on_job_page"
            ? normalized.email
            : existing.candidate.email,
          emailSource: normalized.emailSource === "published_on_job_page" || existing?.candidate.emailSource !== "published_on_job_page"
            ? normalized.emailSource
            : existing.candidate.emailSource,
        },
        score: relevanceScore,
        reason: matchReason,
      });
    }
  }

  const ranked = [...merged.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  if (!ranked.length) {
    if (searchRateLimited) {
      const keyless = !process.env.TAVILY_API_KEY?.trim();
      throw new PipelineError(
        "SEARCH_RATE_LIMIT",
        keyless
          ? "Free keyless web search hit its temporary per-IP limit (HTTP 429). Get a free TAVILY_API_KEY (1,000 free searches/month, no credit card) at app.tavily.com, add TAVILY_API_KEY=... to .env, restart pnpm dev, and retry."
          : "Web search API rate limit reached (HTTP 429). Wait a moment and retry, or add a free backup SERPER_API_KEY in .env.",
      );
    }
    if (searchErrorStatus) {
      throw new PipelineError(
        "SEARCH_UNAVAILABLE",
        `Recruiter web search failed with HTTP ${searchErrorStatus}. Check TAVILY_API_KEY / SERPER_API_KEY in .env (or wait a moment if keyless) and retry.`,
      );
    }
    throw new PipelineError(
      "NO_RECRUITER",
      effectiveDomain
        ? `No role-specific recruiter contacts were found for ${profile.company} (${effectiveDomain}).`
        : `Could not find a verified company domain or role-specific recruiter for ${profile.company}. Add the hiring company's website (e.g. company.com) in Company details and retry.`,
    );
  }

  return ranked.map(({ candidate, score, reason }) => {
    const verificationStatus =
      candidate.emailSource === "published_on_job_page"
        ? "verified_on_posting"
        : candidate.emailSource === "public_web"
          ? "public_web"
          : mxOk
            ? "pattern_inferred_mx_ok"
            : "pattern_inferred";

    return {
      id: randomUUID(),
      name: candidate.name,
      email: candidate.email!,
      position: candidate.position,
      confidence: score,
      verificationStatus,
      domain: candidate.domain,
      organization: candidate.organization ?? profile.company ?? null,
      provider: candidate.provider,
      simulated: false,
      relevanceScore: score,
      matchReason: reason,
      signalType: candidate.signalType,
      sourceUrl: candidate.sourceUrl,
      linkedinUrl: candidate.linkedinUrl,
      emailSource: candidate.emailSource,
    };
  });
}
