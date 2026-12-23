/**
 * What every browser test starts from: `test` and `expect` of Playwright, in browsers that have a
 * weather service of their own (open-meteo.ts) instead of the live one.
 *
 * - Every context gets it, those opened by hand included. A `page.route` in a test goes first.
 * - Wind stations and tide gauges, whose readings change by the minute, are out of sight: a test
 *   about them brings its own.
 * - A question the service cannot answer, or a request that would have left for the live service,
 *   fails the test and says which. The browser cannot reach these hosts at all: see
 *   `--host-resolver-rules` in playwright.config.ts.
 */
import { AHEAD_MS, moveClock } from './clock';
import { test as base, type BrowserContext, type Request } from '@playwright/test';
import { answer, Unanswerable, type Answer } from './open-meteo';

export { expect, type BrowserContext, type Page, type Route } from '@playwright/test';

const WEATHER = /^https?:\/\/([a-z-]+\.)?open-meteo\.com\//;
/** Measured wind and sea level. */
const READINGS = /^https:\/\/(winds\.mobi\/api|services\.data\.shom\.fr\/maregraphie)\//;
/** What went wrong with the weather during the test that runs. */
let faults: string[] = [];

/** The time on the page that asks: a test may have set its clock. */
async function pageNow(request: Request): Promise<number> {
  const real = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([request.frame().evaluate(() => Date.now()), new Promise<number>((done) => (timer = setTimeout(done, 2000, real)))]);
  } catch {
    return real;
  } finally {
    clearTimeout(timer);
  }
}

async function serveWeather(context: BrowserContext): Promise<void> {
  if (AHEAD_MS) await context.addInitScript(moveClock, AHEAD_MS);
  await context.route(READINGS, (route) => route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '[]' }).catch(() => undefined));
  await context.route(WEATHER, async (route) => {
    const url = route.request().url();
    let found: Answer;
    try {
      found = answer(url, await pageNow(route.request()));
    } catch (e) {
      const { message } = e as Error;
      faults.push(`${e instanceof Unanswerable ? 'the weather of the tests cannot answer' : 'the weather of the tests broke'}: ${message}\n    ${url}`);
      found = { status: 501, headers: {}, body: { error: true, reason: message } };
    }
    const headers = { 'access-control-allow-origin': '*', 'access-control-expose-headers': '*', ...found.headers };
    // The page may have gone meanwhile
    await route.fulfill({ status: found.status, contentType: 'application/json', headers, body: JSON.stringify(found.body) }).catch(() => undefined);
  });
  // Whatever slips past the routes meets a name that does not resolve
  context.on('requestfailed', (request) => {
    if (WEATHER.test(request.url()) && /NAME_NOT_RESOLVED/.test(request.failure()?.errorText ?? '')) faults.push(`a request left for the live weather service\n    ${request.url()}`);
  });
}

export const test = base.extend<{ weatherGuard: void }, object>({
  browser: [
    async ({ browser }, use) => {
      // The `context` and `page` of a test come from here too
      const open = browser.newContext.bind(browser);
      browser.newContext = async (options) => {
        const context = await open(options);
        await serveWeather(context);
        return context;
      };
      await use(browser);
    },
    { scope: 'worker' }
  ],
  weatherGuard: [
    async ({}, use) => {
      faults = [];
      await use();
      if (faults.length) throw new Error([...new Set(faults)].join('\n'));
    },
    { auto: true }
  ]
});
