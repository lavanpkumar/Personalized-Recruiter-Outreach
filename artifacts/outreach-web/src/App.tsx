import { useEffect, useRef, type ReactNode } from 'react';
import { ClerkProvider, SignIn, SignUp, Show, useClerk } from '@clerk/react';
import { publishableKeyFromHost } from '@clerk/react/internal';
import { shadcn } from '@clerk/themes';
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AccountStrip } from '@/components/account-strip';
import NotFound from '@/pages/not-found';
import Home from '@/pages/home';
import Connections from '@/pages/connections';
import {
  Redirect,
  Route,
  Switch,
  useLocation,
  Router as WouterRouter,
} from 'wouter';

const queryClient = new QueryClient();

const clerkPubKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY
  ? publishableKeyFromHost(
      window.location.hostname,
      import.meta.env.VITE_CLERK_PUBLISHABLE_KEY,
    )
  : undefined;

const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;
const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');

function stripBase(path: string): string {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || '/'
    : path;
}

const clerkAppearance = {
  theme: shadcn,
  cssLayerName: 'clerk',
  options: {
    logoPlacement: 'inside' as const,
    logoLinkUrl: basePath || '/',
    logoImageUrl: `${window.location.origin}${basePath}/logo.svg`,
  },
  variables: {
    colorPrimary: 'hsl(222 40% 22%)',
    colorForeground: 'hsl(222 32% 16%)',
    colorMutedForeground: 'hsl(222 10% 44%)',
    colorDanger: 'hsl(2 64% 46%)',
    colorBackground: 'hsl(40 40% 99%)',
    colorInput: 'hsl(40 33% 97%)',
    colorInputForeground: 'hsl(222 32% 16%)',
    colorNeutral: 'hsl(222 32% 16%)',
    fontFamily: "'Geist', system-ui, sans-serif",
    borderRadius: '0.5rem',
  },
  elements: {
    rootBox: 'w-full flex justify-center',
    cardBox:
      'bg-[hsl(40_40%_99%)] rounded-2xl w-[440px] max-w-full overflow-hidden border border-[hsl(36_18%_86%)]',
    card: '!shadow-none !border-0 !bg-transparent !rounded-none',
    footer: '!shadow-none !border-0 !bg-transparent !rounded-none',
    headerTitle: "font-['Fraunces'] text-2xl font-semibold text-[hsl(222_32%_16%)]",
    headerSubtitle: 'text-[hsl(222_10%_44%)]',
    socialButtonsBlockButtonText: 'text-[hsl(222_32%_16%)] font-medium',
    formFieldLabel: 'text-[hsl(222_32%_16%)] font-medium',
    footerActionLink: 'text-[hsl(14_62%_50%)] font-medium',
    footerActionText: 'text-[hsl(222_10%_44%)]',
    dividerText: 'text-[hsl(222_10%_44%)]',
    identityPreviewEditButton: 'text-[hsl(14_62%_50%)]',
    formFieldSuccessText: 'text-[hsl(158_38%_36%)]',
    alertText: 'text-[hsl(2_64%_46%)]',
    logoBox: 'h-12 justify-center',
    logoImage: 'h-12 w-12',
    socialButtonsBlockButton: 'border-[hsl(36_18%_86%)] bg-[hsl(40_33%_97%)]',
    formButtonPrimary: 'bg-[hsl(222_40%_22%)] text-[hsl(40_33%_97%)]',
    formFieldInput: 'border-[hsl(36_18%_82%)]',
    footerAction: 'justify-center',
    dividerLine: 'bg-[hsl(36_18%_86%)]',
    alert: 'border-[hsl(2_64%_46%/0.3)]',
    otpCodeFieldInput: 'border-[hsl(36_18%_82%)]',
    formFieldRow: 'gap-3',
    main: 'gap-5',
  },
};

function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-6 bg-background px-4 py-10">
      <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
        Glasshouse &middot; outreach you can inspect
      </p>
      {children}
    </div>
  );
}

function SignInPage() {
  return (
    <AuthShell>
      <SignIn routing="path" path={`${basePath}/sign-in`} signUpUrl={`${basePath}/sign-up`} />
    </AuthShell>
  );
}

