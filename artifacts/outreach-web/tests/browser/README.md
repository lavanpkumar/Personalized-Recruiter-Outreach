# Outreach browser regressions

These Playwright tests drive the real React UI in Chromium. A per-test, in-memory
API fixture intercepts **every** `/api` request, including the private-session
handshake, mutations, and native EventSource/SSE responses. No database or backend
is required. Even the **Live** selection is simulated: Hunter, job-page fetching,
Gmail, and LLM services are never called. Unexpected API/provider requests are
blocked and fail the test. No real resume or history records are created.
The fixture replaces the Clerk React Vite module with a test-only signed-out shell,
so the suite never loads the remote authentication SDK. Real app authentication is
unchanged. Live interactions use explicitly mocked provider capabilities, not actual accounts.

## Run

1. Install workspace dependencies with `pnpm install`.
2. Start the existing managed `artifacts/outreach-web: web` workflow.
3. Run from the workspace root:

   ```sh
   pnpm --filter @workspace/outreach-web test:browser
   pnpm --filter @workspace/outreach-web test:browser:types
   ```

The default URL is the shared preview proxy, `http://localhost:80`. Override with
`PLAYWRIGHT_BASE_URL` for another running preview (at the root path). The tests
do not start a duplicate Vite server.

Replit's Chromium is detected automatically. Elsewhere, install Playwright's
Chromium with `pnpm --filter @workspace/outreach-web exec playwright install chromium`
and its OS dependencies as appropriate, or set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to an installed Chromium executable.

Reports, failure screenshots, and retained failure traces go under the ignored
`generated-artifacts/outreach-browser/` directory at the workspace root.

## Coverage

- UTF-8 upload, Unicode, BOM removal, visible character count, and exact submitted text.
- Formatted PDF/DOCX and other unsupported extensions; size, binary, encoding,
  minimum text length, and maximum character errors. Valid text survives bad uploads.
- Explicit Demo/Live switching, disconnected-provider messaging, and no demo failure
  field leaking into live requests.
- Native SSE completion invalidates detail/history, uses the persisted event cursor,
  and closes on completion. Selected email and simulated draft outputs are inspectable.
- Intentional failure, skipped steps, retry errors, successful retry navigation,
  parent-attempt links, and history/detail restoration on reload.
- Active-run refresh, reconnect attempts, and polling fallback to completion.
- Ordered, expandable event details at 320px and 390px: timestamp, duration, step,
  error code, lifecycle step 0, long message wrapping, and no horizontal overflow.

Fixture response types come from the generated API client. This suite checks the
browser's behavior against the documented API contract; it does not replace backend
unit or session-isolation checks. In particular, do not use the existing API smoke
script as a substitute: that script can make a real Hunter request.
