import { readFile } from 'node:fs/promises';
import { haversine, KM_PER_NM, pathLength, samplePolyline, type LatLon } from '../../src/tools/geo';
import { LAND, stateAt, type LandGrid } from '../../src/tools/routing/land-grid';
import { decodeWater, paintTile } from '../../src/tools/routing/land-tiles';
import { OCEAN_PASSAGES } from '../../src/tools/routing/ocean-passages';
import { expect, test, type Page } from './fixtures';

// Ocean crossings on the real basemap tiles, with the weather of the tests: the way by water, the
// period of arrival, the canals named, and what the weather costs.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 120_000 });

const NOW = Date.UTC(2026, 11, 23, 14);
const HOUAT = '47.393,-2.955,Houat';

async function open(page: Page, trajet: string, more = '') {
  await page.clock.setFixedTime(NOW);
  await page.goto(`./?c=30,-30,3&trajet=${encodeURIComponent(trajet)}${more}`);
  await expect(page.getByTestId('route-ocean')).toBeVisible({ timeout: 90_000 });
}

/** The track as it leaves the app, and the file itself. */
async function exported(page: Page): Promise<{ text: string; path: LatLon[] }> {
  const more = page.getByTestId('route-more');
  if (!(await more.evaluate((d: HTMLDetailsElement) => d.open))) await more.locator('summary').first().click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('a[data-export="gpx"]').click()]);
  const text = await readFile((await dl.path())!, 'utf8');
  return { text, path: [...text.matchAll(/<rtept lat="([-\d.]+)" lon="([-\d.]+)"/g)].map((m) => ({ lat: Number(m[1]), lon: Number(m[2]) })) };
}

/** Coastline of a zoom the search of the open sea does not read, about 600 m a cell. */
const ZOOM = 7;
const WORLD = 2 ** 16;
const charts = new Map<string, Promise<LandGrid>>();
function chart(template: string, x: number, y: number): Promise<LandGrid> {
  const key = `${x}/${y}`;
  const read = async () => {
    const n = WORLD / 2 ** ZOOM;
    const g: LandGrid = { world: WORLD, x0: x * n, y0: y * n, w: n, h: n, cells: new Uint8Array(n * n) };
    const r = await fetch(template.replace('{z}', String(ZOOM)).replace('{x}', String(x)).replace('{y}', String(y)));
    if (!r.ok) throw new Error(`tile ${key}: ${r.status}`);
    const shapes = decodeWater(new Uint8Array(await r.arrayBuffer()));
    if (shapes) paintTile(g, ZOOM, x, y, shapes);
    return g;
  };
  return charts.get(key) ?? charts.set(key, read()).get(key)!;
}

/** Places of the track on land; the canals and the last miles of each port are judged by finer checks. */
async function onLand(page: Page, path: LatLon[]): Promise<string[]> {
  const template = await page.evaluate(async () => ((await (await fetch('https://tiles.openfreemap.org/planet')).json()) as { tiles: string[] }).tiles[0]);
  const canals = OCEAN_PASSAGES.filter((p) => p.canal).flatMap((p) => samplePolyline(p.track, 5));
  const out: string[] = [];
  for (const s of samplePolyline(path, 2)) {
    if (haversine(s, path[0]) < 20 || haversine(s, path[path.length - 1]) < 20 || canals.some((c) => haversine(c, s) < 8)) continue;
    const n = 2 ** ZOOM;
    const x = Math.floor(((s.lon + 540) % 360) / 360 * n + n / 2) % n;
    const r = (s.lat * Math.PI) / 180;
    const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
    if (stateAt(await chart(template, x, y), s) === LAND) out.push(`${s.lat.toFixed(2)},${s.lon.toFixed(2)}`);
  }
  return out;
}

const spent = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem('kornog.budget.v1') ?? '{"e":[]}') as { e: { c: number }[] }).e.reduce((sum, x) => sum + x.c, 0));

