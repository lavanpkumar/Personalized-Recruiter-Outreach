import { useEffect, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { ArrowLeft, Check, CircleSlash, ExternalLink, Lock, Mail, RefreshCw, Sparkles } from 'lucide-react';
import {
  getGetConnectionsQueryKey,
  getGetProvidersQueryKey,
  useDisconnectService,
  useGetConnections,
  useSaveConnection,
  useStartGmailConnection,
} from '@workspace/api-client-react';
import { errMsg } from '@/lib/run-utils';
import { useToast } from '@/hooks/use-toast';

function StatusPill({ on, label }: { on: boolean; label?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em] ${
        on
          ? 'border-[hsl(var(--chart-3)/0.35)] bg-[hsl(var(--chart-3)/0.08)] text-[hsl(var(--chart-3))]'
          : 'border-border bg-muted text-muted-foreground'
      }`}
    >
      {on ? <Check className="h-3 w-3" /> : <CircleSlash className="h-3 w-3" />}
      {label ?? (on ? 'Connected' : 'Not connected')}
    </span>
  );
}

function useRefreshConnections() {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: getGetConnectionsQueryKey() }),
      qc.invalidateQueries({ queryKey: getGetProvidersQueryKey() }),
    ]);
}

function GeminiKeyCard({ connected }: { connected: boolean }) {
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useSaveConnection();
  const disconnect = useDisconnectService();
  const refresh = useRefreshConnections();
  const { toast } = useToast();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const apiKey = key.trim();
    if (apiKey.length < 10) {
      setError('That key looks too short.');
      return;
    }
    try {
      await save.mutateAsync({ provider: 'gemini', data: { apiKey } });
      setKey('');
      await refresh();
      toast({ title: 'Google Gemini key saved', description: 'Stored encrypted for your workspace.' });
    } catch (err) {
      setKey('');
      setError(errMsg(err));
    }
  }

  async function onDisconnect() {
    setError(null);
    try {
      await disconnect.mutateAsync({ provider: 'gemini' });
      await refresh();
      toast({ title: 'Google Gemini key removed' });
    } catch (err) {
      setError(errMsg(err));
    }
  }

  return (
    <section className="rise rounded-xl border border-card-border bg-card p-5 sm:p-6" data-testid="card-gemini">
      <div className="flex items-start justify-between gap-4">
        <div>
          <span className="font-mono text-[11px] text-muted-foreground">02</span>
          <h2 className="font-serif text-xl font-semibold">Google Gemini (Free Tier)</h2>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            Powers job summaries, resume-to-role matching, email generation, and Google Search grounded recruiter research. Get a free API key from{' '}
            <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent underline">
              Google AI Studio <ExternalLink className="h-3 w-3" />
            </a>.
          </p>
        </div>
        <span data-testid="status-gemini">
          <StatusPill on={connected} />
        </span>
      </div>
      <form onSubmit={onSubmit} className="mt-5 flex flex-col gap-2 sm:flex-row">
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={connected ? 'Paste a new Gemini key to replace the saved one' : 'Paste your Google Gemini API key'}
          className="h-10 flex-1 rounded-md border border-input bg-background px-3 font-mono text-sm outline-none focus:ring-2 focus:ring-ring/40"
          data-testid="input-gemini-key"
        />
        <button
          type="submit"
          disabled={save.isPending || !key.trim()}
          className="h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover-elevate disabled:opacity-50"
          data-testid="button-save-gemini"
        >
          {save.isPending ? 'Saving' : connected ? 'Replace key' : 'Save key'}
        </button>
        {connected && (
          <button
            type="button"
            onClick={onDisconnect}
            disabled={disconnect.isPending}
            className="h-10 rounded-md border border-border px-4 text-sm text-destructive hover-elevate disabled:opacity-50"
            data-testid="button-disconnect-gemini"
          >
            {disconnect.isPending ? 'Removing' : 'Disconnect'}
          </button>
        )}
      </form>
      <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Lock className="h-3 w-3" /> Saved keys are AES-256-GCM encrypted and never shown again. You can also set <code className="font-mono">GEMINI_API_KEY</code> in <code className="font-mono">.env</code>.
      </p>
      {error && (
        <p className="mt-2 text-sm text-destructive" data-testid="error-gemini">
          {error}
        </p>
      )}
    </section>
  );
}

function GmailCard({
  connected,
  oauthReady,
  email,
}: {
  connected: boolean;
  oauthReady: boolean;
  email?: string | null;
}) {
  const start = useStartGmailConnection();
  const disconnect = useDisconnectService();
  const refresh = useRefreshConnections();
  const [error, setError] = useState<string | null>(null);

  async function onConnect() {
    setError(null);
    try {
      const { url } = await start.mutateAsync();
      window.location.assign(url);
    } catch (err) {
      setError(errMsg(err));
    }
  }
  async function onDisconnect() {
    setError(null);
    try {
      await disconnect.mutateAsync({ provider: 'gmail' });
      await refresh();
    } catch (err) {
      setError(errMsg(err));
    }
  }

  return (
    <section className="rise rounded-xl border border-card-border bg-card p-5 sm:p-6" data-testid="card-gmail">
      <div className="flex items-start justify-between gap-4">
        <div>
          <span className="font-mono text-[11px] text-muted-foreground">03</span>
          <h2 className="font-serif text-xl font-semibold">Gmail Drafts (Optional)</h2>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            Glasshouse only creates drafts — nothing is ever sent automatically. Even without Google OAuth configured, Live mode still works completely and opens your reviewed email in Gmail Compose or copies it to your clipboard.
          </p>
        </div>
        <span data-testid="status-gmail">
          {connected ? (
            <StatusPill on={true} label="Connected" />
          ) : oauthReady ? (
            <StatusPill on={false} label="Optional" />
          ) : (
            <StatusPill on={false} label="Compose mode" />
          )}
        </span>
      </div>
      {connected && email && (
        <p className="mt-4 flex items-center gap-2 font-mono text-sm" data-testid="text-gmail-email">
          <Mail className="h-4 w-4 text-accent" /> {email}
        </p>
      )}
      {!oauthReady && !connected ? (
        <div className="mt-5 rounded-md border border-dashed border-border bg-muted/50 p-4 text-sm text-muted-foreground" data-testid="text-gmail-unavailable">
          Google OAuth is not configured in <code className="font-mono">.env</code>. You can still run Live mode — Step 5 gives you a 1-click <strong>Open in Gmail Compose</strong> link and copy button.
        </div>
      ) : (
        <div className="mt-5 flex flex-wrap gap-2">
          {oauthReady && (
            <button
              type="button"
              onClick={onConnect}
              disabled={start.isPending}
              className="h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover-elevate disabled:opacity-50"
              data-testid="button-connect-gmail"
            >
              {start.isPending ? 'Opening Google' : connected ? 'Reconnect Gmail' : 'Connect Gmail'}
            </button>
          )}
          {connected && (
            <button
              type="button"
              onClick={onDisconnect}
              disabled={disconnect.isPending}
              className="h-10 rounded-md border border-border px-4 text-sm text-destructive hover-elevate disabled:opacity-50"
              data-testid="button-disconnect-gmail"
            >
              {disconnect.isPending ? 'Removing' : 'Disconnect'}
            </button>
          )}
        </div>
      )}
      {error && <p className="mt-2 text-sm text-destructive" data-testid="error-gmail">{error}</p>}
    </section>
  );
}

function GmailResultBanner() {
  const [result, setResult] = useState<'connected' | 'error' | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const g = params.get('gmail');
    if (g === 'connected' || g === 'error') {
      setResult(g);
      params.delete('gmail');
      const qs = params.toString();
      window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''));
    }
  }, []);
  if (!result) return null;
  return (
    <div
      className={`rise mb-6 rounded-lg border px-4 py-3 text-sm ${
        result === 'connected'
          ? 'border-[hsl(var(--chart-3)/0.35)] bg-[hsl(var(--chart-3)/0.08)]'
          : 'border-destructive/30 bg-destructive/5 text-destructive'
      }`}
      data-testid="status-gmail-result"
    >
      {result === 'connected'
        ? 'Gmail connected. Drafts from live runs will land in your mailbox.'
        : 'Gmail could not be connected. Nothing was saved; try again.'}
    </div>
  );
}

export default function Connections() {
  const { data, isLoading, isError, error, refetch } = useGetConnections();
  const isManagedOwner = Boolean(data?.isOwner && data?.authEnabled);

  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
      <Link href={data?.authEnabled ? '/user-portal' : '/'} className="mb-8 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground" data-testid="link-back">
        <ArrowLeft className="h-4 w-4" /> Back to workbench
      </Link>
      <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-accent">Connections</p>
      <h1 className="mt-2 font-serif text-4xl font-semibold tracking-tight">Your connections.</h1>
      <p className="mt-3 max-w-xl text-muted-foreground">
        Recruiter discovery is built-in and free. Add a free Google Gemini API key to unlock Live mode — Gmail OAuth is completely optional.
      </p>
      <div className="mt-10">
        <GmailResultBanner />
        {isLoading ? (
          <div className="space-y-4" data-testid="loading-connections">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-40 animate-pulse rounded-xl border border-card-border bg-muted/60" />
            ))}
          </div>
        ) : isError || !data ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6" data-testid="error-connections">
            <p className="font-medium text-destructive">Could not load connection status.</p>
            <p className="mt-1 text-sm text-muted-foreground">{errMsg(error)}</p>
            <button type="button" onClick={() => refetch()} className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm hover-elevate" data-testid="button-retry">
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </button>
          </div>
        ) : isManagedOwner ? (
          <section className="rise rounded-xl border border-card-border bg-card p-6" data-testid="card-owner">
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-accent">Workspace owner</p>
            <h2 className="mt-1 font-serif text-2xl font-semibold">Server environment credentials are in use.</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Your live runs use the server's configured Google Gemini key and optional Gmail OAuth settings. They are reserved to you and never shared with other accounts.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <StatusPill on={data.recruiterSearch} label="Recruiter Finder free" />
              <StatusPill on={data.llm} label={`Gemini ${data.llm ? 'ready' : 'missing'}`} />
              <StatusPill on={data.gmail} label={`Gmail ${data.gmail ? 'ready' : 'compose mode'}`} />
            </div>
          </section>
        ) : (
          <div className="space-y-4">
            <div className="rounded-lg border border-border bg-sidebar px-4 py-3 text-sm" data-testid="status-can-live">
              {data.canLive
                ? 'Google Gemini is connected and free Recruiter Finder is ready. Live runs are enabled.'
                : 'Add a free Google Gemini API key below (or set GEMINI_API_KEY in .env) to enable Live runs.'}
            </div>
            <section className="rise rounded-xl border border-card-border bg-card p-5 sm:p-6" data-testid="card-recruiter-finder">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <span className="font-mono text-[11px] text-muted-foreground">01</span>
                  <h2 className="font-serif text-xl font-semibold flex items-center gap-2">
                    Role-Specific Recruiter Finder <Sparkles className="h-4 w-4 text-accent" />
                  </h2>
                  <p className="mt-1 max-w-md text-sm text-muted-foreground">
                    100% free, no Hunter.io key required. Combines direct job-page contact parsing, LinkedIn hiring &amp; new-hire recruiter post signals via Google Search grounding, public web fallback, and MX-checked corporate email patterns.
                  </p>
                </div>
                <StatusPill on={true} label="Built-in · Free" />
              </div>
            </section>
            <GeminiKeyCard connected={data.llm} />
            <GmailCard connected={data.gmail} oauthReady={!!data.gmailOAuthReady} email={data.gmailEmail} />
          </div>
        )}
      </div>
    </main>
  );
}
