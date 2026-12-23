import { defineConfig } from '@playwright/test';

const port = Number(process.env.PORT) || 4180;
const site = `http://localhost:${port}`;

// End-to-end checks run against the production build served locally: `npm run e2e` builds first,
// so a bundling failure (a missing worker, a broken chunk) fails the suite.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  expect: { timeout: 30_000 },
  retries: 0,
  use: {
    baseURL: `${site}/`,
    // Hardware GPU in headless Chromium so the WebGL layers really render. The live weather service has
    // a daily quota: its names do not resolve here, tests/e2e/fixtures.ts answers in its place
    launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--host-resolver-rules=MAP *.open-meteo.com ~NOTFOUND'] },
    viewport: { width: 1400, height: 900 },
    locale: 'fr-FR',
    timezoneId: 'Europe/Paris',
    // A returning visitor: the opening question has its own tests
    storageState: { cookies: [], origins: [{ origin: site, localStorage: [{ name: 'kornog.home-question.v1', value: 'seen' }] }] }
  },
  webServer: {
    command: `npx vite preview --port ${port} --strictPort`,
    url: `${site}/`,
    reuseExistingServer: true,
    timeout: 60_000
  }
});
