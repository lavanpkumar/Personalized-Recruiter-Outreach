import { defineConfig, devices } from '@playwright/test';

// All API traffic is intercepted by the test fixture before navigation.
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;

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
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5173',
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
    launchOptions: { executablePath },
  },
});
