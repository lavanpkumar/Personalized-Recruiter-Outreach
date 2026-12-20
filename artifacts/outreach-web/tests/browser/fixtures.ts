import { test as base, expect, type Route } from '@playwright/test';
import type { DraftApproval, Run, RunEvent, RunInput, Providers } from '@workspace/api-client-react';

export const RESUME = 'Zoë García — Software engineer\nBuilt reliable TypeScript services, React interfaces, and résumé tools for global teams.';
export const JOB_URL = 'https://jobs.example.test/engineer';
export const SUBJECT = 'Software engineer — Zoë García';
export const BODY = 'Hi Alex,\n\nMy TypeScript and React experience fits this role.\n\nThanks,\nZoë';
export const TIMESTAMP = '2026-11-12T10:00:00.000Z';
export const FAILURE_MESSAGE = `Intentional demo failure: ${'recruiter_lookup_'.repeat(16)}\nNo provider was contacted.`;
const NAMES = ['Ingest link & resume', 'Scrape job details', 'Find role-specific recruiters', 'Generate outreach with Gemini', 'Prepare Gmail draft'];

export function makeRun(id: string, status: Run['status'] = 'completed', input: Partial<RunInput> = {}, retryOf: string | null = null): Run {
  const failedStep = input.demoFailureStep ?? 3;
  const event = (eventId: number, type: RunEvent['type'], step: number, message: string): RunEvent => ({
    runId: id, eventId, type, step, timestamp: TIMESTAMP, message,
  });
  return {
    id, status, retryOf, mode: input.mode ?? 'demo', jobUrl: input.jobUrl ?? JOB_URL,
    createdAt: TIMESTAMP, updatedAt: TIMESTAMP,
    steps: NAMES.map((name, index) => {
      const step = index + 1;
      return {
        step, name, startedAt: TIMESTAMP, durationMs: 125,
        status: status === 'running' ? (step === 1 ? 'running' : 'waiting')
          : status === 'failed' ? (step < failedStep ? 'completed' : step === failedStep ? 'failed' : 'skipped') : 'completed',
        ...(status === 'failed' && step === failedStep ? { error: FAILURE_MESSAGE } : {}),
        output: step >= 4 ? { subject: SUBJECT, body: BODY, simulated: true, draftCreated: false }
          : { simulated: true, source: 'browser fixture' },
      };
    }),
    events: status === 'running' ? [event(1, 'run_created', 0, 'Run created')]
      : status === 'failed' ? [
        event(1, 'run_created', 0, 'Run created'),
        { ...event(2, 'step_failed', failedStep, FAILURE_MESSAGE), durationMs: 125, errorCode: 'DEMO_FAILURE' },
        event(3, 'step_skipped', failedStep + 1, 'Earlier step failed'),
        event(4, 'run_failed', 0, 'Run failed'),
      ] : [
        event(1, 'run_created', 0, 'Run created'),
        { ...event(2, 'step_completed', 4, 'Email generated (simulated)'), durationMs: 125 },
        event(3, 'run_completed', 0, 'Run completed'),
      ],
  };
}

export class MockApi {
  runs = new Map<string, Run>();
  creates: RunInput[] = [];
  retries: string[] = [];
  streamUrls: string[] = [];
  detailReads: string[] = [];
  unexpected: string[] = [];
  createStatus: Run['status'] = 'completed';
  streamMode: 'complete' | 'disconnect' = 'complete';
  retryError: string | null = null;
  approvals: DraftApproval[] = [];
  approvalError: string | null = null;
  selections: { contactId: string }[] = [];
  providers: Providers = { recruiterSearch: true, llm: false, gmail: false, canLive: false, signedIn: false };

