import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from './fixtures';

// What three test sailors stumbled on in the route tool. The forecast is mocked: the wind builds
// from 6 to 12 m/s over two days, from the south-west, with gusts at 1.5 times the wind.

test.use({ serviceWorkers: 'block' });

const H = 3600;
const T0 = Math.floor(Date.now() / 3_600_000) * H - 6 * H;

async function open(page: Page, at = '47.45,-3.0,10', units?: string) {
  await page.route(/open-meteo\.com\/v1\/(forecast|marine)/, (route) => {
    const url = new URL(route.request().url());
    const lats = (url.searchParams.get('latitude') ?? '0').split(',');
    const lons = (url.searchParams.get('longitude') ?? '0').split(',');
    const vars = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const knots = url.searchParams.get('wind_speed_unit') === 'kn' ? 3600 / 1852 : 1;
    const time = Array.from({ length: 16 * 24 }, (_, i) => T0 + i * H);
    const wind = (i: number) => (6 + 6 * Math.min(1, i / 48)) * knots;
    const value = (name: string, i: number) => (/current_velocity/.test(name) ? 0.1 : /direction/.test(name) ? 225 : /gusts/.test(name) ? 1.5 * wind(i) : /wind_speed/.test(name) ? wind(i) : 9);
    const one = (k: number) => ({ latitude: Number(lats[k]), longitude: Number(lons[k]), utc_offset_seconds: 0, hourly: Object.fromEntries([['time', time], ...vars.map((v) => [v, time.map((_, i) => value(v, i))])]) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(lats.length > 1 ? lats.map((_, i) => one(i)) : one(0)) });
  });
  await page.goto(`./?c=${at}`);
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  if (units) {
    await page.getByRole('button', { name: 'Plus d’outils' }).click();
    await page.getByRole('button', { name: 'Réglages' }).click();
    await page.locator('dialog[open]').getByText('Beaufort', { exact: false }).first().click();
    await page.keyboard.press('Escape');
  }
}

async function lay(page: Page, points: [number, number][]) {
  await page.locator('.toolbar [data-tool="route"]').click();
  await page.locator('.route__file[accept*=".gpx"]').setInputFiles({
    name: 'r.gpx',
    mimeType: 'application/gpx+xml',
    buffer: Buffer.from(`<gpx xmlns="http://www.topografix.com/GPX/1/1"><rte>${points.map(([la, lo]) => `<rtept lat="${la}" lon="${lo}"/>`).join('')}</rte></gpx>`)
  });
  await expect(page.locator('.tool__point')).toHaveCount(points.length);
}

/** Points, exports and measure are one level down. */
const openMore = (page: Page) => page.getByTestId('route-more').locator('summary').first().click();

/** Off La Trinité to the east of Houat, open water. */
const TRIP: [number, number][] = [[47.52, -3.0], [47.35, -2.85]];
const text = async (page: Page, kind: string) => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator(`a[data-export="${kind}"]`).click()]);
  return readFile((await dl.path())!, 'utf8');
};

test('« Partir d’ici » then « Itinéraire vers ce lieu » keeps the departure', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
  const map = page.locator('.map canvas').first();
  await map.click({ position: { x: 700, y: 300 } });
  await expect(page.locator('.point-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Partir d’ici' }).click();
  await expect(page.locator('.tool__point')).toHaveCount(1);
  const start = await page.locator('.tool__coords').first().textContent();
  // Another place, opened while the route tool is closed (as the search does)
  await page.keyboard.press('Escape');
  await expect(page.locator('.tool__point')).toHaveCount(0);
  await map.click({ position: { x: 950, y: 500 } });
  await page.getByRole('button', { name: 'Itinéraire vers ce lieu' }).click();
  await expect(page.locator('.tool__point')).toHaveCount(2);
  await expect(page.locator('.tool__coords').first()).toHaveText(start!);
});

