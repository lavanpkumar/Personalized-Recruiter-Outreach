import { Show, useClerk, useUser } from '@clerk/react';
import { Link, useLocation } from 'wouter';
import { KeyRound, LogIn, LogOut } from 'lucide-react';
import { useGetConnections } from '@workspace/api-client-react';

const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');

function AccountStatus() {
  const { user } = useUser();
  const { data, isLoading } = useGetConnections();
  const label = isLoading
    ? 'Checking account'
    : data?.isOwner
      ? 'Workspace owner'
      : 'Personal account';
  const name =
    user?.primaryEmailAddress?.emailAddress ?? user?.fullName ?? 'Signed in';
  return (
    <span className="flex min-w-0 items-center gap-2" data-testid="status-account">
      <span
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${data?.isOwner ? 'bg-accent' : 'bg-[hsl(var(--chart-3))]'}`}
      />
      <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">
        {label}
      </span>
      <span className="truncate text-xs text-foreground/80" data-testid="text-account-email">
        {name}
      </span>
    </span>
  );
}

export function AccountStrip() {
  const { signOut } = useClerk();
  const [location] = useLocation();
  const linkCls =
    'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium hover-elevate';
  return (
    <div className="border-b border-border bg-sidebar/80 backdrop-blur" data-testid="strip-account">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2 sm:px-6">
        <Show when="signed-in">
          <AccountStatus />
          <div className="flex shrink-0 items-center gap-1">
            {location !== '/connections' ? (
              <Link href="/connections" className={linkCls} data-testid="link-connections">
                <KeyRound className="h-3.5 w-3.5" /> Connections
              </Link>
            ) : (
              <Link href="/user-portal" className={linkCls} data-testid="link-workbench">
                Workbench
              </Link>
            )}
            <button
              type="button"
              className={`${linkCls} text-muted-foreground`}
              onClick={() => signOut({ redirectUrl: basePath || '/' })}
              data-testid="button-sign-out"
            >
              <LogOut className="h-3.5 w-3.5" /> Sign out
            </button>
          </div>
        </Show>
        <Show when="signed-out">
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground" data-testid="status-account">
            Demo mode &middot; not signed in
          </span>
          <Link
            href="/sign-in"
            className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover-elevate"
            data-testid="link-sign-in"
          >
            <LogIn className="h-3.5 w-3.5" /> Sign in for live runs
          </Link>
        </Show>
      </div>
    </div>
  );
}
