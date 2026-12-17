import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  timeout: 90_000,
  expect: {
    timeout: 30_000
  },
  use: {
    baseURL: 'http://127.0.0.1:3000',
    trace: 'retain-on-failure'
  },
  projects: [
    { name: 'desktop-chrome', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chrome', use: { ...devices['Pixel 7'] } },
    // iPhone Safari engine coverage (WebKit). Real-device iOS behaviour
    // (share sheet, OPFS limits, background suspension) still needs a
    // physical iPhone; this catches layout/engine breakage in CI.
    { name: 'mobile-safari', use: { ...devices['iPhone 14'] } },
    { name: 'desktop-safari', use: { ...devices['Desktop Safari'] } }
  ],
  webServer: {
    command: 'npm run start -- -H 127.0.0.1 -p 3000',
    url: 'http://127.0.0.1:3000/api/health',
    reuseExistingServer: true,
    timeout: 60_000
  }
});