test('Escape right after « Partir d’ici » closes the route, even from the button just used', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
  await page.locator('.map canvas').first().click({ position: { x: 700, y: 300 } });
  await page.locator('[data-action="route-from"]').evaluate((b: HTMLButtonElement) => {
    b.focus();
    b.click();
    b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await expect(page.locator('.tool__point')).toHaveCount(0);
  await expect(page.locator('[data-tool="route"]')).toHaveAttribute('aria-pressed', 'false');
});

test('polar plan: one strongest wind, the boat named, a small boat on offer', async ({ page }) => {
  await open(page);
  await lay(page, TRIP);
  await expect(page.locator('.tool__total')).toContainText('Croiseur 36 pieds');
  await page.getByTestId('my-boat').click();
  await page.locator('dialog.boats').getByRole('button', { name: /^Petit voilier de 6 m environ/ }).click();
  const plan = page.locator('.plan').first();
  await expect(plan.locator('.plan__legs .plan__stats')).toContainText('Petit voilier de 6 m');
  const tile = (await plan.locator('.plan__stat', { hasText: 'Vent / rafales max' }).locator('dd').textContent())!;
  const [wind, gust] = tile.match(/\d+/g)!;
  await expect(page.locator('.route__notes')).toContainText(new RegExp(`Vent le plus fort ${wind}\\snd.*rafales jusqu’à ${gust}\\snd`));
});

test('an upwind leg says that its tacks are not checked against the coast', async ({ page }) => {
  await open(page);
  await lay(page, [[47.35, -2.85], [47.2, -3.05]]);
  await expect(page.locator('.route__notes')).toContainText('les bords eux-mêmes ne sont pas vérifiés contre la côte');
});

test('optimised route: gusts filled, turns not numbered as the user’s points, winds in Beaufort', async ({ page }) => {
  await open(page, undefined, 'bft');
  await lay(page, TRIP);
  // The default limits, 20 and 25 knots, are forces 5 and 6
  await page.getByTestId('route-advanced').locator('summary').click();
  await expect(page.getByTestId('route-advanced')).toContainText('Limites par défaut');
  await expect(page.getByLabel('Vent moyen max (Bft)')).toHaveValue('5');
  await expect(page.getByLabel('Rafales max (Bft)')).toHaveValue('6');
  await page.locator('[data-choice="fast"]').click();
  await expect(page.locator('[data-choice="fast"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-choice="fast"]')).toHaveAttribute('data-state', 'ready');
  const plan = page.locator('.plan:visible').first();
  await expect(plan.locator('.plan__stat', { hasText: 'Vent / rafales max' })).toContainText(/\d \/ \d\sBft/);
  await expect(plan.locator('.plan__go').last()).toHaveText('→2');
  await expect(plan.locator('thead')).toContainText('(Bft)');
  await openMore(page);
  const gpx = await text(page, 'gpx');
  // The arrival keeps the name it has in its field, whatever the number of turns before it
  const arrival = await page.getByRole('combobox', { name: 'Arrivée', exact: true }).inputValue();
  expect([...gpx.split('<rte>')[1].matchAll(/<name>([^<]*)</g)].at(-1)?.[1]).toBe(arrival);
  expect(gpx).not.toContain('<name>Point 3</name>');
  const [head, ...rows] = (await text(page, 'csv')).trim().split('\r\n');
  const col = head.split(';').indexOf('Rafales (Bft)');
  expect(col).toBeGreaterThan(0);
  for (const r of rows) expect(r.split(';')[col]).toMatch(/^\d+$/);
});

test('the best departure is looked for from the chosen date', async ({ page }) => {
  await open(page);
  await lay(page, TRIP);
  await page.getByRole('radio', { name: 'Choisir', exact: true }).click();
  const from = await page.evaluate(() => {
    const d = new Date(Date.now() + 2 * 86_400_000);
    d.setHours(9, 0, 0, 0);
    const input = [...document.querySelectorAll<HTMLInputElement>('input[type=datetime-local]')].find((x) => x.closest('label')!.textContent!.startsWith('Heure de départ'))!;
    input.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T09:00`;
    input.dispatchEvent(new Event('change'));
    return d.getTime();
  });
  await page.getByTestId('route-departures').click();
  const list = page.locator('.departures');
  await expect(list).toContainText('5 jours à partir du');
  const first = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' }).format(from);
  await expect(list.locator('details tbody th').first()).toContainText(first);
});

test('closing the route by mistake: « Annuler » brings the points back', async ({ page }) => {
  await open(page);
  await lay(page, TRIP);
  const before = await page.locator('.tool__coords').allTextContents();
  await page.getByRole('button', { name: 'Terminer' }).click();
  await expect(page.locator('.tool__point')).toHaveCount(0);
  await page.getByRole('button', { name: 'Annuler' }).click();
  await expect(page.locator('.tool__point')).toHaveCount(2);
  expect(await page.locator('.tool__coords').allTextContents()).toEqual(before);
});

test('navigation asked from the toolbar before the coast is checked waits for the way round', async ({ page }) => {
  // Across the Crozon peninsula, with slow tiles
  await page.route(/tiles\.openfreemap\.org\/planet\/.*pbf/, async (r) => {
    await new Promise((ok) => setTimeout(ok, 400));
    await r.continue();
  });
  await open(page, '48.22,-4.5,10');
  await lay(page, [[48.33, -4.45], [48.13, -4.4]]);
  await expect(page.getByTestId('route-coast')).toContainText('Vérification');
  await page.getByTestId('nav-start').click();
  // The way round shows as turns before the user's second point
  await expect(page.getByTestId('nav-turn')).toContainText(/D’abord un virage, puis (un autre|\d+ autres)/);
  await expect(page.getByTestId('nav-wp')).toHaveText('Vers l’arrivée');
});
