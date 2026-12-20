import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

// Use the managed frontend workflow/shared proxy, not a second dev server.
// All API traffic is intercepted by the test fixture before navigation.
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  || (existsSync('/repl/tools/bin/chromium') ? '/repl/tools/bin/chromium' : undefined);

export default defineConfig({
  testDir: './tests/browser',
  outputDir: '../../generated-artifacts/outreach-browser/results',
  reporter: [
    ['list'],
    ['html', { outputFolder: '../../generated-artifacts/outreach-browser/report', open: 'never' }],
  ],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 2,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:80',
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
    launchOptions: { executablePath },
  },
});
