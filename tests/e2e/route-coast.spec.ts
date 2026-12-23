import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from './fixtures';

// The way round the coast on the real basemap tiles: two points either side of the Crozon peninsula,
// whose straight line crosses it. The forecast is mocked: a steady 12 kn from the south-west.

// The service worker fetches tiles itself, out of reach of page.route
test.use({ serviceWorkers: 'block' });

const H = 3600;
const T0 = Math.floor(Date.now() / 3_600_000) * H - 6 * H;

async function mockForecast(page: Page) {
  await page.route(/open-meteo\.com\/v1\/(forecast|marine)/, (route) => {
    const url = new URL(route.request().url());
    const lats = (url.searchParams.get('latitude') ?? '0').split(',');
    const lons = (url.searchParams.get('longitude') ?? '0').split(',');
    const vars = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const time = Array.from({ length: 16 * 24 }, (_, i) => T0 + i * H);
    const value = (name: string) => (/current_velocity/.test(name) ? 0.2 : /direction/.test(name) ? 225 : /gusts/.test(name) ? 8 : /wind_speed/.test(name) ? 6 : 9);
    const one = (i: number) => ({ latitude: Number(lats[i]), longitude: Number(lons[i]), utc_offset_seconds: 0, hourly: Object.fromEntries([['time', time], ...vars.map((v) => [v, time.map(() => value(v))])]) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(lats.length > 1 ? lats.map((_, i) => one(i)) : one(0)) });
  });
}

/** Brest roads and Douarnenez bay, as a GPX import: exact points whatever the size of the map. */
async function lay(page: Page, points = [[48.33, -4.45], [48.13, -4.4]]) {
  await page.locator('.toolbar [data-tool="route"]').click();
  await page.locator('.route__file[accept*=".gpx"]').setInputFiles({
    name: 'r.gpx',
    mimeType: 'application/gpx+xml',
    buffer: Buffer.from(`<gpx xmlns="http://www.topografix.com/GPX/1/1"><rte>${points.map(([la, lo]) => `<rtept lat="${la}" lon="${lo}"/>`).join('')}</rte></gpx>`)
  });
  await expect(page.locator('.tool__point')).toHaveCount(points.length);
}

/** Travel modes, polars and the coast are one level down. */
const openAdvanced = (page: Page) => page.getByTestId('route-advanced').locator('summary').first().click();

async function open(page: Page) {
  await mockForecast(page);
  await page.goto('./?c=48.22,-4.5,10');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
}

