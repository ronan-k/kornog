import { expect, test, type Page } from '@playwright/test';

// The unit written in the legend is a control: it is seen as one, and changes the unit everywhere at once.

test.use({ serviceWorkers: 'block' });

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

const PLACE = './?pt=48.36,-4.52&c=48.36,-4.52,10';

test('from the keyboard, the legend changes the unit in the legend, the place panel and on the map', async ({ page }) => {
  await mock(page);
  await page.goto(PLACE);
  const unit = page.locator('.legend__unit');
  const block = page.locator('.tab-body--forecast .observed');
  await expect(block).toContainText('16 nd');
  await expect(page.locator('.wind-mark__value').first()).toHaveText('16');
  // Seen as a button: framed, with the sign of a change
  await expect(unit.locator('svg')).toBeVisible();
  expect(await unit.evaluate((e) => parseFloat(getComputedStyle(e).borderTopWidth))).toBeGreaterThan(0);
  await unit.focus();
  for (const key of ['Enter', 'Space', 'Enter']) await page.keyboard.press(key);
  await expect(unit).toHaveText('km/h');
  await expect(unit).toBeFocused();
  await expect(block).toContainText('30 km/h');
  await expect(block).not.toContainText(/\d\s(nd)\b/);
  await expect(page.locator('.wind-mark__value').first()).toHaveText('30');
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the unit is a full target for a thumb', async ({ page }) => {
    await mock(page);
    await page.goto('./?c=48.39,-4.52,10');
    await page.getByRole('button', { name: 'Modèle et légende' }).tap();
    const unit = page.locator('.legend__unit');
    const box = (await unit.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    const card = (await page.locator('.legend').boundingBox())!;
    expect(box.y, 'the button stays inside the legend').toBeGreaterThanOrEqual(card.y);
    await unit.tap();
    await expect(unit).toHaveText('Bft');
    await page.screenshot({ path: 'test-results/legend-unit-phone.png' });
  });
});
