import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';

// The weather of the part of the map in view comes before the rest of the world. The weather server
// is played by a published file emptied of everything but its index and Brittany.

const FILE = gunzipSync(readFileSync(resolve('tests/fixtures/om/precipitation-probability.view.om.gz')));
const BLOCK = 256 * 1024;
const CORS = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range' };
const HOUR = 3_600_000;

test.use({ serviceWorkers: 'block' });

/** Every hour is the same file; the bytes only the whole world needs are held until `release`. */
async function weatherServer(page: Page) {
  let release = () => undefined as void;
  const held = new Promise<void>((r) => (release = r));
  let stalled = false;
  await page.route(/openmeteo\.s3\.amazonaws\.com/, async (route) => {
    const request = route.request();
    if (/\.json$/.test(request.url())) {
      const start = Math.floor(Date.now() / (12 * HOUR)) * 12 * HOUR;
      const body = JSON.stringify({ reference_time: new Date(start).toISOString(), completed: true, variables: ['precipitation_probability'], valid_times: Array.from({ length: 40 }, (_, i) => new Date(start + 3 * i * HOUR).toISOString()) });
      return route.fulfill({ contentType: 'application/json', headers: CORS, body });
    }
    if (request.method() === 'HEAD') return route.fulfill({ headers: { ...CORS, 'content-length': String(FILE.length) } });
    const [from, to] = (request.headers().range ?? 'bytes=0-0').slice(6).split('-').map(Number);
    if (from < FILE.length - BLOCK || stalled) await held;
    await route.fulfill({ status: 206, headers: CORS, contentType: 'application/octet-stream', body: FILE.subarray(from, to + 1) }).catch(() => undefined);
  });
  return { release, stall: () => (stalled = true) };
}

test('the weather in view is there while the rest of the world is still loading', async ({ page }) => {
  const server = await weatherServer(page);
  await page.goto('./?couche=precipprob&c=48,-4,7');
  await expect(page.locator('main#map canvas.maplibregl-canvas')).toBeVisible();
  await expect(page.locator('.timeline')).toBeVisible();
  // Nothing says « loading » over a map that shows the weather; the bar alone tells of the rest
  await expect(page.locator('.start-note:visible')).toHaveCount(0);
  await expect(page.locator('main#map')).toHaveAttribute('aria-busy', 'true');
  // A value can be read under the pointer
  await page.mouse.move(700, 400);
  await page.mouse.move(702, 402);
  await expect(page.locator('.probe')).toContainText(/\d+\s*%/);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/view-first.png` });

  // The next hour does not come: the map says what it still shows
  server.stall();
  await page.getByRole('button', { name: /suivant/i }).first().click();
  await expect(page.locator('.still-note')).toHaveText('Encore à l’écran : l’heure précédente');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/still-shown.png` });
  server.release();
  await expect(page.locator('.still-note')).toBeHidden();
});

test('the runs and the first file are asked for before the map code has arrived', async ({ page }) => {
  await weatherServer(page);
  let release = () => undefined as void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route(/\/map-part[-.][^/]*js(\?|$)/, async (route) => {
    await gate;
    await route.continue().catch(() => undefined);
  });
  const index = page.waitForRequest((r) => /ecmwf_ifs025_ensemble\/.*\.om$/.test(r.url()) && !!r.headers().range);
  await page.goto('./?couche=precipprob&c=48,-4,7', { waitUntil: 'commit' });
  await index;
  release();
  await expect(page.locator('.timeline')).toBeVisible();
});