  async handle(route: Route) {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (method === 'GET' && path === '/api/session') return json({ csrfToken: 'browser-test-token' });
    if (method === 'GET' && path === '/api/healthz') return json({ status: 'ok' });
    if (method === 'GET' && path === '/api/providers') return json(this.providers);
    if (method === 'GET' && path === '/api/runs') return json([...this.runs.values()]);
    if (method === 'POST') {
      expect(request.headers()['x-csrf-token']).toBe('browser-test-token');
      const selection = path.match(/^\/api\/runs\/([^/]+)\/recruiter$/);
      if (selection) {
        const input = request.postDataJSON() as { contactId: string };
        this.selections.push(input);
        const run = this.runs.get(selection[1]!)!;
        const contact = run.recruiterContacts?.find(c => c.id === input.contactId);
        if (!contact) return json({ error: 'Choose a returned contact.' }, 400);
        run.selectedRecruiter = contact;
        run.steps[3] = { ...run.steps[3]!, status: 'completed',
          output: { to: contact.email, subject: SUBJECT, body: `Hi ${contact.name},\n\n${BODY}`, simulated: run.mode === 'demo' } };
        if (run.mode === 'live') {
          run.steps[4] = { ...run.steps[4]!, status: 'waiting', startedAt: null,
            output: { ...run.steps[3].output, approvalRequired: true } };
        } else {
          run.status = 'completed';
          run.steps[4] = { ...run.steps[4]!, status: 'completed', output: { ...run.steps[3].output, draftCreated: false, simulated: true } };
        }
        return json(run, 202);
      }
      const draft = path.match(/^\/api\/runs\/([^/]+)\/draft$/);
      if (draft) {
        const approval = request.postDataJSON() as DraftApproval;
        this.approvals.push(approval);
        if (this.approvalError) return json({ error: this.approvalError }, 400);
        const run = this.runs.get(draft[1]!)!;
        run.status = 'completed';
        run.steps[4] = { ...run.steps[4]!, status: 'completed', startedAt: TIMESTAMP,
          output: { to: approval.to, subject: approval.subject, body: approval.body, draftCreated: true } };
        return json(run, 202);
      }
      if (path === '/api/runs') {
        const input = request.postDataJSON() as RunInput;
        this.creates.push(input);
        const run = makeRun(`created-${this.creates.length}`, input.demoFailureStep ? 'failed' : this.createStatus, input);
        this.runs.set(run.id, run);
        return json(run, 201);
      }
      const match = path.match(/^\/api\/runs\/([^/]+)\/retry$/);
      if (match) {
        const id = match[1]!;
        this.retries.push(id);
        if (this.retryError) return json({ error: this.retryError }, 503);
        const parent = this.runs.get(id)!;
        const run = makeRun(`retry-${this.retries.length}`, 'completed', { jobUrl: parent.jobUrl, mode: parent.mode }, id);
        this.runs.set(run.id, run);
        return json(run, 201);
      }
    }
    const match = path.match(/^\/api\/runs\/([^/]+)(\/events)?$/);
    if (method === 'GET' && match) {
      const id = match[1]!;
      const run = this.runs.get(id);
      if (!run) return json({ error: 'Run not found' }, 404);
      if (!match[2]) {
        this.detailReads.push(id);
        return json(run);
      }
      this.streamUrls.push(request.url());
      if (run.steps[4]?.output?.approvalRequired || (run.recruiterContacts?.length && !run.selectedRecruiter)) {
        return route.fulfill({ contentType: 'text/event-stream', body: ': awaiting approval\n\n' });
      }
      if (this.streamMode === 'disconnect') return route.abort('failed');
      const completed = makeRun(id, 'completed', { jobUrl: run.jobUrl, mode: run.mode }, run.retryOf);
      this.runs.set(id, completed);
      const event = completed.events.at(-1)!;
      // Native EventSource consumes a real SSE wire response, not a hook mock.
      return route.fulfill({
        contentType: 'text/event-stream',
        body: `id: ${event.eventId}\nevent: pipeline\ndata: ${JSON.stringify(event)}\n\n`,
      });
    }
    this.unexpected.push(`${method} ${path}`);
    return route.abort('blockedbyclient');
  }
}

export const test = base.extend<{ api: MockApi }>({
  api: [async ({ context, baseURL }, use) => {
    const api = new MockApi();
    const origin = new URL(baseURL!).origin;
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      // Test-only replacement of the SDK's Vite module. Keep the application and
      // real authentication unchanged, and never load Clerk from the network.
      // This suite tests outreach with a deterministic signed-out shell; mocked
      // provider capabilities explicitly control any simulated Live interaction.
      if (url.origin === origin && url.pathname.endsWith('/@clerk_react.js')) {
        return route.fulfill({ contentType: 'application/javascript', body: `
          const clerk = {
            addListener(listener) { listener({ user: null }); return () => {}; },
            signOut() { return Promise.resolve(); }
          };
          export const ClerkProvider = ({ children }) => children;
          export const Show = ({ when, children }) => when === 'signed-out' ? children : null;
          export const useClerk = () => clerk;
          export const useUser = () => ({ user: null, isLoaded: true, isSignedIn: false });
          export const SignIn = () => null;
          export const SignUp = () => null;
        ` });
      }
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return api.handle(route);
      // Nothing can reach provider endpoints, even if application code regresses.
      if (url.origin !== origin) {
        // The page's optional Google font stylesheet is not relevant to the tests.
        if (!['fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname)) api.unexpected.push(url.origin);
        return route.abort('blockedbyclient');
      }
      return route.continue();
    });
    await use(api);
    expect(api.unexpected, 'Unexpected API/provider traffic must not reach a real server').toEqual([]);
  }, { auto: true }],
});

export { expect } from '@playwright/test';
