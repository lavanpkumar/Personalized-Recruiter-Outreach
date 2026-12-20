import { randomUUID } from "node:crypto";
import { resolveMx } from "node:dns/promises";
import { load } from "cheerio";
import type { RecruiterContact } from "@workspace/api-zod";
import { geminiGroundedSearch } from "./gemini";
import { classifyFunctionArea, classifySeniority, normalizeCompanyHints, type DirectPageContact } from "./public-page";
import { PipelineError } from "./pipeline-error";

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

const mxCache = new Map<string, boolean>();

const PLACEHOLDER_NAMES = /^(jane doe|john doe|john smith|jane smith|test user|recruiter name|hiring manager|unknown|n\/a|name not provided|recruiter|talent acquisition)$/i;

const SPECIALTY_MAP: Record<string, { titles: string[]; regex: RegExp }> = {
  campus_early_career: {
    titles: ["University Recruiter", "Campus Recruiter", "Early Career Recruiter", "Emerging Talent Recruiter"],
    regex: /\b(university|campus|early career|emerging talent|student|intern|new grad|graduate)\b/i,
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
    regex: /\b(recruit|talent|staffing|sourc)\b/i,
  },
};

const TEAM_KEYWORD_CANDIDATES = [
  "payments", "infrastructure", "platform", "security", "cloud", "search", "ads", "growth",
  "ios", "android", "mobile", "frontend", "backend", "fullstack", "devops", "sre", "core",
  "ai", "ml", "llm", "data", "analytics", "enterprise", "fintech", "billing", "checkout",
  "identity", "trust", "safety", "marketplace", "supply chain", "logistics", "robotics",
  "embedded", "firmware", "hardware", "compiler", "database", "storage", "networking",
  "developer", "api", "sdk", "commerce", "consumer", "healthcare", "climate", "gaming",
];

