import { PipelineError } from "./pipeline-error";
import type { RecruiterContact } from "@workspace/api-zod";
import { randomUUID } from "node:crypto";

export function suitableContacts(data: any): RecruiterContact[] {
  const emails = Array.isArray(data?.emails) ? data.emails : [];
  const suitable = emails.filter((c: any) => c && /recruit|talent|human resources|people ops|hiring|\bhr\b/i.test(String(c.position ?? "") + " " + String(c.department ?? "")));
  if (!suitable.length) throw new PipelineError("NO_RECRUITER", "Hunter found no suitable recruiter or talent contact. No contact was invented.");
  const usable = suitable.filter((c: any) => typeof c.value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.value));
  if (!usable.length) throw new PipelineError("NO_CONTACT_EMAIL", "Hunter found a relevant contact but no usable email address. No address was guessed.");
  const recruiterRank = (c: any) => /recruit|talent/i.test(String(c.position ?? "")) ? 1 : 0;
  usable.sort((a: any, b: any) => recruiterRank(b) - recruiterRank(a) || Number(b.confidence ?? 0) - Number(a.confidence ?? 0));
  const seen = new Set<string>();
  return usable.filter((c: any) => {
    const key = c.value.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((c: any) => ({
    id: randomUUID(),
    name: [c.first_name, c.last_name].filter(Boolean).join(" ") || "Name not provided",
    email: c.value, position: c.position || c.department || "Recruiting",
    confidence: typeof c.confidence === "number" && Number.isFinite(c.confidence) && c.confidence >= 0 && c.confidence <= 100 ? c.confidence : null,
    verificationStatus: typeof c.verification?.status === "string" ? c.verification.status : "unknown",
    domain: typeof data.domain === "string" ? data.domain : null, organization: typeof data.organization === "string" ? data.organization : null,
    provider: "Hunter Domain Search", simulated: false,
  }));
}

export async function findRecruiters(job: Record<string, unknown>, key = process.env.HUNTER_API_KEY): Promise<RecruiterContact[]> {
  if (!key) throw new PipelineError("HUNTER_UNCONFIGURED", "Hunter API key is not configured on the server. Live lookup cannot run.");
  if (key === "test-api-key") throw new PipelineError("HUNTER_TEST_KEY", "Hunter's test credential only returns dummy data. Configure a real API key before using live mode.");
  const url = new URL("https://api.hunter.io/v2/domain-search");
  if (typeof job.companyDomain === "string" && job.companyDomain.trim()) url.searchParams.set("domain", job.companyDomain.trim());
  else if (typeof job.company === "string" && job.company.trim()) url.searchParams.set("company", job.company.trim());
  else throw new PipelineError("COMPANY_UNKNOWN", "Could not identify the hiring company from this job page. Enter its name or website in Company details below and retry.");
  // Ten results respects free-plan pagination limits; filter before selecting.
  url.searchParams.set("limit", "10");
  url.searchParams.set("department", "hr");
  let response: Response;
  try {
    response = await fetch(url, { headers: { "X-API-KEY": key }, signal: AbortSignal.timeout(12_000), redirect: "error" });
  } catch { throw new PipelineError("HUNTER_UNAVAILABLE", "Hunter could not be reached within 12 seconds. Try again later."); }
  if (!response.ok) {
    // Never include raw provider bodies, headers or request URLs in persisted errors.
    throw new PipelineError(`HUNTER_HTTP_${response.status}`, response.status === 401 ? "Hunter rejected the configured API key." : response.status === 429 || response.status === 403 ? "Hunter usage or rate limit reached. Check the account quota before retrying." : `Hunter search failed with HTTP ${response.status}.`);
  }
  try {
    const payload = await response.json() as { data?: unknown };
    return suitableContacts(payload.data);
  } catch (error) {
    if (error instanceof PipelineError) throw error;
    throw new PipelineError("HUNTER_INVALID_RESPONSE", "Hunter returned an unreadable response.");
  }
}
