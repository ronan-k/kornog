import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './fixtures';
import { mockBasemap } from './mock-basemap';
import { BUILTIN_POLARS } from '../../src/tools/polars';
import { HOUR, record, upwindAngle, type Leg } from '../unit/lived-helpers';

// « Régate idéale »: a coastal race recorded in the logbook, by a boat at 85 % of what her crew setting allows.

test.use({ serviceWorkers: 'block', permissions: ['geolocation'], geolocation: { latitude: 48.2, longitude: -5.1 } });

const DAY = 24 * HOUR;
const BOAT = BUILTIN_POLARS[1];
const WIND = { kn: 12, from: 270 };
const a = upwindAngle(BOAT, WIND.kn);
/** Up the wind to a mark, across, and back, west of the coast of the test basemap. */
const RACE: Leg[] = [{ twa: a, min: 25 }, { twa: -a, min: 25 }, { twa: a, min: 25 }, { twa: -a, min: 25 }, { twa: 95, min: 40 }, { twa: 160, min: 25 }, { twa: -160, min: 25 }];
const morning = (daysAgo: number) => Math.floor(Date.now() / DAY - daysAgo) * DAY + 9 * HOUR;

interface Options {
  daysAgo?: number;
  share?: number;
  legs?: Leg[];
  boat?: boolean;
  lang?: string;
  /** Knots; null leaves the weather service of the tests answer. */
  wind?: number | null;
}

async function open(page: Page, o: Options = {}) {
  await mockBasemap(page);
  const { wind = WIND.kn } = o;
  if (wind !== null)
    await page.route(/open-meteo\.com\/v1\/(forecast|marine)\?.*start_date/, (route) => {
      const q = new URL(route.request().url()).searchParams;
      const start = Date.parse(q.get('start_date')!) / 1000;
      const time = Array.from({ length: 48 }, (_, i) => start + i * 3600);
      const value: Record<string, number> = { wind_speed_10m: wind, wind_direction_10m: WIND.from, ocean_current_velocity: 0, ocean_current_direction: 0 };
      const hourly = Object.fromEntries([['time', time], ...q.get('hourly')!.split(',').map((k) => [k, time.map(() => value[k])])]);
      return route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(q.get('latitude')!.split(',').map(() => ({ hourly }))) });
    });
  const points = record({ polar: BOAT, share: 0.85 * (o.share ?? 0.85), wind: WIND, t0: morning(o.daysAgo ?? 2), legs: o.legs ?? RACE, at: { lat: 48.2, lon: -5.1 } });
  await page.addInitScript(
    ([log, polar, lang]) => {
      if (localStorage.getItem('kornog.logbook')) return;
      localStorage.setItem('kornog.logbook', log);
      if (polar) localStorage.setItem('kornog.polar.v1', polar);
      if (lang) localStorage.setItem('kornog.lang.v1', lang);
    },
    [JSON.stringify({ recording: false, points: points.map((p) => [p.lat, p.lon, p.t]) }), o.boat === false ? '' : JSON.stringify({ profile: BOAT.id, chosen: true, efficiency: 0.85 }), o.lang ?? ''] as const
  );
  await page.goto('./?c=48.2,-5.1,9');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  const tools = page.getByRole('button', { name: /^(Outils|Tools)$/ });
  // The buttons come a moment after the map
  await expect(tools.or(page.locator('.toolbar [data-tool]')).filter({ visible: true }).first()).toBeVisible();
  if (await tools.isVisible()) await tools.click();
  await page.getByTestId('live-position').click();
  const toggle = page.getByTestId('live-toggle');
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await page.locator('.live__more > summary', { hasText: /Journal de bord|Logbook/ }).click();
  await page.getByTestId('log-ideal').click();
  await expect(page.getByTestId('ideal')).toBeVisible();
}

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const settled = (page: Page) => page.waitForTimeout(900);