export function analyzeJobProfile(job: Record<string, unknown>): JobProfile {
  const title = typeof job.title === "string" ? job.title.trim() : "";
  const description = typeof job.description === "string" ? job.description : "";
  const rawCompany = typeof job.company === "string" ? job.company.trim() : "";
  const rawDomain = typeof job.companyDomain === "string" ? job.companyDomain.trim().toLowerCase() : null;
  const company = rawCompany || (rawDomain ? rawDomain.split(".")[0]!.replace(/(^|\s)\w/g, m => m.toUpperCase()) : "");
  const department = typeof job.department === "string" && job.department.trim() ? job.department.trim() : null;
  const location = typeof job.location === "string" && job.location.trim() ? job.location.trim() : null;
  const seniority = typeof job.seniority === "string" && job.seniority.trim()
    ? job.seniority.trim()
    : classifySeniority(title, description);
  const functionArea = typeof job.functionArea === "string" && job.functionArea.trim()
    ? job.functionArea.trim()
    : classifyFunctionArea(title, department, seniority);

  const specialty = SPECIALTY_MAP[functionArea] ?? SPECIALTY_MAP.general!;
  const haystack = `${title} ${department ?? ""} ${description.slice(0, 1500)}`.toLowerCase();
  const teamKeywords = new Set<string>();
  if (department) {
    for (const token of department.toLowerCase().split(/[^a-z0-9+]+/)) {
      if (token.length >= 3 && !["the", "and", "for", "team", "department", "group", "org", "engineering"].includes(token)) {
        teamKeywords.add(token);
      }
    }
  }
  for (const kw of TEAM_KEYWORD_CANDIDATES) {
    if (new RegExp(`\\b${kw.replace(/\s+/g, "\\s+")}\\b`, "i").test(haystack)) {
      teamKeywords.add(kw);
    }
  }

  const locationTokens = location
    ? location
        .split(/[,/|-]/)
        .map(s => s.trim().toLowerCase())
        .filter(s => s.length >= 2 && s !== "united states" && s !== "usa")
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
    sourceUrl: typeof job.sourceUrl === "string" ? job.sourceUrl : null,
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

  // 1. Signal strength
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

  // 2. Role / function specialty alignment
  const isHiringMgr = /\b(hiring manager|engineering manager|director of|head of|vp of|team lead|staff engineer)\b/i.test(candidate.position);
  const isSpecialist = specialty.regex.test(candidate.position) && /\b(recruit|talent|staffing|sourc)\b/i.test(candidate.position);
  const isGeneralRecruiter = /\b(recruit|talent acquisition|talent partner|sourcer|staffing)\b/i.test(candidate.position);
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

  // 3. Team / domain keyword overlap
  const matchedKeywords = profile.teamKeywords.filter(kw => new RegExp(`\\b${kw.replace(/\s+/g, "\\s+")}\\b`, "i").test(text));
  if (matchedKeywords.length > 0) {
    score += Math.min(16, 10 + (matchedKeywords.length - 1) * 3);
    reasons.push(`Team match (${matchedKeywords.slice(0, 2).join(", ")})`);
  }

  // 4. Location match
  const matchedLocation = profile.locationTokens.find(loc => loc.length >= 3 && text.includes(loc));
  if (matchedLocation) {
    score += 10;
    reasons.push(`Location match (${matchedLocation.replace(/(^|\s)\w/g, m => m.toUpperCase())})`);
  }

  // 5. Email certainty bonus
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
  return parts.length >= 2 && parts.length <= 4 && /^[A-Za-zÀ-ÖØ-öø-ÿ'-]+$/.test(parts[0]!);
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

async function searchWithGeminiGrounding(
  profile: JobProfile,
  apiKey: string,
): Promise<{ candidates: RawCandidate[]; detectedDomain: string | null; emailPatternHint: string | null }> {
  const targetTitles = profile.targetRecruiterTitles.join(", ");
  const prompt = [
    `Find the specific recruiters or hiring managers MOST LIKELY IN CHARGE of hiring for this exact job opening:`,
    `- Company: ${profile.company}${profile.companyDomain ? ` (${profile.companyDomain})` : ""}`,
    `- Job Title: ${profile.title || "Open Role"}`,
    `- Function / Specialty: ${profile.functionArea} (Seniority: ${profile.seniority})`,
    profile.department ? `- Department / Team: ${profile.department}` : null,
    profile.location ? `- Location: ${profile.location}` : null,
    profile.teamKeywords.length ? `- Key Team Topics: ${profile.teamKeywords.join(", ")}` : null,
    ``,
    `Use Google Search to investigate THREE specific public signals (prioritize role-specific people over generic HR):`,
    `1. LinkedIn profiles (site:linkedin.com/in) of current recruiters at ${profile.company} specializing in: ${targetTitles}${profile.location ? ` near ${profile.location}` : ""}.`,
    `2. LinkedIn posts (site:linkedin.com/posts) where (a) a recruiter or hiring manager at ${profile.company} announced they are hiring for a similar role/team, OR (b) a recent hire who joined ${profile.company} in a similar role thanked/tagged the recruiter who helped them.`,
    `3. The company's primary web domain (if unknown) and publicly known corporate email format (e.g. first.last, flast, first) if mentioned publicly.`,
    ``,
    `CRITICAL RULES:`,
    `- ONLY include REAL people who actually appear in your Google Search results at ${profile.company}. NEVER invent names, placeholders, or fake emails.`,
    `- Only include an email address if it was explicitly published in a search result; otherwise set "email": null.`,
    `- Return ONLY a valid JSON object (no markdown fences) with this exact shape:`,
    `{`,
    `  "companyDomain": "example.com or null",`,
    `  "emailPatternHint": "first.last | flast | first_last | firstlast | first | null",`,
    `  "candidates": [`,
    `    {`,
    `      "name": "Full Name",`,
    `      "position": "Exact title at company",`,
    `      "email": "published@domain.com or null",`,
    `      "signalType": "linkedin_hiring_post | linkedin_announcement_tag | role_matched_recruiter | hiring_manager",`,
    `      "evidence": "Brief factual note explaining why they are likely in charge of this role",`,
    `      "sourceUrl": "https://... URL from search results or null",`,
    `      "linkedinUrl": "https://www.linkedin.com/in/... or null",`,
    `      "location": "City/Region or null"`,
    `    }`,
    `  ]`,
    `}`,
  ].filter(Boolean).join("\n");

  const grounded = await geminiGroundedSearch(prompt, apiKey);
  if (!grounded) return { candidates: [], detectedDomain: null, emailPatternHint: null };

  const parsed = extractJsonFromText(grounded.text);
  if (!parsed) return { candidates: [], detectedDomain: null, emailPatternHint: null };

  let detectedDomain: string | null = null;
  if (typeof parsed.companyDomain === "string" && parsed.companyDomain.trim()) {
    try {
      detectedDomain = normalizeCompanyHints({ companyDomain: parsed.companyDomain }).companyDomain ?? null;
    } catch { /* Ignore invalid/job-board domain */ }
  }
  const emailPatternHint = typeof parsed.emailPatternHint === "string" ? parsed.emailPatternHint.trim() : null;

  const rawList = Array.isArray(parsed.candidates) ? parsed.candidates : [];
  const validSignalTypes = new Set<SignalType>([
    "linkedin_hiring_post",
    "linkedin_announcement_tag",
    "role_matched_recruiter",
    "hiring_manager",
  ]);
  const fallbackSourceUrl = grounded.groundingChunks[0]?.uri ?? null;

  const candidates: RawCandidate[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    const position = typeof rec.position === "string" ? rec.position.trim() : "";
    if (!isValidRealName(name) || !position) continue;

    const rawEmail = typeof rec.email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rec.email.trim())
      ? rec.email.trim().toLowerCase()
      : null;
    const linkedinUrl = sanitizeHttpUrl(rec.linkedinUrl);
    const sourceUrl = sanitizeHttpUrl(rec.sourceUrl) ?? linkedinUrl ?? fallbackSourceUrl;
    const signalType: SignalType = typeof rec.signalType === "string" && validSignalTypes.has(rec.signalType as SignalType)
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
      linkedinUrl: linkedinUrl && /linkedin\.com\/in\//i.test(linkedinUrl) ? linkedinUrl : null,
      location: typeof rec.location === "string" ? rec.location.trim().slice(0, 80) : null,
      provider: "Gemini Web Research",
    });
  }

  return { candidates, detectedDomain, emailPatternHint };
}

