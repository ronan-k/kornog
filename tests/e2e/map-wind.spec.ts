import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Page } from './fixtures';

// The point service refuses, and nothing is kept: the wind of the place comes from the files of the
// map. They are played by the few stretches of a published file (ECMWF, CC BY 4.0) that hold Quiberon.

const { size, parts } = JSON.parse(gunzipSync(readFileSync(resolve('tests/fixtures/om/wind-quiberon.parts.json.gz'))).toString()) as { size: number; parts: [number, string][] };
const STRETCHES = parts.map(([from, data]) => ({ from, bytes: Buffer.from(data, 'base64') }));
const CORS = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range' };
const HOUR = 3_600_000;
const PLACE = './?couche=chart&c=47.5,-3,8&pt=47.58,-3.02,forecast';

test.use({ serviceWorkers: 'block' });

function stretch(from: number, to: number): Buffer {
  const out = Buffer.alloc(to - from + 1);
  for (const s of STRETCHES) {
    const start = Math.max(from, s.from);
    const end = Math.min(to + 1, s.from + s.bytes.length);
    if (start < end) s.bytes.copy(out, start - from, start - s.from, end - s.from);
  }
  return out;
}

/** The 9 km files of ECMWF alone are published; every hour is the same file. */
async function mapFiles(page: Page, lost: (file: string) => boolean = () => false) {
  const files = new Set<string>();
  await page.route(/openmeteo\.s3\.amazonaws\.com/, async (route) => {
    const request = route.request();
    const url = request.url();
    if (!url.includes('/ecmwf_ifs/')) return route.fulfill({ status: 404, headers: CORS });
    if (url.endsWith('.json')) {
      const start = Math.floor(Date.now() / (12 * HOUR)) * 12 * HOUR;
      return route.fulfill({ headers: CORS, json: { reference_time: new Date(start).toISOString(), completed: true, variables: ['wind_u_component_10m', 'wind_v_component_10m', 'wind_gusts_10m'], valid_times: Array.from({ length: 91 }, (_, i) => new Date(start + i * HOUR).toISOString()) } });
    }
    files.add(url);
    if (lost(url)) return route.fulfill({ status: 503, headers: CORS });
    if (request.method() === 'HEAD') return route.fulfill({ headers: { ...CORS, 'content-length': String(size) } });
    const [from, to] = request.headers().range.slice(6).split('-').map(Number);
    await route.fulfill({ status: 206, headers: CORS, contentType: 'application/octet-stream', body: stretch(from, to) }).catch(() => undefined);
  });
  return files;
}

async function refuse(page: Page) {
  const state = { refusing: true };
  await page.route(/(api|marine-api|ensemble-api)\.open-meteo\.com\/v1\//, (route) => (state.refusing ? route.fulfill({ status: 429, headers: { 'access-control-allow-origin': '*' }, json: { error: true, reason: 'Daily API request limit exceeded. Please try again tomorrow.' } }) : route.fallback()));
  return state;
}

test('a refused place shows the wind of the map, said as such, then the forecast when it is back', async ({ page }) => {
  const service = await refuse(page);
  const files = await mapFiles(page);
  await page.clock.install();
  await page.goto(PLACE);
  const wind = page.locator('.point-panel .map-wind');
  await expect(wind.locator('td .observed__speed')).toHaveCount(18);
  // One file for each of nine hours, no more
  expect(files.size).toBe(9);
  await expect(wind).toContainText(/ECMWF \(run/);
  await expect(wind).toContainText(/refuse la prévision détaillée.*vers/);
  await expect(wind.locator('.observed__speed').first()).toHaveText(/^\d+\s*nd$/);
  await expect(page.locator('.point-panel .today__tile')).toBeHidden();
  // Said once, in the panel
  await expect(page.locator('.notice')).toHaveCount(0);

  await wind.getByRole('button', { name: 'Réessayer' }).click();
  await expect(wind).toContainText('Toujours refusée');
  await expect(wind.locator('td .observed__speed')).toHaveCount(18);

  service.refusing = false;
  await page.clock.fastForward('11:00');
  await expect(page.locator('.point-panel .today__tile')).toContainText('nd');
  await expect(wind).toHaveCount(0);
});

test('an hour that cannot be read is missing, not calm', async ({ page }) => {
  await refuse(page);
  let first = '';
  await mapFiles(page, (url) => {
    first ||= url;
    return url !== first && url.endsWith('00.om') && /T(0[0-9]|1[01])/.test(url);
  });
  await page.goto(PLACE);
  const wind = page.locator('.point-panel .map-wind');
  await expect(wind.getByText('pas de valeur').first()).toBeVisible();
  await expect(wind.locator('table')).toHaveAttribute('aria-busy', 'false');
  await expect(wind.locator('td', { hasText: /^0\s*nd/ })).toHaveCount(0);
});

test('a forecast kept on the device goes before the wind of the map', async ({ page }) => {
  await mapFiles(page);
  await page.clock.install();
  await page.goto(PLACE);
  await expect(page.locator('.point-panel .today__tile')).toContainText('nd');
  await refuse(page);
  await page.clock.fastForward('03:00:00');
  await page.reload();
  await expect(page.locator('.point-panel .tab-stale').first()).toContainText('Données hors ligne');
  await expect(page.locator('.point-panel .today__tile')).toContainText('nd');
  await expect(page.locator('.point-panel .map-wind')).toHaveCount(0);
});

test('without the map files either, the refusal alone is said', async ({ page }) => {
  await refuse(page);
  await page.route(/openmeteo\.s3\.amazonaws\.com/, (route) => route.abort());
  await page.goto(PLACE);
  await expect(page.locator('.point-panel').getByText('Open-Meteo limite temporairement les requêtes')).toBeVisible();
  await expect(page.locator('.point-panel .map-wind')).toHaveCount(0);
});

for (const width of [390, 1400]) {
  test(`the card of the home port shows the wind of the map too, then the forecast when it is back: ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    const service = await refuse(page);
    await mapFiles(page);
    await page.addInitScript(() => localStorage.setItem('kornog.home.v1', JSON.stringify({ name: 'Quiberon', lat: 47.58, lon: -3.02 })));
    await page.clock.install();
    await page.goto('./');
    const wind = page.locator('.home .map-wind');
    await expect(wind.locator('td .observed__speed')).toHaveCount(18);
    // The wind of now is in sight without a gesture
    await expect(wind.locator('td .observed__speed').first()).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.home .today__tile')).toBeHidden();
    // Said once, in the card
    await expect(page.locator('.notice', { hasText: 'limite temporairement' })).toHaveCount(0);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/home-refused-${width}.png` });
    await wind.getByRole('button', { name: 'Réessayer' }).click();
    await expect(wind).toContainText('Toujours refusée');
    await expect(wind.locator('td .observed__speed')).toHaveCount(18);
    service.refusing = false;
    await page.clock.fastForward('11:00');
    await expect(page.locator('.home .today__tile')).toContainText('nd');
    await expect(wind).toHaveCount(0);
  });
}
