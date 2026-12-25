import { defineConfig, devices } from '@playwright/test';

/**
 * Runs against the production web build (vite preview, which serves the real security headers) and
 * the API, both started here unless already running. The database must be migrated and hold the demo
 * data set (npm run db:seed-demo) with DEMO_PASSWORD set to the same value as E2E_PASSWORD.
 * Never point this at a production system: the tests create leave requests, tickets and reports.
 */
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:4173';
const external = !!process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
    ...(process.env.PW_CHROMIUM_PATH ? { launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH } } : {}),
  },
  webServer: external ? undefined : [
    {
      command: 'npm run start -w @peopleos/api',
      cwd: '../..',
      url: 'http://127.0.0.1:4000/api/health',
      reuseExistingServer: true,
      timeout: 60_000,
      env: { LOGIN_RATE_LIMIT_PER_MINUTE: '500' },
    },
    {
      command: 'npm run preview -w @peopleos/web -- --port 4173 --strictPort',
      cwd: '../..',
      url: baseURL,
      reuseExistingServer: true,
      timeout: 60_000,
    },
  ],
});