export function parseLinkedInSearchHtml(html: string, profile: JobProfile, queryKind: "profile" | "post"): RawCandidate[] {
  const $ = load(html);
  const candidates: RawCandidate[] = [];

  $("a.result-link, a.result__a").each((_, el) => {
    const titleText = $(el).text().trim();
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

    if (queryKind === "profile" && /linkedin\.com\/in\//i.test(url)) {
      // Standard LinkedIn search title: "Jane Smith - Senior Technical Recruiter - Stripe | LinkedIn"
      const cleanTitle = titleText.replace(/\s*\|\s*LinkedIn.*$/i, "").trim();
      const parts = cleanTitle.split(/\s+[-–—]\s+/);
      const name = parts[0]?.trim() ?? "";
      const position = parts.slice(1).join(" · ").trim() || "Recruiter";
      if (!isValidRealName(name)) return;
      if (!`${cleanTitle} ${snippet}`.toLowerCase().includes(profile.company.toLowerCase())) return;
      if (!/recruit|talent|staffing|hiring|sourc|people|engineering manager|director/i.test(`${position} ${snippet}`)) return;

      candidates.push({
        name,
        position: position.slice(0, 140),
        email: null,
        emailSource: null,
        organization: profile.company,
        domain: profile.companyDomain,
        signalType: /hiring manager|engineering manager|director|head of/i.test(position) ? "hiring_manager" : "role_matched_recruiter",
        evidence: snippet.slice(0, 200) || `LinkedIn profile matching ${profile.company}`,
        sourceUrl: url,
        linkedinUrl: url,
        location: null,
        provider: "Public Web Search",
      });
    } else if (queryKind === "post" && /linkedin\.com\/posts\//i.test(url)) {
      // LinkedIn post title often starts with "Jane Smith on LinkedIn: ..." or "Jane Smith posted on LinkedIn"
      const authorMatch = titleText.match(/^([A-Z][a-zA-Z'-]+(?:\s+[A-Z][a-zA-Z'-]+){1,2})\s+(?:on LinkedIn|posted)/i);
      const name = authorMatch?.[1]?.trim() ?? "";
      if (!isValidRealName(name)) return;
      const combined = `${titleText} ${snippet}`;
      if (!combined.toLowerCase().includes(profile.company.toLowerCase())) return;
      const isHiringPost = /\b(we're hiring|we are hiring|i'm hiring|hiring for|open role|join my team|join our team)\b/i.test(combined);
      const isAnnouncement = /\b(thrilled|excited|happy to share|new role|joining)\b/i.test(combined) && /\b(recruiter|thank)\b/i.test(combined);
      if (!isHiringPost && !isAnnouncement) return;

      candidates.push({
        name,
        position: isHiringPost ? `Hiring for ${profile.title || profile.company}` : `LinkedIn Recruiting Signal (${profile.company})`,
        email: null,
        emailSource: null,
        organization: profile.company,
        domain: profile.companyDomain,
        signalType: isHiringPost ? "linkedin_hiring_post" : "linkedin_announcement_tag",
        evidence: snippet.slice(0, 200) || titleText.slice(0, 180),
        sourceUrl: url,
        linkedinUrl: null,
        location: null,
        provider: "Public Web Search",
      });
    }
  });

  return candidates;
}

