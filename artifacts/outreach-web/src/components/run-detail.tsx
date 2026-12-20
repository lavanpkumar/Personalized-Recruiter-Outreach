import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRetryRun, useConfirmRunDraft, useSelectRunRecruiter, getListRunsQueryKey, getGetRunQueryKey } from '@workspace/api-client-react';
import type { DraftApproval, Run, RunStep } from '@workspace/api-client-react';
import { Check, Copy, X, Minus, RotateCcw, ExternalLink, Mail, ChevronRight } from 'lucide-react';
import { errMsg, fmtMs, fmtTime, statusTone } from '@/lib/run-utils';
import type { StreamState } from '@/hooks/use-run-stream';
import { CompanyFields } from './company-fields';
import { RecruiterPicker } from './recruiter-picker';

const streamLabel: Record<StreamState, string> = {
  idle: 'No stream', connecting: 'Connecting…', open: 'Live stream open', reconnecting: 'Reconnecting…', closed: 'Stream closed', polling: 'Polling fallback',
};

function StepNode({ s, active, onClick }: { s: RunStep; active: boolean; onClick: () => void }) {
  const ring = s.status === 'completed' ? 'bg-[hsl(158_40%_36%)] text-white border-transparent'
    : s.status === 'failed' ? 'bg-destructive text-white border-transparent'
    : s.status === 'running' ? 'bg-[hsl(38_80%_50%)] text-white border-transparent'
    : s.status === 'skipped' ? 'bg-card border-dashed text-muted-foreground' : 'bg-card text-muted-foreground';
  return (
    <button onClick={onClick} data-testid={`button-step-${s.step}`}
      className={`relative z-10 flex min-w-0 flex-1 flex-col items-center gap-2 rounded-lg px-1 py-2 transition ${active ? 'bg-secondary' : 'hover:bg-secondary/60'}`}>
      <span className={`relative grid h-9 w-9 place-items-center rounded-full border-2 font-mono text-xs ${ring}`}>
        {s.status === 'running' && <span className="ping-soft absolute inset-0 rounded-full bg-[hsl(38_80%_50%)]" />}
        <span className="relative">
          {s.status === 'completed' ? <Check className="h-4 w-4" /> : s.status === 'failed' ? <X className="h-4 w-4" /> : s.status === 'skipped' ? <Minus className="h-4 w-4" /> : s.step}
        </span>
      </span>
      <span className="text-center text-[11px] font-medium leading-tight line-clamp-2">{s.name}</span>
      <span className="font-mono text-[9px] uppercase tracking-wide text-muted-foreground">{s.status}</span>
      <span className="font-mono text-[10px] text-muted-foreground" data-testid={`text-step-duration-${s.step}`}>{s.status === 'skipped' ? 'skipped' : fmtMs(s.durationMs)}</span>
    </button>
  );
}

function OutputView({ output }: { output: Record<string, unknown> }) {
  const subject = typeof output.subject === 'string' ? output.subject : null;
  const body = typeof output.body === 'string' ? output.body : null;
  const rest = Object.fromEntries(Object.entries(output).filter(([k]) => k !== 'subject' && k !== 'body'));
  return (
    <div className="space-y-3">
      {(subject || body) && (
        <div className="overflow-hidden rounded-lg border border-border bg-card" data-testid="card-email">
          <div className="flex items-center gap-2 border-b border-border bg-secondary/60 px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            <Mail className="h-3 w-3" /> Email preview — not sent
          </div>
          {subject && <div className="border-b border-border px-4 py-2.5 text-sm"><span className="text-muted-foreground">Subject: </span><span className="font-medium" data-testid="text-email-subject">{subject}</span></div>}
          {body && <pre className="whitespace-pre-wrap px-4 py-3 font-serif text-[14px] leading-relaxed" data-testid="text-email-body">{body}</pre>}
        </div>
      )}
      {Object.keys(rest).length > 0 && (
        <pre className="max-h-80 overflow-auto rounded-lg bg-[hsl(222_32%_14%)] p-3 font-mono text-[11.5px] leading-relaxed text-[hsl(40_30%_88%)]" data-testid="text-step-output">
          {JSON.stringify(rest, null, 2)}
        </pre>
      )}
    </div>
  );
}