test('after a race: the gap, its doubt, and where the time went', async ({ page }) => {
  await open(page);
  await shot(page, 'desktop-question');
  await page.getByTestId('ideal-go').click();
  await expect(page.getByTestId('ideal-gap')).toHaveText(/^Environ \d+\smin perdues sur la route idéale$/);
  await expect(page.getByTestId('ideal-gap')).toBeFocused();
  await expect(page.getByTestId('ideal-doubt')).toContainText('pas mesuré sur l’eau');
  await expect(page.locator('.ideal__warn')).toHaveCount(0);
  await expect(page.locator('.ideal-mark')).toHaveText(['D', '1', '2', 'A']);
  const losses = page.getByTestId('ideal-losses').getByRole('button');
  expect(await losses.count()).toBeGreaterThanOrEqual(2);
  expect(await losses.count()).toBeLessThanOrEqual(3);
  await expect(losses.first()).toContainText('de vitesse');
  await settled(page);
  await shot(page, 'desktop-answer');
  await losses.first().click();
  await expect(losses.first()).toHaveAttribute('aria-pressed', 'true');
  await settled(page);
  await shot(page, 'desktop-loss');
  await page.getByTestId('log-ideal').click();
  await expect(page.locator('.ideal-mark')).toHaveCount(0);
});

test('a race of last season is read from the archive of forecasts', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (r) => {
    if (/start_date/.test(r.url())) asked.push(new URL(r.url()).hostname);
  });
  await open(page, { daysAgo: 200, wind: null });
  await page.getByTestId('ideal-go').click();
  await expect(page.getByTestId('ideal-gap')).toBeVisible();
  expect(asked.filter((x) => x.startsWith('historical'))).toHaveLength(1);
  expect(asked.length).toBeLessThanOrEqual(2);
});

test('what cannot be compared is refused with the reason', async ({ page }) => {
  await open(page, { wind: 3 });
  await page.getByTestId('ideal-go').click();
  await expect(page.getByTestId('ideal-result')).toContainText('Presque pas de vent');
  await expect(page.getByTestId('ideal-go')).toBeVisible();
  await shot(page, 'desktop-calm');
});

test('without a boat the picker comes first', async ({ page }) => {
  await open(page, { boat: false });
  await expect(page.getByTestId('ideal')).toContainText('Choisissez d’abord votre bateau');
  await page.getByTestId('ideal').getByRole('button').click();
  await expect(page.locator('dialog.boats')).toBeVisible();
});

for (const [width, height, scheme, lang] of [[390, 844, 'light', ''], [320, 640, 'light', ''], [390, 844, 'dark', 'en']] as const)
  test(`on a phone ${width} px wide, ${scheme} ${lang}, all of it fits`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await open(page, { lang });
    const name = `phone-${width}-${scheme}`;
    await shot(page, `${name}-question`);
    await page.getByTestId('ideal-go').click();
    await expect(page.getByTestId('ideal-gap')).toBeVisible();
    await settled(page);
    await shot(page, `${name}-answer`);
    const ideal = page.getByTestId('ideal');
    await ideal.locator('.ideal__loss').first().click();
    await settled(page);
    await shot(page, `${name}-loss`);
    await page.getByTestId('ideal-map').click();
    await expect(page.locator('.live')).toHaveClass(/is-collapsed/);
    await expect(page.getByTestId('live-toggle')).toBeFocused();
    await settled(page);
    await shot(page, `${name}-map`);
    await page.getByTestId('live-toggle').click();
    await expect(page.getByTestId('ideal-gap')).toBeVisible();
    for (const s of await ideal.locator('.ideal__more > summary').all()) await s.click();
    await ideal.getByTestId('ideal-marks').scrollIntoViewIfNeeded();
    await shot(page, `${name}-marks`);
    expect(await page.locator('.live').evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
    for (const b of await ideal.locator('button, summary, input').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await new AxeBuilder({ page }).include('.ideal').analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
  });
