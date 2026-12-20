import type { Run, RunInput } from "@workspace/api-zod";
import { extractJob } from "./public-page";
import { findRecruiters } from "./hunter";
import { PipelineError } from "./pipeline-error";
import { generateEmail } from "./claude";
import { createGmailDraft } from "./gmail";
import { requireLiveIdentity, type ServiceAccess } from "./access";
import { personalKey } from "./service-vault";
import { createPersonalDraft } from "./personal-gmail";

export async function performStep(step: number, input: RunInput, run: Run, access?: ServiceAccess): Promise<Record<string, unknown>> {
  if (input.mode === "live") requireLiveIdentity(access);
  if (step === 1) return { jobUrl: input.jobUrl,
    ...(input.companyName ? { companyName: input.companyName } : {}),
    ...(input.companyDomain ? { companyDomain: input.companyDomain } : {}),
    resumeCharacters: input.resumeText.length, resumePreview: input.resumeText.slice(0, 300), supportedInput: "Plain text", mode: input.mode };
  if (input.mode === "live") {
    if (step === 2) return extractJob(input.jobUrl, input);
    if (step === 3) return { contacts: await findRecruiters(run.steps[1]!.output!, access!.isOwner ? process.env.HUNTER_API_KEY ?? "" : await personalKey(access!, "hunter")) };
    if (step === 4) {
      if (!run.selectedRecruiter) throw new PipelineError("RECRUITER_NOT_SELECTED", "Choose a returned recruiter before generating outreach.");
      return generateEmail(input.resumeText, run.steps[1]!.output!, { ...run.selectedRecruiter }, access!.isOwner ? undefined : await personalKey(access!, "anthropic"));
    }
    if (step !== 5 || run.steps[4]?.output?.approved !== true) throw new PipelineError("DRAFT_NOT_APPROVED", "Review and confirm the recipient and email before creating a Gmail draft.");
    const reviewed = run.steps[4]!.output!;
    const email = { to: reviewed.to, subject: reviewed.subject, body: reviewed.body };
    return access!.isOwner ? createGmailDraft(run.id, email) : createPersonalDraft(access!.userId, run.id, email);
  }
  if (step === 2) return { simulated: true, title: "Software Engineer", company: "Example Company", companyDomain: "example.com", description: "Simulated role building reliable software with a collaborative team. This is not extracted from your job link." };
  if (step === 3) return { simulated: true, contacts: [
    { id: "demo-recruiter", name: "Demo Recruiter", position: "Talent Acquisition", email: "recruiter@example.com", confidence: 90, verificationStatus: "simulated", domain: "example.com", organization: "Example Company", provider: "Simulated Hunter", simulated: true },
    { id: "demo-talent", name: "Demo Talent Partner", position: "Technical Recruiter", email: "talent@example.com", confidence: 80, verificationStatus: "simulated", domain: "example.com", organization: "Example Company", provider: "Simulated Hunter", simulated: true },
  ], note: "Fictional example contacts, not a live lookup." };
  if (step === 4) {
    if (!run.selectedRecruiter) throw new PipelineError("RECRUITER_NOT_SELECTED", "Choose a simulated recruiter before generating outreach.");
    return { simulated: true, to: run.selectedRecruiter.email, provider: "Demo template — no LLM call", subject: "Interest in the Software Engineer role", body: `Hi ${run.selectedRecruiter.name},\n\nI'm interested in the Software Engineer role at Example Company. Here is an excerpt from my experience:\n\n${input.resumeText.slice(0, 500)}\n\nI'd welcome a conversation about the team and role.\n\nThank you`, note: "Illustrative template, not an AI assessment or verified match." };
  }
  return { simulated: true, provider: "Simulated Gmail", draftCreated: false, simulatedDraftId: `demo-${run.id}`, to: run.selectedRecruiter?.email, subject: run.steps[3]!.output!.subject, body: run.steps[3]!.output!.body, note: "Preview only. No Gmail account was contacted, no real draft was created, and no email was sent." };
}
