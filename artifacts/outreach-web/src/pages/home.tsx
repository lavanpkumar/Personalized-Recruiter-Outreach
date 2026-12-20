import { useCallback, useState } from 'react';
import { useSearch, useLocation } from 'wouter';
import { useListRuns, useGetRun, getGetRunQueryKey, useGetProviders, useHealthCheck } from '@workspace/api-client-react';
import { Plus, Eye, RefreshCw, Trash2 } from 'lucide-react';
import { NewRunForm } from '@/components/new-run-form';
import { RunDetail } from '@/components/run-detail';
import { useRunStream } from '@/hooks/use-run-stream';
import { dotTone, errMsg, fmtTime, hostOf } from '@/lib/run-utils';
import { DeleteHistoryDialog } from '@/components/delete-history-dialog';
import { useDeleteHistory } from '@/hooks/use-delete-history';

function Skel({ className }: { className: string }) {
  return <div className={`animate-pulse rounded bg-secondary ${className}`} />;
}

export default function Home() {
  const search = useSearch();
  const [currentPath, navigate] = useLocation();
  const runId = new URLSearchParams(search).get('run') ?? '';
  const select = useCallback((id: string | null) => navigate(id ? `${currentPath}?run=${id}` : currentPath), [navigate, currentPath]);
  const [composing, setComposing] = useState(false);

  const runs = useListRuns({ query: { refetchInterval: 3000 } });
  const detail = useGetRun(runId, { query: { enabled: !!runId, queryKey: getGetRunQueryKey(runId) } });
  const providers = useGetProviders({ query: { refetchInterval: 30000 } });
  const health = useHealthCheck();
  const stream = useRunStream(detail.data);
  const showForm = composing || !runId;
  const deletion = useDeleteHistory(runId, () => { setComposing(false); select(null); });

  const list = [...(runs.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const hasActive = list.some(r => r.status === 'waiting' || r.status === 'running') || detail.data?.status === 'waiting' || detail.data?.status === 'running';

  return (
    <div className="min-h-[100dvh] md:grid md:grid-cols-[300px_1fr]">
      <aside className="border-b border-sidebar-border bg-sidebar md:sticky md:top-0 md:h-[100dvh] md:border-b-0 md:border-r flex flex-col">
        <div className="px-5 pt-6 pb-4">
          <div className="flex items-center gap-2">
            <Eye className="h-4 w-4 text-accent" />
            <span className="font-serif text-xl">Glasshouse</span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Outreach you can see through. Nothing sends behind your back.</p>
        </div>
        <div className="px-5 pb-3 flex flex-wrap gap-1.5 font-mono text-[10px]" data-testid="status-providers">
          <span className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5">
            <span className={`h-1.5 w-1.5 rounded-full ${health.isError ? 'bg-destructive' : health.data ? 'bg-[hsl(158_40%_36%)]' : 'bg-muted-foreground/40'}`} />
            api {health.isError ? 'down' : health.data?.status ?? '…'}
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5" title="Built-in free job-specific recruiter finder">
            <span className={`h-1.5 w-1.5 rounded-full ${providers.data?.recruiterSearch ? 'bg-[hsl(158_40%_36%)]' : 'border border-muted-foreground/60'}`} />
            search {providers.data ? (providers.data.recruiterSearch ? 'free' : 'off') : '…'}
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5" title={providers.data?.llm ? 'Google Gemini API configured' : 'Add a free GEMINI_API_KEY in .env or Connections'}>
            <span className={`h-1.5 w-1.5 rounded-full ${providers.data?.llm ? 'bg-[hsl(158_40%_36%)]' : 'border border-muted-foreground/60'}`} />
            gemini {providers.data ? (providers.data.llm ? 'on' : 'off') : '…'}
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5" title={providers.data?.gmail ? 'Gmail OAuth connected for direct drafts' : 'Optional — without Gmail OAuth you can still copy or open Gmail Compose'}>
            <span className={`h-1.5 w-1.5 rounded-full ${providers.data?.gmail ? 'bg-[hsl(158_40%_36%)]' : 'border border-muted-foreground/60'}`} />
            gmail {providers.data ? (providers.data.gmail ? 'on' : 'compose') : '…'}
          </span>
        </div>
        <div className="px-3 pb-2">
          <button onClick={() => setComposing(true)} data-testid="button-new-run"
            className="flex w-full items-center gap-2 rounded-md border border-dashed border-foreground/25 px-3 py-2 text-sm transition hover:border-accent hover:text-accent">
            <Plus className="h-4 w-4" /> New run
          </button>
        </div>
        <div className="px-5 pt-2 pb-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">History</span>
            <button onClick={() => deletion.open({ kind: 'all' })} disabled={deletion.pending || hasActive || runs.isLoading || runs.isError || (!list.length && !detail.data)}
              className="text-xs text-destructive underline disabled:opacity-40 disabled:cursor-not-allowed" data-testid="button-delete-all">Delete all history</button>
          </div>
          {hasActive && <p className="mt-1 text-[11px] text-muted-foreground">Wait for active runs to finish before deleting all history.</p>}
          <p className="mt-1 text-[11px] text-muted-foreground">Private to this browser. Clearing cookies removes access, not saved data. Use deletion to remove saved resumes.</p>
          {deletion.notice && <p role="status" className="mt-2 text-xs text-accent">{deletion.notice}</p>}
        </div>
        <nav className="flex-1 overflow-y-auto px-2 pb-4 max-h-72 md:max-h-none" data-testid="list-runs">
          {runs.isLoading && <div className="space-y-2 p-2"><Skel className="h-10" /><Skel className="h-10" /><Skel className="h-10" /></div>}
          {runs.isError && (
            <div className="m-2 rounded border border-destructive/30 p-3 text-xs text-destructive">
              {errMsg(runs.error)}
              <button onClick={() => runs.refetch()} className="mt-2 flex items-center gap-1 underline" data-testid="button-retry-list"><RefreshCw className="h-3 w-3" /> Retry</button>
            </div>
          )}
          {runs.data && list.length === 0 && <p className="px-3 py-4 text-xs text-muted-foreground">No runs yet. Your first run will be kept here, even after a refresh.</p>}
          {list.map((r) => (
            <div key={r.id} className={`flex items-center rounded-md ${r.id === runId && !composing ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent/60'}`}>
            <button onClick={() => { setComposing(false); select(r.id); }} data-testid={`row-run-${r.id}`}
              className="group flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2 text-left transition">
              <span className={`h-2 w-2 shrink-0 rounded-full ${dotTone[r.status]} ${r.status === 'running' ? 'animate-pulse' : ''}`} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px]">{hostOf(r.jobUrl)}</span>
                <span className="block font-mono text-[10px] text-muted-foreground">{r.mode} · {r.status}{r.retryOf ? ' · retry' : ''} · {fmtTime(r.createdAt)}</span>
              </span>
            </button>
            <button onClick={() => deletion.open({ kind: 'run', run: r })} disabled={deletion.pending || r.status === 'waiting' || r.status === 'running'}
              aria-label={`Delete ${hostOf(r.jobUrl)} run from ${fmtTime(r.createdAt)}`}
              title={r.status === 'waiting' || r.status === 'running' ? 'Active runs cannot be deleted' : 'Delete saved run and resume'}
              data-testid={`button-delete-run-${r.id}`} className="p-2 text-muted-foreground hover:text-destructive disabled:opacity-30 disabled:cursor-not-allowed">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
            </div>
          ))}
        </nav>
      </aside>

      <main className="px-5 py-8 sm:px-10 sm:py-10">
        <div className="mx-auto max-w-4xl">
          {showForm ? (
            <div className="rise grid gap-10 lg:grid-cols-[1fr_260px]">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-accent">New outreach run</p>
                <h1 className="mt-2 font-serif text-4xl leading-[1.05]">Five steps. All of them visible.</h1>
                <p className="mt-3 mb-7 max-w-lg text-sm text-muted-foreground">Point at a job posting, give it your resume, and watch each step happen. Drafts are shown to you — never sent.</p>
                <NewRunForm providers={providers.data} onCreated={(id) => { setComposing(false); select(id); }} />
              </div>
              <ol className="hidden lg:block space-y-4 border-l border-border pl-5 pt-16 text-sm">
                {['Ingest link & resume', 'Scrape job details', 'Find role-specific recruiters', 'Generate outreach with Gemini', 'Prepare Gmail draft'].map((t, i) => (
                  <li key={t} className="relative"><span className="absolute -left-[25px] top-1 h-2 w-2 rounded-full bg-border" /><span className="font-mono text-[10px] text-muted-foreground">0{i + 1}</span><div>{t}</div></li>
                ))}
                {composing && runId && <li><button onClick={() => setComposing(false)} className="text-xs underline text-muted-foreground" data-testid="button-cancel-new">Back to selected run</button></li>}
              </ol>
            </div>
          ) : detail.isLoading ? (
            <div className="space-y-4"><Skel className="h-6 w-40" /><Skel className="h-9 w-3/4" /><Skel className="h-28" /><Skel className="h-48" /></div>
          ) : detail.isError ? (
            <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6">
              <p className="font-serif text-xl">Couldn't load this run.</p>
              <p className="mt-1 text-sm text-destructive">{errMsg(detail.error)}</p>
              <div className="mt-4 flex gap-3 text-sm">
                <button onClick={() => detail.refetch()} className="underline" data-testid="button-retry-detail">Try again</button>
                <button onClick={() => select(null)} className="underline" data-testid="button-clear-run">Start a new run</button>
              </div>
            </div>
          ) : detail.data ? (
            <>
              <div className="mb-3 flex justify-end">
                <button onClick={() => deletion.open({ kind: 'run', run: detail.data! })} disabled={deletion.pending || !['completed', 'failed'].includes(detail.data.status)}
                  className="flex items-center gap-1 text-xs text-destructive underline disabled:opacity-40" data-testid="button-delete-selected">
                  <Trash2 className="h-3 w-3" /> Delete saved run
                </button>
              </div>
              <RunDetail key={detail.data.id} run={detail.data} stream={stream} onSelect={(id) => { setComposing(false); select(id); }} />
            </>
          ) : null}
        </div>
      </main>
      <DeleteHistoryDialog target={deletion.target} pending={deletion.pending} error={deletion.error} onClose={deletion.close} onConfirm={() => { void deletion.confirm(); }} />
    </div>
  );
}
