import type { Run, RunInput } from "@workspace/api-zod";
import { extractJob } from "./public-page";
import { findRecruiters } from "./recruiter-finder";
import { PipelineError } from "./pipeline-error";
import { generateEmail } from "./gemini";
import { createGmailDraft } from "./gmail";
import { clerkConfigured, requireLiveIdentity, type ServiceAccess } from "./access";
import { personalKey, readService } from "./service-vault";
import { createPersonalDraft } from "./personal-gmail";

async function resolveGeminiKey(access: ServiceAccess): Promise<string> {
  if (access.isOwner) {
    const envKey = process.env.GEMINI_API_KEY?.trim();
    if (envKey) return envKey;
    if (!clerkConfigured()) {
      const stored = await readService(access.userId, "gemini");
      if (typeof stored?.apiKey === "string" && stored.apiKey.trim()) return stored.apiKey.trim();
    }
    throw new PipelineError("LLM_UNCONFIGURED", "Google Gemini API key is not configured. Add a free GEMINI_API_KEY in .env or Connections.");
  }
  return personalKey(access, "gemini");
}

export async function performStep(step: number, input: RunInput, run: Run, access?: ServiceAccess): Promise<Record<string, unknown>> {
  if (input.mode === "live") requireLiveIdentity(access);
  if (step === 1) return {
    jobUrl: input.jobUrl,
    ...(input.companyName ? { companyName: input.companyName } : {}),
    ...(input.companyDomain ? { companyDomain: input.companyDomain } : {}),
    resumeCharacters: input.resumeText.length,
    resumePreview: input.resumeText.slice(0, 300),
    supportedInput: "Plain text",
    mode: input.mode,
  };
  if (input.mode === "live") {
    if (step === 2) return extractJob(input.jobUrl, input);
    if (step === 3) {
      let geminiApiKey: string | undefined;
      try {
        geminiApiKey = await resolveGeminiKey(access!);
      } catch {
        // Direct job-page extraction and public web search still run even without a Gemini key.
      }
      return { contacts: await findRecruiters(run.steps[1]!.output!, { geminiApiKey }) };
    }
    if (step === 4) {
      if (!run.selectedRecruiter) throw new PipelineError("RECRUITER_NOT_SELECTED", "Choose a returned recruiter before generating outreach.");
      const apiKey = await resolveGeminiKey(access!);
      return generateEmail(input.resumeText, run.steps[1]!.output!, { ...run.selectedRecruiter }, apiKey);
    }
    if (step !== 5 || run.steps[4]?.output?.approved !== true) {
      throw new PipelineError("DRAFT_NOT_APPROVED", "Review and confirm the recipient and email before finalizing your draft.");
    }
    const reviewed = run.steps[4]!.output!;
    const email = { to: reviewed.to, subject: reviewed.subject, body: reviewed.body };
    const storedGmail = await readService(access!.userId, "gmail");
    if (storedGmail && typeof storedGmail.refreshToken === "string") {
      return createPersonalDraft(access!.userId, run.id, email);
    }
    return access!.isOwner ? createGmailDraft(run.id, email) : createGmailDraft(run.id, email);
  }

  // Demo mode — 100% simulated, zero external network calls
  if (step === 2) return {
    simulated: true,
    title: "Software Engineer, Core Platform",
    company: "Example Company",
    companyDomain: "example.com",
    department: "Core Platform",
    location: "San Francisco, CA",
    seniority: "mid",
    functionArea: "engineering",
    description: "Simulated role building reliable software with a collaborative team. This is not extracted from your job link.",
  };
  if (step === 3) return {
    simulated: true,
    contacts: [
      {
        id: "demo-recruiter",
        name: "Demo Technical Recruiter",
        position: "Senior Technical Recruiter — Core Platform",
        email: "recruiter@example.com",
        confidence: 92,
        relevanceScore: 92,
        matchReason: "Publicly posted about hiring for Core Platform · Matches engineering recruiting specialty · San Francisco match",
        signalType: "linkedin_hiring_post",
        sourceUrl: "https://example.com/demo-hiring-post",
        linkedinUrl: "https://example.com/demo-profile",
        emailSource: "inferred_company_pattern",
        verificationStatus: "simulated",
        domain: "example.com",
        organization: "Example Company",
        provider: "Simulated Recruiter Finder",
        simulated: true,
      },
      {
        id: "demo-talent",
        name: "Demo Talent Partner",
        position: "Technical Recruiter",
        email: "talent@example.com",
        confidence: 80,
        relevanceScore: 80,
        matchReason: "Tagged/thanked in a LinkedIn new-hire post for this company · Matches engineering recruiting specialty",
        signalType: "linkedin_announcement_tag",
        sourceUrl: "https://example.com/demo-announcement",
        linkedinUrl: null,
        emailSource: "inferred_company_pattern",
        verificationStatus: "simulated",
        domain: "example.com",
        organization: "Example Company",
        provider: "Simulated Recruiter Finder",
        simulated: true,
      },
    ],
    note: "Fictional example contacts, not a live lookup.",
  };
  if (step === 4) {
    if (!run.selectedRecruiter) throw new PipelineError("RECRUITER_NOT_SELECTED", "Choose a simulated recruiter before generating outreach.");
    return {
      simulated: true,
      to: run.selectedRecruiter.email,
      provider: "Demo template — no LLM call",
      summary: "Simulated Software Engineer role on the Core Platform team at Example Company.",
      matchSummary: "Demo mode does not call Google Gemini. Switch to Live mode for a grounded resume match.",
      subject: "Interest in the Software Engineer, Core Platform role",
      body: `Hi ${run.selectedRecruiter.name},\n\nI'm interested in the Software Engineer, Core Platform role at Example Company. Here is an excerpt from my experience:\n\n${input.resumeText.slice(0, 500)}\n\nI'd welcome a conversation about the team and role.\n\nThank you`,
      note: "Illustrative template, not an AI assessment or verified match.",
    };
  }
  return {
    simulated: true,
    provider: "Simulated Gmail",
    draftCreated: false,
    simulatedDraftId: `demo-${run.id}`,
    to: run.selectedRecruiter?.email,
    subject: run.steps[3]!.output!.subject,
    body: run.steps[3]!.output!.body,
    note: "Preview only. No Gmail account was contacted, no real draft was created, and no email was sent.",
  };
}
