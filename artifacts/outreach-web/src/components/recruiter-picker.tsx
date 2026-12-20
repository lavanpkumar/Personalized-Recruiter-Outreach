import { useState } from 'react';
import type { RecruiterContact } from '@workspace/api-client-react';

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
          : 'Only suitable contacts returned by Hunter are listed. Confidence and verification are Hunter signals, not a guarantee of delivery or recruiting responsibility.'}
        {' '}No email has been generated yet. Nothing will be sent.
      </p>
      <fieldset disabled={pending} className="space-y-2">
        <legend className="sr-only">Recruiter contacts</legend>
        {contacts.map(contact => (
          <label key={contact.id} className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3">
            <input type="radio" name="recruiter" required value={contact.id} checked={contactId === contact.id}
              onChange={() => setContactId(contact.id)} className="mt-1" />
            <span className="min-w-0 break-words text-sm">
              <span className="block font-medium">{contact.name} · {contact.position}</span>
              <span className="block">{contact.email}</span>
              <span className="block text-xs text-muted-foreground">
                {contact.organization ?? contact.domain ?? 'Organization not provided'} · Confidence: {contact.confidence === null ? 'not provided' : `${contact.confidence}%`} · Verification: {contact.verificationStatus}
              </span>
              <span className="block text-xs text-muted-foreground">{contact.provider}{contact.simulated ? ' · Fictional demo contact' : ''}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <button type="submit" disabled={pending || !contactId} data-testid="button-select-recruiter"
        className="rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-accent-foreground disabled:opacity-60">
        {pending ? 'Confirming selection…' : demo ? 'Use this contact & simulate email' : 'Use this recruiter & generate email'}
      </button>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  );
}