function DraftEditor({ output, pending, error, onApprove }: {
  output: Record<string, unknown>; pending: boolean; error: string | null;
  onApprove: (approval: DraftApproval) => Promise<void>;
}) {
  const [to, setTo] = useState(typeof output.to === 'string' ? output.to : '');
  const [subject, setSubject] = useState(typeof output.subject === 'string' ? output.subject : '');
  const [body, setBody] = useState(typeof output.body === 'string' ? output.body : '');
  const valid = Boolean(to.trim() && subject.trim() && body.trim()) &&
    !/[\u0000-\u001f\u007f]/.test(subject) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body);
  const fieldClass = 'mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm disabled:opacity-60';
  return (
    <form className="space-y-3 rounded-xl border border-accent/50 bg-card p-4 sm:p-5" data-testid="panel-draft-approval"
      onSubmit={e => { e.preventDefault(); if (valid && !pending) void onApprove({ confirmed: true, to, subject, body }); }}>
      <h3 className="font-serif text-xl">Review before creating your Gmail draft</h3>
      <p className="text-xs text-muted-foreground">Edit all three fields below. Only these reviewed values will be saved.</p>
      <div>
        <label htmlFor="draft-to" className="block text-sm font-medium">Recipient</label>
        <input id="draft-to" className={fieldClass} type="email" required maxLength={254} value={to} onChange={e => setTo(e.target.value)}
          disabled={pending} data-testid="input-draft-to" />
      </div>
      <div>
        <label htmlFor="draft-subject" className="block text-sm font-medium">Subject</label>
        <input id="draft-subject" className={fieldClass} required maxLength={200} value={subject} onChange={e => setSubject(e.target.value)}
          disabled={pending} data-testid="input-draft-subject" />
      </div>
      <div>
        <label htmlFor="draft-body" className="block text-sm font-medium">Body</label>
        <textarea id="draft-body" className={`${fieldClass} min-h-64`} required maxLength={12000} rows={10} value={body} onChange={e => setBody(e.target.value)}
          disabled={pending} data-testid="input-draft-body" />
      </div>
      <p className="text-xs text-muted-foreground">This saves a draft using your signed-in account's Gmail connection. Other users' connections are never used. Review the AI-generated claims carefully. Nothing will be sent.</p>
      <button type="submit" disabled={pending || !valid} data-testid="button-confirm-draft"
        className="inline-flex items-center gap-2 rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-accent-foreground transition hover:bg-accent/90 disabled:opacity-60">
        <Mail className="h-4 w-4" /> {pending ? 'Confirming…' : 'Confirm recipient & save Gmail draft'}
      </button>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  );
}

