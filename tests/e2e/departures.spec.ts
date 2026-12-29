import { expect, test, type Page } from './fixtures';

// The departure planner on a mocked forecast: calm for the next day, then a fair beam wind.
// The recommended departure must fall after the calm, and « Choisir » must plan that departure.

const H = 3600;
const HOURS = 16 * 24;
const T0 = Math.floor(Date.now() / 3_600_000) * H - 6 * H;
/** End of the calm, unix seconds: one day from now. */
const CALM_END = T0 + 30 * H;

async function mockForecast(page: Page, { waveM = 0.5, calmEnd = CALM_END } = {}) {
  await page.route(/open-meteo\.com\/v1\/(forecast|marine)/, (route) => {
    const url = new URL(route.request().url());
    const lats = (url.searchParams.get('latitude') ?? '0').split(',');
    const lons = (url.searchParams.get('longitude') ?? '0').split(',');
    const vars = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const time = Array.from({ length: HOURS }, (_, i) => T0 + i * H);
    const value = (name: string, t: number) => {
      if (/ocean_current/.test(name)) return null;
      const calm = t < calmEnd;
      if (/direction/.test(name)) return 45; // from the north-east: abeam of a route heading south-east
      if (/gusts/.test(name)) return calm ? 2 : 8;
      if (/wind_speed/.test(name)) return calm ? 1 : 6; // m/s: about 2 kn, then 12 kn
      if (/wave_height/.test(name)) return waveM;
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
  await page.locator('.toolbar [data-tool="route"]').click();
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

  await expect(best).toContainText('vagues 0,5 m');
  await expect(section.locator('.departures__limits')).toContainText('Limites par défaut');
  await expect(section.locator('.departures__lead')).toContainText(/rafales jusqu’à 16\snœuds/);

  // A lower limit judges the same departures again on the spot, with no new request: nothing is
  // recommended any more, and the reason is given
  let asked = 0;
  page.on('request', (r) => void (/open-meteo\.com\/v1/.test(r.url()) && r.url().includes(',') && r.url().includes('wind_gusts_10m') && asked++));
  await section.getByRole('button', { name: 'Modifier les limites' }).click();
  const limit = page.getByLabel('Rafales max (nd)');
  await limit.fill('3');
  await limit.press('Tab');
  await expect(section.locator('.departures__lead')).toContainText('Aucun départ conseillé');
  await section.locator('.departures__counts summary').click();
  await expect(section.locator('.departures__counts p')).toBeVisible();
  await expect(section.locator('.departures__counts p')).toContainText(/Rafales au-dessus de 3\snœuds/);
  await expect(section.locator('.departures__least')).toContainText('hors limites');
  await expect(section).not.toContainText('Recommandé');
  expect(asked).toBe(0);
  await limit.fill('25');
  await limit.press('Tab');
  await expect(section.locator('.departures__lead')).toContainText('Départ conseillé');
  await expect(section.locator('.departures__limits')).toContainText('Vos limites');

  await best.getByRole('button', { name: /^Choisir le départ/ }).click();
  await expect(page.getByRole('heading', { name: 'Plan de passage' })).toBeVisible();
  const chosen = await page.getByLabel('Heure de départ', { exact: true }).inputValue();
  const chosenS = await page.evaluate((v) => new Date(v).getTime() / 1000, chosen);
  expect(chosenS).toBeGreaterThanOrEqual(CALM_END);
});

test('departure planner: hidden with a fixed speed', async ({ page }) => {
  await mockForecast(page);
  await page.goto('./?c=47.5,-3.5,8');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.locator('.toolbar [data-tool="route"]').click();
  await page.getByTestId('route-advanced').locator('summary').first().click();
  await page.getByRole('radio', { name: 'Vitesse fixe' }).click();
  await expect(page.getByTestId('route-departures')).toBeHidden();
  await page.getByRole('radio', { name: 'Polaires' }).click();
  await expect(page.getByTestId('route-departures')).toBeVisible();
});

test('departure planner: 31 kn gusts by night are never recommended to a careful sailor', async ({ page }) => {
  // Fast evenings and nights, gusty; slower days within the limits
  await page.route(/open-meteo\.com\/v1\/(forecast|marine)/, (route) => {
    const q = new URL(route.request().url()).searchParams;
    const n = (q.get('latitude') ?? '0').split(',').length;
    const time = Array.from({ length: HOURS }, (_, i) => T0 + i * H);
    const night = (t: number) => (t / H) % 24 >= 16 || (t / H) % 24 < 8;
    const value = (name: string, t: number) => (/ocean_current/.test(name) ? null : /direction/.test(name) ? 45 : /gusts/.test(name) ? (night(t) ? 16 : 7) : /wind_speed/.test(name) ? (night(t) ? 8.7 : 5) : /wave/.test(name) ? 0.5 : 9);
    const one = { latitude: 47, longitude: -3, utc_offset_seconds: 0, hourly: Object.fromEntries([['time', time], ...(q.get('hourly') ?? '').split(',').filter(Boolean).map((v) => [v, time.map((t) => value(v, t))])]) };
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(n > 1 ? Array(n).fill(one) : one) });
  });
  await page.addInitScript(() => localStorage.setItem('kornog.settings.v1', JSON.stringify({ window: { windMin: 2.57, windMax: 6.17, gustMax: 8.75, waveMax: 0.8, rainMax: 0.5, durationH: 3, daylightOnly: true }, windowChosen: true })));
  await page.goto('./?c=47.45,-3.0,10');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.locator('.toolbar [data-tool="route"]').click();
  await page.locator('.route__file[accept*=".gpx"]').setInputFiles({ name: 'r.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from('<gpx xmlns="http://www.topografix.com/GPX/1/1"><rte><rtept lat="47.52" lon="-3"/><rtept lat="47.42" lon="-2.95"/></rte></gpx>') });
  await page.getByTestId('route-departures').click();
  const lead = page.locator('.departures__lead');
  await expect(lead).toContainText('Départ conseillé');
  await expect(lead).toContainText('de jour');
  await expect(lead).toContainText(/rafales jusqu’à 14\snœuds/);
  await expect(page.locator('.departures__limits')).toContainText('Vos limites');
  await expect(page.locator('.departures details tbody tr').filter({ hasText: '31 nd' }).filter({ hasText: 'Recommandé' })).toHaveCount(0);
});

test('the polar passage plan says the waves over the limit, as « Tous les départs » would (persona re-test)', async ({ page }) => {
  await mockForecast(page, { waveM: 3, calmEnd: 0 });
  await page.goto('./?c=47.5,-3.5,8');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.locator('.toolbar [data-tool="route"]').click();
  for (const [x, y] of [[800, 250], [900, 350]] as [number, number][]) {
    await page.locator('.map canvas').first().click({ position: { x, y } });
    await page.waitForTimeout(150);
  }
  await expect(page.locator('.tool__point')).toHaveCount(2);
  const over = page.getByTestId('route-over-limits');
  await expect(over).toContainText(/Ce départ sort des limites : vagues 3,0\sm pour/, { timeout: 30_000 });
  await expect(over.getByRole('button', { name: 'Modifier les limites' })).toBeVisible();
});

test('« Et si la prévision se trompe ? »: one request on the tap, a count for the departure looked at, and a better one taken in one tap', async ({ page }) => {
  await mockForecast(page, { calmEnd: 0 });
  const asked: URL[] = [];
  // Fifty-one members: twenty of them blow over the default gusts for the next two hours
  await page.route(/ensemble-api\.open-meteo\.com/, (route) => {
    const url = new URL(route.request().url());
    asked.push(url);
    const n = url.searchParams.get('latitude')!.split(',').length;
    const time = Array.from({ length: 7 * 24 }, (_, i) => T0 + i * H);
    const hourly: Record<string, number[]> = { time };
    for (let k = 0; k < 51; k++) {
      const s = k ? `_member${String(k).padStart(2, '0')}` : '';
      hourly[`wind_speed_10m${s}`] = time.map(() => 12);
      hourly[`wind_direction_10m${s}`] = time.map(() => 45);
      hourly[`wind_gusts_10m${s}`] = time.map((t) => (k < 20 && t < T0 + 8 * H ? 45 : 17));
    }
    return route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(Array(n).fill({ hourly })) });
  });
  await page.addInitScript(() => localStorage.setItem('kornog.settings.v1', JSON.stringify({ window: { windMin: 0, windMax: 12, gustMax: 12, waveMax: 2, rainMax: 5, durationH: 3, daylightOnly: false }, windowChosen: true })));
  await page.goto('./?c=47.45,-3.0,10');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.locator('.toolbar [data-tool="route"]').click();
  await page.locator('.route__file[accept*=".gpx"]').setInputFiles({ name: 'r.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from('<gpx xmlns="http://www.topografix.com/GPX/1/1"><rte><rtept lat="47.52" lon="-3"/><rtept lat="47.42" lon="-2.95"/></rte></gpx>') });
  await page.getByTestId('route-departures').click();
  const futures = page.getByTestId('futures');
  await expect(futures.getByTestId('futures-ask')).toBeVisible();
  expect(asked).toHaveLength(0);
  await futures.getByTestId('futures-ask').click();
  const first = futures.locator('.futures__list > li').first();
  await expect(first).toContainText(/31 scénarios sur 51 restent dans vos limites\.\s?Dans les 20 autres, ce sont les rafales, dès le départ\./);
  await expect(futures).toContainText(/maille de 9\skm/);
  expect(asked).toHaveLength(1);
  await futures.getByTestId('futures-take').click();
  await expect(first).toContainText('les 51 scénarios restent dans vos limites');
  await expect(futures.getByTestId('futures-take')).toHaveCount(0);
  expect(asked).toHaveLength(1);
});
