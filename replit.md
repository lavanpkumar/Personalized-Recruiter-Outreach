# Recruiting Outreach

A full-stack workspace prepared for a recruiting outreach application.

## Current scope

The app accepts a job URL and resume text or a UTF-8 `.txt` file, then runs a
persisted five-step outreach pipeline with an inspectable execution diagram,
ordered event history, output previews, intentional demo failures, and retries.
Demo mode simulates every provider. Both modes pause after contact lookup so the
user can inspect and select a recruiter before generation. Live mode uses only
returned Hunter contacts, then Claude, then a separate explicit Gmail draft approval.

## Run and verify

Start the managed workflows, which supply their own `PORT` and `BASE_PATH`:

- `artifacts/outreach-web: web` — React frontend at `/`
- `artifacts/api-server: API Server` — Express backend at `/api`

Useful commands:

- `pnpm install` — install workspace dependencies
- `pnpm run typecheck` — check all shared libraries and application packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and schemas
- `curl --fail http://localhost:80/api/healthz` — backend health check through the shared proxy
- `pnpm --filter @workspace/db run push` — apply future schema changes to development only

Do not run a root-level dev command or configure duplicate workflows. Frontend and
backend requests use the shared path-based proxy; no custom Vite API proxy is needed.

## Packages

- `artifacts/outreach-web` — separate React + Vite frontend
- `artifacts/api-server` — Express 5 API and structured logging
- `lib/api-spec/openapi.yaml` — API contract for health, provider status, runs, retries and SSE event replay
- `lib/api-client-react` — generated React Query client
- `lib/api-zod` — generated response validation
- `lib/db` — PostgreSQL pool, Drizzle client, and schema exports

The database uses the workspace-provided `DATABASE_URL`. Outreach runs store inputs
and an atomic JSON snapshot containing step outcomes and ordered events in PostgreSQL.
Startup preserves pending recruiter selections and draft approvals, and marks other interrupted
runs failed. Signed HttpOnly browser sessions isolate anonymous history; signed-in accounts own
their history. Details, mutations and streams enforce ownership. Mutations require a session-bound CSRF token.
Legacy unowned runs are not exposed. SESSION_SECRET must remain stable across restarts.
Users can delete individual terminal runs or all browser-owned history after confirmation.
Bulk deletion is all-or-nothing when a run is active and includes runs outside the recent
history window. Resume inputs and full snapshots are removed. Content-free usage receipts
preserve daily safety quotas; expired receipts are purged on subsequent deletions.

Live mode extracts public HTML (15-second/1 MB/four-redirect limits with pinned public
DNS) and calls Hunter Domain Search using the backend-only `HUNTER_API_KEY` header.
Verified owner access uses workspace services; other signed-in users must connect their own services.
Only the selected contact enters the Claude prompt and initial Gmail approval preview.
Demo contacts are fictional, clearly labeled, and never create a real draft.
No email-sending code is included.

Checks:
- `pnpm --filter @workspace/outreach-web test:browser` — isolated Playwright UI
  regressions against the managed frontend workflow; all API/provider calls are
  simulated, including live-mode selection. See `artifacts/outreach-web/tests/browser/README.md`.
- `pnpm --filter @workspace/outreach-web test:browser:types` — check the browser
  suite and its typed API fixtures
- `pnpm --filter @workspace/api-server test` — URL safety and Hunter behavior tests
- `pnpm --filter @workspace/api-server test:recruiter-selection` — database-backed
  ownership, duplicate-selection, event replay, and selected-contact consistency checks;
  Claude and Gmail network calls are intercepted
- `pnpm --filter @workspace/api-server test:deletion` — running-app deletion/ownership/CSRF
  checks using isolated synthetic sessions and data; never calls live providers
- `node artifacts/api-server/tests/smoke.mjs` — running-app checks, including a real
  authorized Hunter search after public-page extraction (may consume Hunter credits)
