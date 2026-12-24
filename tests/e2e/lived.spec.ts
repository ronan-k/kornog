import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './fixtures';
import { decodeBoats } from '../../src/tools/boats';
import type { TrackPoint } from '../../src/tools/logbook';
import { beat, HOUR, record, upwindAngle, type Leg } from '../unit/lived-helpers';

// « Vitesse mesurée »: three recorded sails of a J/109 at 80 % of her certificate, in a stream of 1.5 kn.

test.use({ serviceWorkers: 'block' });

const J109 = decodeBoats(JSON.parse(readFileSync('public/boats/boats.json', 'utf8'))).find((b) => b.model === 'J/109')!.polar();
const DAY = 24 * HOUR;
const WIND = { kn: 12, from: 270 };
const STREAM = { kn: 1.5, to: 200 };
const morning = (daysAgo: number) => Math.floor(Date.now() / DAY - daysAgo) * DAY + 9 * HOUR;

function tracks(days: number[], share = 0.8, legs: Leg[] = [...beat(upwindAngle(J109, 12)), { twa: 95, min: 30 }]): TrackPoint[] {
  return days.flatMap((d, i) => record({ polar: J109, share, wind: WIND, stream: () => STREAM, t0: morning(d), legs, seed: i + 1 }));
}

/** The boat chosen, the sails in the logbook, and Open-Meteo answering for the past days. */
async function open(page: Page, points: TrackPoint[], o: { network?: boolean; lang?: string } = {}) {
  await page.route(/open-meteo\.com\/v1\/(forecast|marine)/, (route) => {
    const q = new URL(route.request().url()).searchParams;
    if (o.network === false && q.get('start_date')) return route.abort();
    const start = q.get('start_date') ? Date.parse(q.get('start_date')!) : Date.now() - DAY;
    const time = Array.from({ length: 72 }, (_, i) => Math.floor(start / HOUR) * 3600 + i * 3600);
    const value: Record<string, number> = { wind_speed_10m: WIND.kn, wind_direction_10m: WIND.from, wind_gusts_10m: 15, ocean_current_velocity: STREAM.kn, ocean_current_direction: STREAM.to };
    const one = { latitude: 47.3, longitude: -3.4, utc_offset_seconds: 0, timezone: 'GMT', hourly: Object.fromEntries([['time', time], ...(q.get('hourly') ?? '').split(',').map((k) => [k, time.map(() => value[k] ?? 5)])]) };
    const n = (q.get('latitude') ?? '').split(',').length;
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(n > 1 ? Array.from({ length: n }, () => one) : one) });
  });
  await page.addInitScript(
    ([polar, log, lang]) => {
      if (localStorage.getItem('kornog.logbook')) return;
      localStorage.setItem('kornog.logbook', log);
      localStorage.setItem('kornog.polar.v1', polar);
      if (lang) localStorage.setItem('kornog.lang.v1', lang);
    },
    [JSON.stringify({ profile: J109.id, boats: [J109], efficiency: 0.85 }), JSON.stringify({ recording: false, points: points.map((p) => [p.lat, p.lon, p.t]) }), o.lang ?? ''] as const
  );
  await page.goto('./?c=47.3,-3.4,9');
  await picker(page);
}

async function picker(page: Page) {
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  const tools = page.getByRole('button', { name: /^(Outils|Tools)$/ });
  // The buttons come a moment after the map
  await expect(tools.or(page.locator('.toolbar [data-tool]')).filter({ visible: true }).first()).toBeVisible();
  if (await tools.isVisible()) await tools.click();
  await page.locator('.toolbar [data-tool="route"]').click();
  await page.getByTestId('my-boat').click();
}

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test('three sails give the figure; one tap applies it, a reload keeps it, one tap goes back', async ({ page }) => {
  await open(page, tracks([9, 6, 3]));
  const lived = page.getByTestId('lived');
  await expect(lived).toContainText(/Au près, 8 à 14\snd\s: (79|80|81)\s% du certificat/);
  await expect(lived).toContainText(/3 sorties/);
  await shot(page, 'desktop-figure');
  await lived.getByRole('button', { name: 'Appliquer à tous les calculs' }).click();
  await expect(lived).toContainText('Appliquée à tous les calculs.');
  await expect(lived.getByRole('button', { name: /Revenir au réglage/ })).toBeFocused();
  await expect(page.locator('.boats__crew input:checked')).toHaveCount(0);
  await shot(page, 'desktop-applied');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('my-boat')).toContainText('vitesse mesurée');
  await shot(page, 'desktop-route');
  await page.reload();
  await picker(page);
  await lived.getByRole('button', { name: /Revenir au réglage/ }).click();
  await expect(page.locator('.boats__crew input:checked')).toHaveValue('club');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('my-boat')).toContainText('équipage club');
});

for (const [width, height, scheme, lang] of [[390, 844, 'light', ''], [320, 640, 'light', ''], [390, 844, 'dark', 'en']] as const)
  test(`on a phone ${width} px wide, ${scheme} ${lang}, everything fits and is reachable`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    // Faster than the certificate: the question shows too
    await open(page, tracks([9, 6, 3], 1.06), { lang });
    const dialog = page.locator('dialog.boats');
    const lived = page.getByTestId('lived');
    await expect(lived.locator('.lived__figure').first()).toBeVisible();
    await shot(page, `phone-${width}-${scheme}-figure`);
    await lived.locator('.btn--primary').click();
    await expect(lived.locator('.lived__ask')).toBeVisible();
    await shot(page, `phone-${width}-${scheme}-question`);
    // The answer that has the focus is in sight, above the crew
    const answer = (await lived.locator('.lived__ask .btn--primary').boundingBox())!;
    expect(answer.y + answer.height).toBeLessThanOrEqual((await page.locator('.boats__crew').boundingBox())!.y);
    await lived.locator('summary').click();
    await lived.locator('.lived__how .btn').scrollIntoViewIfNeeded();
    await shot(page, `phone-${width}-${scheme}-how`);
    expect(await dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
    for (const b of await lived.locator('button, summary').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await new AxeBuilder({ page }).include('.lived').analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
  });

test('two sails say what is missing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, tracks([6, 3]));
  await expect(page.getByTestId('lived')).toContainText(/Au près, 8 à 14\snd\s: encore 1 sortie/);
  await expect(page.getByRole('button', { name: 'Appliquer à tous les calculs' })).toHaveCount(0);
  await shot(page, 'phone-missing');
});

test('without a network nothing is invented', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, tracks([6, 3]), { network: false });
  await expect(page.getByTestId('lived')).toContainText('il faut une connexion');
  await shot(page, 'phone-offline');
});
