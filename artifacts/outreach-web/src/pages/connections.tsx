import { useEffect, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { ArrowLeft, Check, CircleSlash, Lock, Mail, RefreshCw } from 'lucide-react';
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

type KeyProvider = 'hunter' | 'anthropic';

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

function KeyCard({
  provider,
  index,
  title,
  blurb,
  connected,
}: {
  provider: KeyProvider;
  index: string;
  title: string;
  blurb: string;
  connected: boolean;
}) {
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
      await save.mutateAsync({ provider, data: { apiKey } });
      setKey('');
      await refresh();
      toast({ title: `${title} key saved`, description: 'Stored for your account only.' });
    } catch (err) {
      setKey('');
      setError(errMsg(err));
    }
  }

  async function onDisconnect() {
    setError(null);
    try {
      await disconnect.mutateAsync({ provider });
      await refresh();
      toast({ title: `${title} disconnected` });
    } catch (err) {
      setError(errMsg(err));
    }
  }

  return (
    <section className="rise rounded-xl border border-card-border bg-card p-5 sm:p-6" data-testid={`card-${provider}`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <span className="font-mono text-[11px] text-muted-foreground">{index}</span>
          <h2 className="font-serif text-xl font-semibold">{title}</h2>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">{blurb}</p>
        </div>
        <span data-testid={`status-${provider}`}>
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
          placeholder={connected ? 'Paste a new key to replace the saved one' : 'Paste your API key'}
          className="h-10 flex-1 rounded-md border border-input bg-background px-3 font-mono text-sm outline-none focus:ring-2 focus:ring-ring/40"
          data-testid={`input-${provider}-key`}
        />
        <button
          type="submit"
          disabled={save.isPending || !key.trim()}
          className="h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover-elevate disabled:opacity-50"
          data-testid={`button-save-${provider}`}
        >
          {save.isPending ? 'Saving' : connected ? 'Replace key' : 'Save key'}
        </button>
        {connected && (
          <button
            type="button"
            onClick={onDisconnect}
            disabled={disconnect.isPending}
            className="h-10 rounded-md border border-border px-4 text-sm text-destructive hover-elevate disabled:opacity-50"
            data-testid={`button-disconnect-${provider}`}
          >
            {disconnect.isPending ? 'Removing' : 'Disconnect'}
          </button>
        )}
      </form>
      <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Lock className="h-3 w-3" /> Saved keys are never shown again.
      </p>
      {error && (
        <p className="mt-2 text-sm text-destructive" data-testid={`error-${provider}`}>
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
          <h2 className="font-serif text-xl font-semibold">Gmail drafts</h2>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            Glasshouse only creates drafts in your mailbox. Nothing is sent without you opening Gmail and pressing send.
          </p>
        </div>
        <span data-testid="status-gmail">
          {oauthReady || connected ? (
            <StatusPill on={connected} />
          ) : (
            <StatusPill on={false} label="Unavailable" />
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
          Public Gmail connections are unavailable in this release. You can use Demo mode without connecting Gmail. Your account will never use the owner's mailbox.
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

  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
      <Link href="/user-portal" className="mb-8 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground" data-testid="link-back">
        <ArrowLeft className="h-4 w-4" /> Back to workbench
      </Link>
      <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-accent">Connections</p>
      <h1 className="mt-2 font-serif text-4xl font-semibold tracking-tight">Your connections.</h1>
      <p className="mt-3 max-w-xl text-muted-foreground">
        Live mode is owner-only in this release. Other visitors can use Demo without adding keys or connecting Gmail. The owner's services are never shared.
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
        ) : data.isOwner ? (
          <section className="rise rounded-xl border border-card-border bg-card p-6" data-testid="card-owner">
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-accent">Workspace owner</p>
            <h2 className="mt-1 font-serif text-2xl font-semibold">Workspace credentials are in use.</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              As the owner, your live runs use the workspace's own Hunter, Claude, and Gmail credentials. They are reserved to you and never shared with other accounts, so there is nothing to configure here.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <StatusPill on={data.hunter} label={`Hunter ${data.hunter ? 'ready' : 'missing'}`} />
              <StatusPill on={data.llm} label={`Claude ${data.llm ? 'ready' : 'missing'}`} />
              <StatusPill on={data.gmail} label={`Gmail ${data.gmail ? 'ready' : 'missing'}`} />
            </div>
          </section>
        ) : (
          <div className="space-y-4">
            <div className="rounded-lg border border-border bg-sidebar px-4 py-3 text-sm" data-testid="status-can-live">
              {data.canLive
                ? 'All three services are connected. Live runs are available.'
                : 'Live runs need all three of your own services. Workspace credentials are never used for personal accounts.'}
            </div>
            <KeyCard provider="hunter" index="01" title="Hunter" blurb="Finds recruiter contacts for the job posting, using your Hunter.io quota." connected={data.hunter} />
            <KeyCard provider="anthropic" index="02" title="Claude" blurb="Writes the outreach drafts with your own Anthropic API key." connected={data.llm} />
            <GmailCard connected={data.gmail} oauthReady={!!data.gmailOAuthReady} email={data.gmailEmail} />
          </div>
        )}
      </div>
    </main>
  );
}