const rtept = async (page: Page) => {
  const more = page.getByTestId('route-more');
  if (!(await more.evaluate((d: HTMLDetailsElement) => d.open))) await more.locator('summary').first().click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('a[data-export="gpx"]').click()]);
  const text = await readFile((await dl.path())!, 'utf8');
  return { text, points: [...text.matchAll(/<rtept lat="([-\d.]+)" lon="([-\d.]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]) };
};

test('a leg across land is deviated by default, everywhere the route is used, and the user’s points stay', async ({ page }) => {
  await open(page);
  await lay(page);
  const coast = page.getByTestId('route-coast');
  await expect(coast).toContainText('Tracé dévié pour contourner la côte');
  await expect(page.locator('.tool__point')).toHaveCount(2);
  // The way round keeps off the rocks and cardinals of the Toulinguet too: none is left to report
  await expect(coast).toContainText('tenir compte des dangers connus d’OpenStreetMap');
  await expect(coast).toContainText('Aucun danger connu d’OpenStreetMap');
  await expect(coast).not.toContainText('Danger, tronçon');
  const gpx = await rtept(page);
  expect(gpx.points.length).toBeGreaterThan(3);
  expect(gpx.text).toContain('<name>Point 1a</name>');
  // West of the Pointe de Pen-Hir
  expect(Math.min(...gpx.points.map((p) => p[1]))).toBeLessThan(-4.62);

  await expect(page.getByRole('heading', { name: 'Plan de passage' })).toBeVisible();
  await expect(page.locator('.plan__go').first()).toHaveText('→1a');
  await page.locator('.plan__assumptions:visible > summary').click();
  await expect(page.locator('.route__caution:visible').first()).toContainText('fonds, roches, balisage, ponts, écluses');
  expect((await rtept(page)).text).toContain('<time>');
});

test('switched off, the straight leg is kept and reported as crossing land', async ({ page }) => {
  await open(page);
  await lay(page);
  await expect(page.getByTestId('route-coast')).toContainText('Tracé dévié');
  await openAdvanced(page);
  await page.getByLabel('Contourner la côte automatiquement').uncheck();
  await expect(page.getByTestId('route-coast')).toContainText('traverse la terre');
  expect((await rtept(page)).points).toHaveLength(2);
});

test('the optimised route goes round too', async ({ page }) => {
  await open(page);
  await lay(page);
  await page.locator('[data-choice="fast"]').click();
  await expect(page.locator('[data-choice="fast"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-choice="fast"]')).toHaveAttribute('data-state', 'ready');
  await page.locator('.plan__assumptions:visible > summary').click();
  await expect(page.locator('.route__caution:visible').first()).toContainText('trait de côte du fond de carte évité');
  expect(Math.min(...(await rtept(page)).points.map((p) => p[1]))).toBeLessThan(-4.62);
});

test('the distance from the coast is chosen, kept, and said to be reduced where it was', async ({ page }) => {
  await open(page);
  // From the port of Brest, through the Goulet, to Douarnenez
  await lay(page, [[48.3789, -4.49], [48.097, -4.33]]);
  const coast = page.getByTestId('route-coast');
  await expect(coast).toContainText('Distance à la côte réduite sous 0,25 NM');
  await expect(coast).toContainText('près du départ');
  await expect(coast).toContainText('près de l’arrivée');
  const west = async () => Math.min(...(await rtept(page)).points.map((p) => p[1]));
  const near = await west();
  await openAdvanced(page);
  await page.getByRole('combobox', { name: 'Distance à la côte' }).selectOption('1');
  await expect(coast).toContainText('Distance à la côte réduite sous 1 NM');
  expect(await west()).toBeLessThan(near - 0.005);
  await expect(page.getByRole('heading', { name: 'Plan de passage' })).toBeVisible();
  await expect(page.locator('body')).toContainText('s’en écarte de 1 NM, sauf aux endroits signalés');
  // The route is in the address: a reload opens it again by itself
  await page.reload();
  await openAdvanced(page);
  await expect(page.getByRole('combobox', { name: 'Distance à la côte' })).toHaveValue('1');
});

test('without the tiles, routing works and says the coast was not checked', async ({ page }) => {
  await page.route(/tiles\.openfreemap\.org\/planet/, (r) => r.abort());
  await open(page);
  await lay(page);
  await expect(page.getByTestId('route-coast')).toContainText('Côte non vérifiée');
  await expect(page.getByRole('heading', { name: 'Plan de passage' })).toBeVisible();
  await page.locator('.plan__assumptions:visible > summary').click();
  await expect(page.locator('.route__caution:visible').first()).toContainText('côte non vérifiée');
});

test('an imported route is fitted in the part of the map the panel leaves free', async ({ page }) => {
  await open(page);
  // West to east, wider than high: the fit is ruled by the width left beside the panel
  const ends = [[48.3, -5.0], [48.3, -4.2]];
  await lay(page, ends);
  // The view is mirrored to the address once the camera has settled
  await expect.poll(() => new URL(page.url()).searchParams.get('c'), { timeout: 10_000 }).not.toBe('48.22,-4.5,10');
  await page.waitForTimeout(1200);
  const [, lon, zoom] = new URL(page.url()).searchParams.get('c')!.split(',').map(Number);
  const map = (await page.locator('canvas.maplibregl-canvas').boundingBox())!;
  const panel = (await page.locator('section.tool').boundingBox())!;
  const x = (l: number) => map.x + map.width / 2 + ((l - lon) * 512 * 2 ** zoom) / 360;
  for (const [, l] of ends) {
    const px = x(l);
    expect(px).toBeGreaterThan(map.x + 40);
    expect(px).toBeLessThan(map.x + map.width - 40);
    expect(px < panel.x - 20 || px > panel.x + panel.width + 20, `end at ${Math.round(px)} px is under the panel (${Math.round(panel.x)} to ${Math.round(panel.x + panel.width)})`).toBe(true);
  }
});