interface Crossing {
  name: string;
  trajet: string;
  /** Distance expected, NM. */
  nm: [number, number];
  says: string[];
  silent?: string;
}
const CROSSINGS: Crossing[] = [
  { name: 'Houat – Horta', trajet: `${HOUAT};38.533,-28.62,Horta`, nm: [1230, 1290], says: [], silent: 'canal' },
  { name: 'Cannes – Miami', trajet: '43.545,7.02,Cannes;25.765,-80.14,Miami', nm: [4500, 4750], says: ['détroit de Gibraltar'], silent: 'canal' },
  { name: 'Houat – Oakland', trajet: `${HOUAT};37.797,-122.33,Oakland`, nm: [7600, 8100], says: ['canal de Panama', 'transit à réserver'] },
  { name: 'Houat – Auckland', trajet: `${HOUAT};-36.835,174.78,Auckland`, nm: [10_900, 11_400], says: ['canal de Panama', 'transit à réserver'] },
  { name: 'Carnac – Tunis, near in a straight line and a crossing by water', trajet: '47.57,-3.03,Carnac;36.82,10.32,Tunis', nm: [1700, 1900], says: ['détroit de Gibraltar'], silent: 'canal' }
];

for (const c of CROSSINGS)
  test(`${c.name}: a way by water, a period of arrival, and few weather calls`, async ({ page }) => {
    await open(page, c.trajet);
    const plan = page.getByTestId('route-ocean');
    const card = page.locator('.route-choice[data-choice="short"]');
    await expect(card).toHaveAttribute('data-state', 'ready');
    await expect(card).toContainText(/\d+ à \d+ jours/);
    await expect(page.locator('.route-choice')).toHaveCount(1);
    for (const text of c.says) await expect(plan).toContainText(text);
    if (c.silent) await expect(plan).not.toContainText(c.silent);
    await expect(plan).toContainText(/Arrivéevers le \d+(er)? \S+/);
    await expect(plan).toContainText('simple tendance après le 30 déc.');
    // The only hour told is that of the departure
    expect((await plan.locator('.plan__stats, .ocean__line, .ocean__canal').allInnerTexts()).join(' ').match(/\d\d:\d\d/g)).toHaveLength(1);
    expect(await spent(page)).toBeLessThan(45);
    const { text, path } = await exported(page);
    expect(text).not.toContain('<time>');
    const nm = pathLength(path) / KM_PER_NM;
    expect(nm).toBeGreaterThan(c.nm[0]);
    expect(nm).toBeLessThan(c.nm[1]);
    expect(path.every((p) => Math.abs(p.lon) <= 180)).toBe(true);
    expect(await onLand(page, path)).toEqual([]);
  });

test('a departure past the forecast asks for no weather and says so', async ({ page }) => {
  await open(page, `${HOUAT};38.533,-28.62,Horta@2027-02-10T09:00:00.000Z`);
  await expect(page.getByTestId('route-ocean')).toContainText('sans aucune météo');
  expect(await spent(page)).toBe(0);
});

test('without the coast of the world there is no answer, only a way to ask again', async ({ page }) => {
  await page.route(/tiles\.openfreemap\.org\/planet\/.*\/1\/\d+\/\d+\.pbf/, (r) => r.abort());
  await page.clock.setFixedTime(NOW);
  await page.goto(`./?c=30,-30,5&trajet=${encodeURIComponent(CROSSINGS[1].trajet)}`);
  await expect(page.locator('.route-choice[data-choice="short"]')).toHaveAttribute('data-state', 'failed', { timeout: 90_000 });
  await expect(page.locator('.route__shown, .tool').getByRole('alert').first()).toContainText('aucune route par mer');
  await expect(page.getByRole('button', { name: 'Réessayer' }).first()).toBeVisible();
});

test('on a small phone, in English', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.addInitScript(() => localStorage.setItem('kornog.lang.v1', 'en'));
  await open(page, CROSSINGS[2].trajet);
  await expect(page.getByTestId('route-ocean')).toContainText('Goes through the Panama Canal');
  await expect(page.locator('.route-choice')).toContainText('via the Panama Canal');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
