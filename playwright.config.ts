import { defineConfig } from '@playwright/test';

// End-to-end checks run against the production build served locally: `npm run e2e` builds first,
// so a bundling failure (a missing worker, a broken chunk) fails the suite.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  expect: { timeout: 30_000 },
  retries: 0,
  use: {
    baseURL: 'http://localhost:4180/',
    // Hardware GPU in headless Chromium so the WebGL layers really render
    launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] },
    viewport: { width: 1400, height: 900 },
    locale: 'fr-FR',
    timezoneId: 'Europe/Paris',
    // A returning visitor: the opening question has its own tests
    storageState: { cookies: [], origins: [{ origin: 'http://localhost:4180', localStorage: [{ name: 'kornog.home-question.v1', value: 'seen' }] }] }
  },
  webServer: {
    command: 'npm run preview',
    url: 'http://localhost:4180/',
    reuseExistingServer: true,
    timeout: 60_000
  }
});
