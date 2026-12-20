import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { RecruiterContact } from '@workspace/api-client-react';

const SIGNAL_LABEL: Record<string, string> = {
  job_posting_direct: 'Direct on job posting',
  linkedin_hiring_post: 'LinkedIn hiring post',
  linkedin_announcement_tag: 'New-hire post tag',
  hiring_manager: 'Hiring manager / lead',
  role_matched_recruiter: 'Role specialty match',
  company_recruiting: 'Company recruiting inbox',
};

const EMAIL_STATUS_LABEL: Record<string, string> = {
  verified_on_posting: 'Published on job posting',
  public_web: 'Found on public web',
  pattern_inferred_mx_ok: 'Corporate pattern inferred (MX verified — confirm in next step)',
  pattern_inferred: 'Corporate pattern inferred (verify before sending)',
  simulated: 'Simulated',
};

export function RecruiterPicker({ contacts, demo, pending, error, onSelect }: {
  contacts: RecruiterContact[]; demo: boolean; pending: boolean; error: string | null;
  onSelect: (contactId: string) => Promise<void>;
}) {
  const [contactId, setContactId] = useState('');
  return (
    <form className="space-y-3 rounded-xl border border-accent/50 bg-card p-4 sm:p-5"
      data-testid="panel-recruiter-selection"
      onSubmit={e => { e.preventDefault(); if (contactId && !pending) void onSelect(contactId); }}>
      <h3 className="font-serif text-xl">Choose your recruiter before generating outreach</h3>
      <p className="text-xs text-muted-foreground">
        {demo ? 'These contacts are fictional. All results and email generation are simulated.'
          : 'Ranked by likelihood of hiring for this specific role, team, and location using job-page extraction, LinkedIn hiring/new-hire signals, and public web research. You can inspect profiles and edit the email address before finalizing.'}
        {' '}No email has been generated yet. Nothing will be sent.
      </p>
      <fieldset disabled={pending} className="space-y-2">
        <legend className="sr-only">Recruiter contacts</legend>
        {contacts.map(contact => {
          const score = contact.relevanceScore ?? contact.confidence;
          const signalLabel = contact.signalType ? SIGNAL_LABEL[contact.signalType] ?? contact.signalType : null;
          const emailLabel = EMAIL_STATUS_LABEL[contact.verificationStatus] ?? contact.verificationStatus;
          return (
            <label key={contact.id} className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 transition hover:border-accent/60">
              <input type="radio" name="recruiter" required value={contact.id} checked={contactId === contact.id}
                onChange={() => setContactId(contact.id)} className="mt-1" />
              <span className="min-w-0 flex-1 break-words text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{contact.name} · {contact.position}</span>
                  {score !== null && score !== undefined && (
                    <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${score >= 75 ? 'border-[hsl(158_40%_36%)]/40 bg-[hsl(158_40%_36%)]/10 text-[hsl(158_40%_30%)]' : 'border-border bg-secondary text-muted-foreground'}`}>
                      {score}% match
                    </span>
                  )}
                  {signalLabel && (
                    <span className="rounded border border-accent/35 bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                      {signalLabel}
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block font-mono text-xs">{contact.email}</span>
                {contact.matchReason && (
                  <span className="mt-1 block text-xs text-foreground/80">
                    Why likely in charge: {contact.matchReason}
                  </span>
                )}
                <span className="mt-1 block text-xs text-muted-foreground">
                  {contact.organization ?? contact.domain ?? 'Organization not provided'} · Confidence: {contact.confidence === null ? 'not provided' : `${contact.confidence}%`} · Email: {emailLabel}
                </span>
                <span className="mt-1 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                  <span>{contact.provider}{contact.simulated ? ' · Fictional demo contact' : ''}</span>
                  {contact.linkedinUrl && (
                    <a href={contact.linkedinUrl} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}
                      className="inline-flex items-center gap-1 text-accent underline">
                      LinkedIn <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {contact.sourceUrl && contact.sourceUrl !== contact.linkedinUrl && (
                    <a href={contact.sourceUrl} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}
                      className="inline-flex items-center gap-1 text-accent underline">
                      Source <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>
      <button type="submit" disabled={pending || !contactId} data-testid="button-select-recruiter"
        className="rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60">
        {pending ? 'Confirming selection…' : demo ? 'Use this contact & simulate email' : 'Use this recruiter & generate email'}
      </button>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  );
}