async function searchDuckDuckGoLite(query: string): Promise<string | null> {
  try {
    const response = await fetch("https://lite.duckduckgo.com/lite/", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      },
      body: new URLSearchParams({ q: query }).toString(),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return null;
    const html = await response.text();
    // Bail cleanly if DuckDuckGo serves an anomaly/bot-check page.
    if (/anomaly|captcha|bot check/i.test(html)) return null;
    return html;
  } catch {
    return null;
  }
}

async function searchPublicWebFallback(profile: JobProfile): Promise<RawCandidate[]> {
  const primarySpecialty = profile.targetRecruiterTitles[0] ?? "Technical Recruiter";
  const extraContext = profile.teamKeywords[0] ?? profile.locationTokens[0] ?? "";
  const profileQuery = `site:linkedin.com/in "${profile.company}" "${primarySpecialty}" ${extraContext}`.trim();
  const postQuery = `site:linkedin.com/posts "${profile.company}" ("hiring" OR "recruiter" OR "thank you") "${profile.title.split(/[-,|]/)[0]?.trim() || profile.functionArea}"`.trim();

  const [profileHtml, postHtml] = await Promise.all([
    searchDuckDuckGoLite(profileQuery),
    searchDuckDuckGoLite(postQuery),
  ]);

  return [
    ...(profileHtml ? parseLinkedInSearchHtml(profileHtml, profile, "profile") : []),
    ...(postHtml ? parseLinkedInSearchHtml(postHtml, profile, "post") : []),
  ];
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

  // 2. Gemini Google Search Grounding (free tier — searches LinkedIn profiles, hiring posts, and new-hire recruiter tags)
  let detectedDomain = profile.companyDomain;
  let emailPatternHint: string | null = null;
  const geminiKey = (options.geminiApiKey ?? "").trim();
  if (geminiKey) {
    const geminiResult = await searchWithGeminiGrounding(profile, geminiKey);
    if (!detectedDomain && geminiResult.detectedDomain) detectedDomain = geminiResult.detectedDomain;
    emailPatternHint = geminiResult.emailPatternHint;
    for (const c of geminiResult.candidates) {
      if (c.email) allObservedEmails.push(c.email);
      rawCandidates.push(c);
    }
  }

  // 3. Free public web search fallback when needed
  if (!options.skipPublicFallback && rawCandidates.filter(c => c.signalType !== "company_recruiting").length < 3) {
    const webCandidates = await searchPublicWebFallback({ ...profile, companyDomain: detectedDomain });
    rawCandidates.push(...webCandidates);
  }

  // 4. Resolve corporate emails (published first; otherwise MX-checked inferred corporate pattern for real named people)
  const effectiveDomain = detectedDomain;
  const mxOk = effectiveDomain ? await verifyDomainMx(effectiveDomain) : false;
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
    throw new PipelineError(
      "NO_RECRUITER",
      effectiveDomain
        ? `No role-specific recruiter contacts could be verified for ${profile.company}. Try adding the company's website domain in Company details and retry.`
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