function SignUpPage() {
  return (
    <AuthShell>
      <SignUp routing="path" path={`${basePath}/sign-up`} signInUrl={`${basePath}/sign-in`} />
    </AuthShell>
  );
}

function ClerkQueryClientCacheInvalidator() {
  const { addListener } = useClerk();
  const qc = useQueryClient();
  const prevUserIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const unsubscribe = addListener(({ user }) => {
      const userId = user?.id ?? null;
      if (
        prevUserIdRef.current !== undefined &&
        prevUserIdRef.current !== userId
      ) {
        qc.clear();
      }
      prevUserIdRef.current = userId;
    });
    return unsubscribe;
  }, [addListener, qc]);

  return null;
}

function WithStrip({ children, clerkEnabled }: { children: ReactNode; clerkEnabled: boolean }) {
  return (
    <>
      <AccountStrip clerkEnabled={clerkEnabled} />
      {children}
    </>
  );
}

function HomeRedirect() {
  return (
    <>
      <Show when="signed-in">
        <Redirect to={`/user-portal${window.location.search}`} replace />
      </Show>
      <Show when="signed-out">
        <WithStrip clerkEnabled={true}>
          <Home />
        </WithStrip>
      </Show>
    </>
  );
}

function UserPortal() {
  return (
    <>
      <Show when="signed-in">
        <WithStrip clerkEnabled={true}>
          <Home />
        </WithStrip>
      </Show>
      <Show when="signed-out">
        <Redirect to="/" replace />
      </Show>
    </>
  );
}

function ClerkConnectionsPage() {
  return (
    <>
      <Show when="signed-in">
        <WithStrip clerkEnabled={true}>
          <Connections />
        </WithStrip>
      </Show>
      <Show when="signed-out">
        <Redirect to="/sign-in" replace />
      </Show>
    </>
  );
}

function StandaloneHome() {
  return (
    <WithStrip clerkEnabled={false}>
      <Home />
    </WithStrip>
  );
}

function StandaloneConnections() {
  return (
    <WithStrip clerkEnabled={false}>
      <Connections />
    </WithStrip>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function ClerkProviderWithRoutes({ pubKey }: { pubKey: string }) {
  const [, setLocation] = useLocation();

  return (
    <ClerkProvider
      publishableKey={pubKey}
      proxyUrl={clerkProxyUrl}
      appearance={clerkAppearance}
      signInUrl={`${basePath}/sign-in`}
      signUpUrl={`${basePath}/sign-up`}
      localization={{
        signIn: {
          start: {
            title: 'Back to the workbench',
            subtitle: 'Sign in to run live outreach with your own connections',
          },
        },
        signUp: {
          start: {
            title: 'Open your workbench',
            subtitle: 'Your keys, your Gmail, every step visible',
          },
        },
      }}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <QueryClientProvider client={queryClient}>
        <ClerkQueryClientCacheInvalidator />
        <TooltipProvider>
          <RoutedErrorBoundary>
            <Switch>
              <Route path="/" component={HomeRedirect} />
              <Route path="/user-portal" component={UserPortal} />
              <Route path="/connections" component={ClerkConnectionsPage} />
              <Route path="/sign-in/*?" component={SignInPage} />
              <Route path="/sign-up/*?" component={SignUpPage} />
              <Route component={NotFound} />
            </Switch>
          </RoutedErrorBoundary>
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </ClerkProvider>
  );
}

function StandaloneRoutes() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RoutedErrorBoundary>
          <Switch>
            <Route path="/" component={StandaloneHome} />
            <Route path="/user-portal" component={StandaloneHome} />
            <Route path="/connections" component={StandaloneConnections} />
            <Route component={NotFound} />
          </Switch>
        </RoutedErrorBoundary>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function App() {
  return (
    <WouterRouter base={basePath}>
      {clerkPubKey ? <ClerkProviderWithRoutes pubKey={clerkPubKey} /> : <StandaloneRoutes />}
    </WouterRouter>
  );
}

export default App;