export function RunDetail({ run, stream, onSelect }: { run: Run; stream: StreamState; onSelect: (id: string) => void }) {
  const qc = useQueryClient();
  const retry = useRetryRun();
  const draft = useConfirmRunDraft();
  const recruiter = useSelectRunRecruiter();
  const [recruiterErr, setRecruiterErr] = useState<string | null>(null);
  const [draftErr, setDraftErr] = useState<string | null>(null);
  const [retryErr, setRetryErr] = useState<string | null>(null);
  const [retryCompanyName, setRetryCompanyName] = useState('');
  const [retryCompanyDomain, setRetryCompanyDomain] = useState('');
  const [copied, setCopied] = useState(false);
  const awaitingApproval = run.mode === 'live' && run.status === 'waiting' && run.steps[4]?.output?.approvalRequired === true;
  const awaitingRecruiter = run.status === 'waiting' && run.steps[2]?.status === 'completed' &&
    run.steps[3]?.status === 'waiting' && Boolean(run.recruiterContacts?.length) && !run.selectedRecruiter;
  const draftAttempted = run.mode === 'live' && Boolean(run.steps[4]?.startedAt);
  const savedDraft = run.steps[4]?.output?.draftCreated === true;
  const composeUrl = typeof run.steps[4]?.output?.gmailComposeUrl === 'string' ? run.steps[4].output.gmailComposeUrl : null;
  const readyToCopy = run.steps[4]?.output?.readyToCopy === true;
  const firstInteresting = run.steps.find((s) => s.status === 'failed') ?? run.steps.find((s) => s.status === 'running') ?? run.steps[run.steps.length - 1];
  const [picked, setPicked] = useState<number | null>(null);
  const [openEvent, setOpenEvent] = useState<number | null>(null);
  const sel = run.steps.find((s) => s.step === picked) ?? firstInteresting;
  const done = run.steps.filter((s) => s.status === 'completed').length;
  const events = [...run.events].sort((a, b) => a.eventId - b.eventId);

  async function doRetry() {
    setRetryErr(null);
    try {
      const next = await retry.mutateAsync({ id: run.id, data: {
        ...(retryCompanyName.trim() ? { companyName: retryCompanyName.trim() } : {}),
        ...(retryCompanyDomain.trim() ? { companyDomain: retryCompanyDomain.trim() } : {}),
      } });
      qc.setQueryData(getGetRunQueryKey(next.id), next);
      qc.invalidateQueries({ queryKey: getListRunsQueryKey() });
      qc.invalidateQueries({ queryKey: getGetRunQueryKey(run.id) });
      onSelect(next.id);
    } catch (e) { setRetryErr(errMsg(e)); }
  }

  async function approveDraft(approval: DraftApproval) {
    setDraftErr(null);
    try {
      const next = await draft.mutateAsync({ id: run.id, data: approval });
      qc.setQueryData(getGetRunQueryKey(next.id), next);
      qc.invalidateQueries({ queryKey: getListRunsQueryKey() });
    } catch (e) {
      setDraftErr(errMsg(e));
      qc.invalidateQueries({ queryKey: getGetRunQueryKey(run.id) });
    }
  }

  async function chooseRecruiter(contactId: string) {
    setRecruiterErr(null);
    try {
      const next = await recruiter.mutateAsync({ id: run.id, data: { contactId } });
      qc.setQueryData(getGetRunQueryKey(next.id), next);
      qc.invalidateQueries({ queryKey: getListRunsQueryKey() });
    } catch (e) {
      setRecruiterErr(errMsg(e));
      qc.invalidateQueries({ queryKey: getGetRunQueryKey(run.id) });
    }
  }

  async function copyFinalEmail() {
    const out = run.steps[4]?.output;
    if (!out) return;
    const text = `To: ${String(out.to ?? '')}\nSubject: ${String(out.subject ?? '')}\n\n${String(out.body ?? '')}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch { /* Clipboard permission denied */ }
  }

  return (
    <div className="rise space-y-6" key={run.id}>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em]">
            <span className={`rounded border px-1.5 py-0.5 ${statusTone[run.status]}`} data-testid="status-run">{run.status}</span>
            <span className={`rounded border px-1.5 py-0.5 ${run.mode === 'demo' ? 'border-accent/40 text-accent' : 'border-primary/40 text-primary'}`}>{run.mode === 'demo' ? 'Demo · all simulated' : 'Live · Recruiter Finder + Gemini + Gmail'}</span>
            <span className="inline-flex items-center gap-1.5 text-muted-foreground" data-testid="status-stream">
              <span className={`h-1.5 w-1.5 rounded-full ${stream === 'open' ? 'bg-[hsl(158_40%_36%)]' : stream === 'closed' || stream === 'idle' ? 'bg-muted-foreground/40' : 'bg-[hsl(38_80%_50%)]'}`} />
              {streamLabel[stream]}
            </span>
          </div>
          <a href={run.jobUrl} target="_blank" rel="noreferrer" className="mt-2 flex items-center gap-1.5 font-serif text-2xl leading-tight hover:text-accent break-all" data-testid="link-job-url">
            {run.jobUrl} <ExternalLink className="h-4 w-4 shrink-0" />
          </a>
          <p className="mt-1 font-mono text-[11px] text-muted-foreground">
            {run.id.slice(0, 8)} · created {fmtTime(run.createdAt)} · {done}/5 steps
            {run.retryOf && <> · retry of <button className="underline hover:text-accent" onClick={() => onSelect(run.retryOf!)} data-testid="link-retry-of">{run.retryOf.slice(0, 8)}</button></>}
          </p>
        </div>
        {run.status === 'failed' && !draftAttempted && (
          <div className="text-right">
            <button onClick={doRetry} disabled={retry.isPending} data-testid="button-retry"
              className="inline-flex items-center gap-2 rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-accent-foreground transition hover:bg-accent/90 disabled:opacity-60">
              <RotateCcw className={`h-4 w-4 ${retry.isPending ? 'animate-spin' : ''}`} /> {retry.isPending ? 'Retrying…' : 'Retry as new attempt'}
            </button>
            <p className="mt-1 text-[10px] text-muted-foreground">Clears any intentional demo failure</p>
            {retryErr && <p className="mt-1 text-xs text-destructive" data-testid="text-retry-error">{retryErr}</p>}
          </div>
        )}
      </header>
      {run.status === 'failed' && !draftAttempted && (
        <div className="space-y-2" data-testid="panel-company-retry">
          <CompanyFields prefix="retry" name={retryCompanyName} domain={retryCompanyDomain}
            onName={setRetryCompanyName} onDomain={setRetryCompanyDomain} disabled={retry.isPending} />
          <p className="text-xs text-muted-foreground">Add or correct the company, then use Retry as new attempt above. Your saved resume and job link are reused; the original run stays unchanged.</p>
        </div>
      )}

      {awaitingRecruiter && (
        <RecruiterPicker key={run.id} contacts={run.recruiterContacts!} demo={run.mode === 'demo'}
          pending={recruiter.isPending} error={recruiterErr} onSelect={chooseRecruiter} />
      )}
      {run.selectedRecruiter && (
        <p className="rounded-lg border border-border bg-card p-3 text-sm" data-testid="text-selected-recruiter">
          {run.mode === 'demo' ? 'Selected fictional contact' : 'Selected recruiter'}: <strong>{run.selectedRecruiter.name}</strong>
          {' · '}{run.selectedRecruiter.position}{' · '}{run.selectedRecruiter.email}
        </p>
      )}
      {awaitingApproval && (
        <DraftEditor key={run.id} output={run.steps[4]!.output!} pending={draft.isPending} error={draftErr} onApprove={approveDraft} />
      )}
      {savedDraft && (
        <a href="https://mail.google.com/mail/u/0/#drafts" target="_blank" rel="noreferrer" data-testid="link-gmail-draft"
          className="inline-flex items-center gap-2 rounded-md border border-primary/40 bg-card px-4 py-2 text-sm text-primary">
          <ExternalLink className="h-4 w-4" /> Open connected Gmail Drafts — no email sent
        </a>
      )}
      {!savedDraft && readyToCopy && (
        <div className="flex flex-wrap gap-2" data-testid="panel-gmail-compose">
          {composeUrl && (
            <a href={composeUrl} target="_blank" rel="noreferrer" data-testid="link-gmail-compose"
              className="inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-foreground">
              <Mail className="h-4 w-4" /> Open in Gmail Compose — nothing sent
            </a>
          )}
          <button type="button" onClick={copyFinalEmail} data-testid="button-copy-email"
            className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-4 py-2 text-sm font-medium hover:bg-secondary/60">
            <Copy className="h-4 w-4" /> {copied ? 'Copied!' : 'Copy To, Subject & Body'}
          </button>
        </div>
      )}
      {run.status === 'failed' && draftAttempted && (
        <p role="alert" className="rounded-md border border-destructive/30 p-3 text-sm text-destructive">Draft creation was attempted. Check the connected Gmail account's Drafts before manually starting a new run, to avoid duplicates. Nothing was sent.</p>
      )}

      <section className="rounded-xl border border-card-border bg-card p-3 sm:p-4">
        <div className="relative flex gap-1">
          <div className="absolute left-[10%] right-[10%] top-[26px] h-px bg-border" />
          <div className="absolute left-[10%] top-[26px] h-px bg-[hsl(158_40%_36%)] transition-all duration-700" style={{ width: `${(Math.max(0, done - 1) / 4) * 80}%` }} />
          {run.steps.map((s) => <StepNode key={s.step} s={s} active={sel?.step === s.step} onClick={() => setPicked(s.step)} />)}
        </div>
      </section>

      {sel && (
        <section className="rounded-xl border border-card-border bg-card p-4 sm:p-5" data-testid="panel-step">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-serif text-lg">Step {sel.step} · {sel.name}</h3>
            <span className="font-mono text-[11px] text-muted-foreground">started {fmtTime(sel.startedAt)} · {fmtMs(sel.durationMs)}</span>
          </div>
          {sel.error && <div className="mt-3 break-words rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 font-mono text-xs text-destructive" data-testid="text-step-error">{sel.error}</div>}
          <div className="mt-3">
            {sel.status === 'skipped' ? <p className="text-sm text-muted-foreground">Skipped because an earlier step failed. Nothing ran here.</p>
              : sel.status === 'waiting' ? <p className="text-sm text-muted-foreground">{awaitingRecruiter ? 'Waiting for your recruiter selection above. No email has been generated yet.' : awaitingApproval && sel.step === 5 ? 'Waiting for your confirmation above. No draft has been created yet.' : 'Waiting for earlier steps.'}</p>
              : sel.status === 'running' ? <div className="relative h-1.5 overflow-hidden rounded bg-secondary"><div className="sweep absolute inset-y-0 w-1/3 bg-[hsl(38_80%_50%)]" /></div>
              : sel.output && Object.keys(sel.output).length ? <OutputView output={sel.output} />
              : <p className="text-sm text-muted-foreground">No output recorded.</p>}
          </div>
        </section>
      )}

      <section>
        <h3 className="mb-2 font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Event log · {events.length}</h3>
        <ol className="divide-y divide-border overflow-hidden rounded-xl border border-card-border bg-card" data-testid="list-events">
          {events.length === 0 && <li className="px-4 py-3 text-sm text-muted-foreground">No events yet.</li>}
          {events.map((e) => {
            const open = openEvent === e.eventId;
            const bad = e.type.includes('failed');
            return (
              <li key={e.eventId}>
                <button onClick={() => setOpenEvent(open ? null : e.eventId)} data-testid={`row-event-${e.eventId}`}
                  className="flex w-full items-center gap-3 px-3 py-2 text-left text-[13px] transition hover:bg-secondary/50">
                  <span className="w-6 font-mono text-[10px] text-muted-foreground">#{e.eventId}</span>
                  <span className={`w-28 shrink-0 font-mono text-[10px] uppercase ${bad ? 'text-destructive' : e.type.includes('skipped') ? 'text-muted-foreground' : 'text-primary'}`}>{e.type.replace('_', ' ')}</span>
                  <span className="min-w-0 flex-1 truncate">{e.message}</span>
                  <ChevronRight className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} />
                </button>
                {open && (
                  <dl className="grid grid-cols-[70px_minmax(0,1fr)] gap-x-3 gap-y-1 break-words bg-secondary/40 px-3 py-2.5 font-mono text-[11px] sm:grid-cols-[90px_minmax(0,1fr)] sm:px-12">
                    <dt className="text-muted-foreground">timestamp</dt><dd>{e.timestamp}</dd>
                    <dt className="text-muted-foreground">step</dt><dd>{e.step === 0 ? '0 (run lifecycle)' : e.step}</dd>
                    <dt className="text-muted-foreground">duration</dt><dd>{fmtMs(e.durationMs)}</dd>
                    {e.errorCode && <><dt className="text-muted-foreground">error code</dt><dd className="text-destructive">{e.errorCode}</dd></>}
                    <dt className="text-muted-foreground">message</dt><dd className="whitespace-pre-wrap">{e.message}</dd>
                  </dl>
                )}
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
