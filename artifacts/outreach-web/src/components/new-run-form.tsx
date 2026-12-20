import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateRun, getListRunsQueryKey, getGetRunQueryKey } from '@workspace/api-client-react';
import type { Providers } from '@workspace/api-client-react';
import { FileText, Upload, AlertTriangle, ArrowRight, X } from 'lucide-react';
import { errMsg } from '@/lib/run-utils';
import { CompanyFields } from './company-fields';

const STEP_NAMES = ['Ingest link & resume', 'Scrape job details', 'Find recruiter with Hunter', 'Match & generate email with LLM', 'Create Gmail draft'];

export function NewRunForm({ providers, onCreated }: { providers?: Providers; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const create = useCreateRun();
  const [jobUrl, setJobUrl] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [companyDomain, setCompanyDomain] = useState('');
  const [resume, setResume] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [mode, setMode] = useState<'demo' | 'live'>('demo');
  const [failStep, setFailStep] = useState<number | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const len = resume.length;
  const lenOk = len >= 40 && len <= 50000;

  async function onFile(f: File | undefined) {
    setFileErr(null);
    if (!f) return;
    const lower = f.name.toLowerCase();
    if (/\.(pdf|docx?|rtf|odt|pages)$/.test(lower)) return setFileErr(`${f.name} is a formatted document. Export it as plain text (.txt) or paste the text instead.`);
    if (!lower.endsWith('.txt')) return setFileErr('Only plain-text .txt files are accepted.');
    if (f.size > 100 * 1024) return setFileErr(`File is ${(f.size / 1024).toFixed(1)}KB — the limit is 100KB.`);
    const buf = new Uint8Array(await f.arrayBuffer());
    if (buf.includes(0)) return setFileErr('This file contains binary data, not text.');
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch { return setFileErr('This file is not valid UTF-8 text.'); }
    text = text.replace(/^\uFEFF/, '');
    if (text.trim().length < 40) return setFileErr('The file has fewer than 40 characters of text.');
    if (text.length > 50000) return setFileErr(`The file has ${text.length.toLocaleString()} characters — the limit is 50,000.`);
    setResume(text);
    setFileName(f.name);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormErr(null);
    try { const u = new URL(jobUrl.trim()); if (!/^https?:$/.test(u.protocol)) throw 0; }
    catch { return setFormErr('Enter a full job posting URL starting with http:// or https://'); }
    if (!lenOk) return setFormErr(`Resume must be 40–50,000 characters (currently ${len.toLocaleString()}).`);
    try {
      const run = await create.mutateAsync({ data: { jobUrl: jobUrl.trim(), resumeText: resume, mode,
        ...(companyName.trim() ? { companyName: companyName.trim() } : {}),
        ...(companyDomain.trim() ? { companyDomain: companyDomain.trim() } : {}),
        ...(mode === 'demo' && failStep ? { demoFailureStep: failStep } : {}) } });
      qc.setQueryData(getGetRunQueryKey(run.id), run);
      qc.invalidateQueries({ queryKey: getListRunsQueryKey() });
      onCreated(run.id);
    } catch (err) { setFormErr(errMsg(err)); }
  }

  return (
    <form onSubmit={submit} className="space-y-5" data-testid="form-new-run">
      <div>
          <label htmlFor="job-url" className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Job posting URL</label>
        <input id="job-url" data-testid="input-job-url" value={jobUrl} onChange={(e) => setJobUrl(e.target.value)} placeholder="https://jobs.lever.co/…"
          className="mt-1.5 w-full rounded-md border border-input bg-card px-3 py-2 text-sm font-mono outline-none focus:ring-2 focus:ring-ring/40 transition" />
      </div>

      <CompanyFields prefix="new" name={companyName} domain={companyDomain}
        onName={setCompanyName} onDomain={setCompanyDomain} disabled={create.isPending} />

      <div>
        <div className="flex items-center justify-between">
          <label htmlFor="resume" className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Resume (plain text)</label>
          <button type="button" data-testid="button-upload" onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
            <Upload className="h-3 w-3" /> Load .txt
          </button>
          <input ref={fileRef} type="file" accept=".txt,text/plain" className="hidden" data-testid="input-file"
            onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        {fileName && (
          <div className="mt-1.5 inline-flex items-center gap-1.5 rounded border border-border bg-secondary px-2 py-0.5 text-xs">
            <FileText className="h-3 w-3" /> {fileName}
            <button type="button" onClick={() => setFileName(null)} aria-label="clear file name"><X className="h-3 w-3" /></button>
          </div>
        )}
        <textarea id="resume" data-testid="input-resume" value={resume} onChange={(e) => { setResume(e.target.value); setFileName(null); }} rows={7}
          placeholder="Paste your resume text. PDF and DOCX are not supported."
          className="mt-1.5 w-full resize-y rounded-md border border-input bg-card px-3 py-2 text-[13px] leading-relaxed outline-none focus:ring-2 focus:ring-ring/40" />
        <div className="mt-1 flex justify-between font-mono text-[10px] text-muted-foreground">
          <span>40 – 50,000 chars · .txt up to 100KB</span>
          <span className={len === 0 ? '' : lenOk ? 'text-[hsl(158_45%_30%)]' : 'text-destructive'} data-testid="text-resume-length">{len.toLocaleString()}</span>
        </div>
        {fileErr && <p className="mt-1.5 flex gap-1.5 text-xs text-destructive" data-testid="text-file-error"><AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" />{fileErr}</p>}
        <p className="mt-2 text-xs text-muted-foreground">Resume text is saved for retries. Signed-in history is private to your account. Anonymous demo history stays private to this browser session; clearing cookies removes access to those demo runs.</p>
      </div>

      <div>
        <label className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Mode</label>
        <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-lg bg-secondary p-1">
          {(['demo', 'live'] as const).map((m) => (
            <button key={m} type="button" data-testid={`button-mode-${m}`} disabled={m === 'live' && !providers?.canLive} onClick={() => setMode(m)}
              className={`rounded-md py-1.5 text-sm transition-all ${mode === m ? 'bg-card shadow-sm text-foreground font-medium' : 'text-muted-foreground hover:text-foreground'}`}>
              {m === 'demo' ? 'Demo' : 'Live'}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
          {mode === 'demo'
            ? 'Every provider is simulated. No network calls, no real Gmail draft — the draft shown is a mock.'
            : `Fetches the job page and queries Hunter. Choose a returned recruiter before Claude generates outreach. ${providers?.isOwner ? 'Uses your owner-only workspace services.' : 'Uses only your personal connections, never the owner’s accounts or credits.'} Review the recipient and email before saving a draft. Nothing is ever sent.`}
        </p>
        {!providers?.canLive && <p className="mt-2 text-xs text-muted-foreground">{providers?.isOwner ? 'One of your workspace services is unavailable. Open Connections to review its status.' : 'Live mode is reserved for the verified owner in this release. Everyone can try Demo without connecting any services.'}</p>}
      </div>

      {mode === 'demo' && (
        <div>
          <label className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Intentional failure (optional)</label>
          <div className="mt-1.5 flex flex-wrap gap-1">
            <button type="button" data-testid="button-fail-none" onClick={() => setFailStep(null)}
              className={`rounded border px-2 py-1 text-xs transition ${failStep === null ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:border-foreground/40'}`}>None</button>
            {STEP_NAMES.map((n, i) => (
              <button key={n} type="button" title={n} data-testid={`button-fail-${i + 1}`} onClick={() => setFailStep(i + 1)}
                className={`rounded border px-2 py-1 font-mono text-xs transition ${failStep === i + 1 ? 'border-destructive bg-destructive text-destructive-foreground' : 'border-border hover:border-destructive/50'}`}>S{i + 1}</button>
            ))}
          </div>
          {failStep && <p className="mt-1.5 text-xs text-muted-foreground">Step {failStep} will fail; later steps get skipped. Retrying clears this.</p>}
        </div>
      )}

      {formErr && <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive" data-testid="text-create-error">{formErr}</div>}

      <button type="submit" disabled={create.isPending} data-testid="button-start-run"
        className="group inline-flex w-full items-center justify-center gap-2 rounded-md bg-primary py-2.5 text-sm font-medium text-primary-foreground transition hover:bg-primary/90 disabled:opacity-60">
        {create.isPending ? 'Starting…' : `Start ${mode} run`}
        <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
      </button>
    </form>
  );
}
