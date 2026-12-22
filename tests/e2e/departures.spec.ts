import { expect, test, type Page } from '@playwright/test';

// The departure planner on a mocked forecast: calm for the next day, then a fair beam wind.
// The recommended departure must fall after the calm, and « Choisir » must plan that departure.

const H = 3600;
const HOURS = 16 * 24;
const T0 = Math.floor(Date.now() / 3_600_000) * H - 6 * H;
/** End of the calm, unix seconds: one day from now. */
const CALM_END = T0 + 30 * H;

async function mockForecast(page: Page) {
  await page.route(/api\.open-meteo\.com\/v1\/forecast/, (route) => {
    const url = new URL(route.request().url());
    const lats = (url.searchParams.get('latitude') ?? '0').split(',');
    const lons = (url.searchParams.get('longitude') ?? '0').split(',');
    const vars = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const time = Array.from({ length: HOURS }, (_, i) => T0 + i * H);
    const value = (name: string, t: number) => {
      const calm = t < CALM_END;
      if (/direction/.test(name)) return 45; // from the north-east: abeam of a route heading south-east
      if (/gusts/.test(name)) return calm ? 2 : 8;
      if (/wind_speed/.test(name)) return calm ? 1 : 6; // m/s: about 2 kn, then 12 kn
      if (/temperature/.test(name)) return 9;
      return 0;
    };
    const one = (i: number) => ({ latitude: Number(lats[i]), longitude: Number(lons[i]), utc_offset_seconds: 0, hourly: Object.fromEntries([['time', time], ...vars.map((v) => [v, time.map((t) => value(v, t))])]) });
    const body = lats.length > 1 ? lats.map((_, i) => one(i)) : one(0);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
}

test('departure planner: recommends a departure after the calm and plans it on « Choisir »', async ({ page }) => {
  await mockForecast(page);
  await page.goto('./?c=47.5,-3.5,8');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Météo sur un itinéraire' }).click();
  for (const [x, y] of [[800, 250], [900, 350]] as [number, number][]) {
    await page.locator('.map canvas').first().click({ position: { x, y } });
    await page.waitForTimeout(150);
  }
  await expect(page.locator('.tool__point')).toHaveCount(2);

  await page.getByTestId('route-departures').click();
  const section = page.locator('.departures');
  await expect(section).toBeVisible();
  await expect(section.locator('.departures__lead')).toContainText('Départ conseillé');
  await expect(section.locator('details tbody tr')).toHaveCount(120);
  const best = section.locator('table').first().locator('tbody tr').first();
  await expect(best).toContainText('Recommandé');
  // gusts are fetched in m/s and shown in knots: 8 m/s reads 16 kn
  await expect(best).toContainText('12 / 16 nd');

  // A lower accepted wind re-scores the table on the spot, with no new request: the 12 kn
  // departures go beyond the limit and only the slow ones in the calm remain advisable
  const lead = await section.locator('.departures__lead').textContent();
  const limit = page.getByLabel('Vent maxi accepté (nœuds)');
  await limit.fill('10');
  await limit.press('Tab');
  await expect(section.locator('.departures__lead')).not.toHaveText(lead ?? '');
  await expect(section.locator('.departures__lead')).toContainText('Départ conseillé');
  await expect(section.locator('details')).toContainText('au-delà de votre limite');
  await limit.fill('25');
  await limit.press('Tab');
  await expect(section.locator('.departures__lead')).toContainText('Départ conseillé');

  await best.getByRole('button', { name: /^Choisir le départ/ }).click();
  await expect(page.getByRole('heading', { name: 'Plan de passage' })).toBeVisible();
  const chosen = await page.getByLabel('Départ', { exact: true }).inputValue();
  const chosenS = await page.evaluate((v) => new Date(v).getTime() / 1000, chosen);
  expect(chosenS).toBeGreaterThanOrEqual(CALM_END);
});

test('departure planner: hidden with a fixed speed', async ({ page }) => {
  await mockForecast(page);
  await page.goto('./?c=47.5,-3.5,8');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Météo sur un itinéraire' }).click();
  await page.getByRole('radio', { name: 'Vitesse fixe' }).click();
  await expect(page.getByTestId('route-departures')).toBeHidden();
  await page.getByRole('radio', { name: 'Polaires' }).click();
  await expect(page.getByTestId('route-departures')).toBeVisible();
});
