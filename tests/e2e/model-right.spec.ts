import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Which model was closest to the station over the last hours, in the Modèles tab.

const KN = 1852 / 3600;
/** Knots over the 14 measured, by model. */
const OFF: Record<string, number> = { meteofrance_seamless: 1, ecmwf_ifs: 5, ecmwf_aifs025_single: 4, gfs_global: -5, icon_seamless: 4, ukmo_seamless: 4 };

async function mock(page: Page, lat = 48.363, held: Promise<void> = Promise.resolve()): Promise<string[]> {
  const weather: string[] = [];
  const now = Math.floor(Date.now() / 1000);
  // From the evening before, so that the test holds just after midnight
  const t0 = Math.floor(now / 3600) * 3600 - 9 * 3600;
  await page.route(/(api|marine-api|ensemble-api)\.open-meteo\.com\/v1\//, async (route) => {
    const url = new URL(route.request().url());
    const models = (url.searchParams.get('models') ?? '').split(',').filter(Boolean);
    if (url.searchParams.has('past_hours')) weather.push(url.href);
    const n = 96;
    const h: Record<string, number[]> = { time: Array.from({ length: n }, (_, i) => t0 + i * 3600) };
    for (const v of (url.searchParams.get('hourly') ?? '').split(','))
      for (const m of models.length > 1 ? models : ['']) h[m ? `${v}_${m}` : v] = Array.from({ length: n }, () => (/direction/.test(v) ? (m === 'gfs_global' ? 310 : 270) : /speed/.test(v) ? (14 + (OFF[m] ?? 0)) * KN : /gust/.test(v) ? 10 : 1));
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ latitude: 48.36, longitude: -4.52, utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: h }) });
  });
  await page.route(/static\/meta\.json/, (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ last_run_initialisation_time: now - 5 * 3600, last_run_availability_time: now - 3600 }) }));
  await page.route(/winds\.mobi\/api/, async (route) => {
    await held;
    const measure = (age: number) => ({ _id: now - age, 'w-dir': 270, 'w-avg': 14 * 1.852, 'w-max': 34 });
    const body = route.request().url().includes('/historic/') ? Array.from({ length: 28 }, (_, i) => measure(240 + i * 900)) : [{ _id: 'pioupiou-1', short: 'Pointe du Portzic', alt: 6, peak: false, tz: 'Europe/Paris', 'pv-name': 'openwindmap.org', loc: { type: 'Point', coordinates: [-4.533, lat] }, last: measure(240) }];
    await route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
  return weather;
}

for (const [name, width, height, scheme] of [['phone', 390, 844, 'light'], ['narrow', 320, 640, 'light'], ['desktop', 1400, 900, 'light'], ['dark', 390, 844, 'dark']] as const)
  test(`${name}: one line above the models, the gap beside each`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    const weather = await mock(page);
    await page.goto('./?pt=48.36,-4.52,models&c=48.36,-4.52,10');
    const line = page.locator('.model-right');
    await expect(line).toContainText('Météo-France colle le mieux à la station Pointe du Portzic');
    await expect(line).toContainText('1 nd d’écart');
    await expect(line).toContainText('Direction fausse : GFS de 40°');
    await expect(page.locator('.wg--models tbody th').first()).toContainText('écart 1 nd');
    await expect(page.locator('.model-wind__note')).toHaveCount(6);
    // The station is at the place: the hours of the tab were enough
    expect(weather).toEqual([]);
    if (width < 700) await page.locator('.point-panel').evaluate((el) => (el.dataset.snap = 'full'));
    await line.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(500);
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
    expect(await line.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const report = await new AxeBuilder({ page }).include('.model-wind').analyze();
    expect(report.violations.map((v) => v.id)).toEqual([]);
    // The figures stay when the table is redrawn further on
    await page.locator('.forecast-table__scroll').evaluate((el) => (el.scrollLeft = el.scrollWidth));
    await expect(page.locator('.model-wind__note')).toHaveCount(6);
  });

/** Where the things a finger may be on stand on the screen. */
const places = (page: Page, selector: string) => page.locator(selector).evaluateAll((els) => els.map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.height)]; }));
const UNDER_FINGER = '.compare__status, .model-wind .forecast-table__scroll, .wg--models tbody tr';

for (const [name, width, height] of [['phone', 390, 844], ['narrow', 320, 640], ['desktop', 1400, 900]] as const)
  test(`${name}: the station line arrives without moving the table`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    let release = () => {};
    await mock(page, 48.363, new Promise((r) => (release = r)));
    await page.goto('./?pt=48.36,-4.52,models&c=48.36,-4.52,10');
    await expect(page.locator('.wg--models tbody th')).toHaveCount(6);
    await page.waitForTimeout(800);
    const before = await places(page, UNDER_FINGER);
    release();
    await expect(page.locator('.model-right')).toBeVisible();
    await expect(page.locator('.model-wind__note')).toHaveCount(6);
    expect(await places(page, UNDER_FINGER)).toEqual(before);
  });

test('reading a chart further down, the line arrives above without moving it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let release = () => {};
  await mock(page, 48.363, new Promise((r) => (release = r)));
  await page.goto('./?pt=48.36,-4.52,models&c=48.36,-4.52,10');
  await expect(page.locator('.tab-content .chart__title').nth(3)).toBeAttached();
  await page.locator('.point-panel').evaluate((el) => (el.dataset.snap = 'full'));
  await page.waitForTimeout(800);
  const second = page.locator('.tab-charts .chart__title').nth(1);
  await second.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(500);
  const before = (await second.boundingBox())!.y;
  release();
  await expect(page.locator('.model-right')).toBeAttached();
  await page.waitForTimeout(500);
  expect(Math.abs((await second.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
});

test('a station further away: one forecast request at the station', async ({ page }) => {
  const weather = await mock(page, 48.44);
  await page.goto('./?pt=48.36,-4.52,models&c=48.36,-4.52,10');
  await expect(page.locator('.model-right')).toContainText('(8,9 km)');
  expect(weather).toHaveLength(1);
  expect(weather[0]).toContain('latitude=48.4400');
});

test('no station within 15 km: the tab as before', async ({ page }) => {
  const weather = await mock(page, 48.6);
  await page.goto('./?pt=48.36,-4.52,models&c=48.36,-4.52,10');
  await expect(page.locator('.wg--models tbody th')).toHaveCount(6);
  await page.waitForTimeout(800);
  await expect(page.locator('.model-right')).toHaveCount(0);
  // No room kept for a line that will not come
  expect(await page.locator('.model-wind').evaluate((el) => [...el.children].filter((c) => c.getBoundingClientRect().height > 0 && !c.textContent!.trim()).length)).toBe(0);
  expect(weather).toEqual([]);
});

test.describe('English', () => {
  test.use({ locale: 'en-GB' });
  test('the line in English', async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mock(page);
    await page.goto('./?pt=48.36,-4.52,models&c=48.36,-4.52,10');
    const line = page.locator('.model-right');
    await expect(line).toContainText('Météo-France is closest to the Pointe du Portzic station');
    await page.locator('.point-panel').evaluate((el) => (el.dataset.snap = 'full'));
    await line.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(500);
    await page.screenshot({ path: info.outputPath('english.png') });
  });
});
