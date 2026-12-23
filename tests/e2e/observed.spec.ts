import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// The measured wind next to the forecast, on the place panel, the map and the Sea tab.

const HOURS = 16 * 24;

async function mock(page: Page, mode: 'ok' | 'down' = 'ok'): Promise<void> {
  const t0 = Math.floor(Date.now() / 86_400_000) * 86400;
  const now = Math.floor(Date.now() / 1000);
  const weather = async (route: import('@playwright/test').Route) => {
    const url = new URL(route.request().url());
    const h: Record<string, number[]> = { time: Array.from({ length: HOURS }, (_, i) => t0 + i * 3600) };
    for (const n of (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean))
      h[n] = Array.from({ length: HOURS }, (_, i) => (/direction/.test(n) ? 230 : /gust/.test(n) ? 8.5 : /wind_speed/.test(n) ? 6.2 : /is_day/.test(n) ? Number(i % 24 > 7 && i % 24 < 17) : /pressure/.test(n) ? 1018 : /temp|dew/.test(n) ? 11 : /wave|swell/.test(n) ? 0.8 : /period/.test(n) ? 9 : /sea_level/.test(n) ? Math.sin(i / 2) : 0));
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ latitude: 48.38, longitude: -4.5, utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: h }) });
  };
  await page.route(/(api|marine-api|ensemble-api)\.open-meteo\.com\/v1\//, weather);
  const at = (id: string, name: string, provider: string, lat: number, lon: number, kmh: number, age: number, alt = 6) => ({ _id: id, short: name, name, alt, peak: false, tz: 'Europe/Paris', 'pv-name': provider, loc: { type: 'Point', coordinates: [lon, lat] }, last: { _id: now - age, 'w-dir': 225, 'w-avg': kmh, 'w-max': kmh * 1.35 } });
  await page.route(/winds\.mobi\/api/, async (route) => {
    if (mode === 'down') return route.abort('failed');
    const url = route.request().url();
    const body = url.includes('/historic/')
      ? Array.from({ length: 18 }, (_, i) => ({ _id: now - 240 - i * 600, 'w-dir': 225, 'w-avg': 30 - i * 0.7 + (i % 3) * 2, 'w-max': 40 - i * 0.6 + (i % 2) * 4 }))
      : [
          at('pioupiou-1', 'Pointe du Portzic', 'openwindmap.org', 48.358, -4.533, 30, 240),
          at('ffvl-2', 'Le Minou', 'ffvl.fr', 48.337, -4.62, 24, 900),
          at('metar-LFRB', 'Brest Guipavas', 'aviationweather.gov', 48.444, -4.419, 17, 2400, 99)
        ];
    await route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
  await page.route(/services\.data\.shom\.fr\/maregraphie/, async (route) => {
    const stamp = (t: number) => new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, '/');
    const body = route.request().url().includes('tidegauges')
      ? [{ shom_id: '3', name: 'BREST', latitude: 48.3829, longitude: -4.4948, state: 'OK' }]
      : { data: [{ value: 1.92, timestamp: stamp(now - 300) }] };
    await route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
}

for (const phone of [false, true]) {
  test.describe(phone ? 'phone' : 'desktop', () => {
    if (phone) test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('the forecast of a place shows what a station measures, and the sea tab the level', async ({ page }, info) => {
      await mock(page);
      await page.goto('./?pt=48.36,-4.52&c=48.36,-4.52,10');
      const block = page.locator('.tab-body--forecast .observed');
      await expect(block).toContainText('Pointe du Portzic');
      await expect(block).toContainText('16 nd');
      await expect(block).toContainText('Prévu 12 nd, observé 16 nd');
      await expect(block.locator('a[href="https://openwindmap.org"]')).toBeVisible();
      await page.screenshot({ path: info.outputPath('forecast.png') });
      await block.locator('summary').click();
      await expect(block.locator('svg.observed__trend')).toBeVisible();
      await expect(block).toContainText('Brest Guipavas');
      await block.evaluate((el) => el.scrollIntoView());
      if (phone) await page.locator('.point-panel').evaluate((el) => (el.dataset.snap = 'full'));
      await page.screenshot({ path: info.outputPath('forecast-open.png') });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone ? 390 : 1400);

      await page.getByRole('tab', { name: 'Mer' }).click();
      const level = page.locator('.tab-body .observed', { hasText: 'Niveau observé' });
      await expect(level).toContainText('1,92 m');
      await level.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: info.outputPath('level.png') });
    });

    test('the map shows the stations, a tap opens one', async ({ page }, info) => {
      await mock(page);
      await page.goto('./?c=48.39,-4.52,10');
      const marks = page.locator('.wind-mark');
      await expect(marks).toHaveCount(3);
      await page.screenshot({ path: info.outputPath('map.png') });
      await page.getByRole('button', { name: /^Pointe du Portzic/ }).click();
      await expect(page.locator('.point-panel__title')).toHaveText('Pointe du Portzic');
      await expect(page).toHaveURL(/pt=48\.35/);
    });

    test('a source that fails says so and offers to try again', async ({ page }) => {
      await mock(page, 'down');
      await page.goto('./?pt=48.36,-4.52');
      const block = page.locator('.tab-body--forecast .observed');
      await expect(block).toContainText('Observations indisponibles');
      await expect(block.getByRole('button', { name: 'Réessayer' })).toBeVisible();
    });
  });
}

test('dark, chart view: the stations stay readable', async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await mock(page);
  await page.goto('./?couche=chart&c=48.39,-4.52,11&pt=48.36,-4.52');
  await expect(page.locator('.wind-mark').first()).toBeVisible();
  await expect(page.locator('.tab-body--forecast .observed')).toContainText('Pointe du Portzic');
  await page.screenshot({ path: info.outputPath('dark-chart.png') });
});

test('320 px and twice the text: nothing runs off the side, no accessibility fault in the block', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await mock(page);
  await page.goto('./?pt=48.36,-4.52');
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  const block = page.locator('.tab-body--forecast .observed');
  await expect(block).toContainText('Prévu');
  await page.locator('.point-panel').evaluate((el) => (el.dataset.snap = 'full'));
  await block.locator('summary').click();
  await block.evaluate((el) => el.scrollIntoView());
  expect(await block.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('narrow.png') });
  const report = await new AxeBuilder({ page }).include('.tab-body--forecast .observed').analyze();
  expect(report.violations.map((v) => v.id)).toEqual([]);
});
