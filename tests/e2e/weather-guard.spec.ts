import { expect, test, type Page } from './fixtures';

// The weather of the tests themselves: it answers everywhere, a test can speak before it, and
// nothing reaches the live service.

const WIND = 'https://api.open-meteo.com/v1/forecast?latitude=48.3&longitude=-4.7&hourly=wind_speed_10m&timeformat=unixtime';
const ask = (page: Page, url: string) =>
  page.evaluate(async (u) => {
    const r = await fetch(u);
    return { status: r.status, cost: r.headers.get('x-ratelimit-cost'), body: await r.json() };
  }, url);

test('the same weather in the page of the test and in a context opened by hand', async ({ page, browser, baseURL }) => {
  await page.goto('./manifest.webmanifest');
  const here = await ask(page, WIND);
  expect(here.status).toBe(200);
  expect(here.cost).toBe('1');
  expect(here.body.hourly.wind_speed_10m).toHaveLength(7 * 24);

  const other = await browser.newContext();
  const there = await other.newPage();
  await there.goto(`${baseURL}manifest.webmanifest`);
  expect((await ask(there, WIND)).body.hourly).toEqual(here.body.hourly);
  await other.close();
});

test('a mock of the test goes first', async ({ page }) => {
  await page.route(/api\.open-meteo\.com/, (route) => route.fulfill({ json: { mine: true }, headers: { 'access-control-allow-origin': '*' } }));
  await page.goto('./manifest.webmanifest');
  expect((await ask(page, WIND)).body).toEqual({ mine: true });
});

test('the weather follows the clock set on the page', async ({ page }) => {
  await page.clock.setFixedTime(Date.UTC(2026, 5, 10, 14));
  await page.goto('./manifest.webmanifest');
  expect((await ask(page, WIND)).body.hourly.time[0]).toBe(Date.UTC(2026, 5, 10) / 1000);
});

// These two must fail, by the guard alone
test('a question without an answer fails the test', async ({ page }) => {
  test.fail();
  await page.goto('./manifest.webmanifest');
  await ask(page, WIND.replace('wind_speed_10m', 'snow_depth'));
});

test('a request let through to the live service fails the test', async ({ page }) => {
  test.fail();
  await page.route(/api\.open-meteo\.com/, (route) => route.continue());
  await page.goto('./manifest.webmanifest');
  await ask(page, WIND).catch(() => undefined);
});
