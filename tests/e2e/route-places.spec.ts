import { expect, test, type Page } from '@playwright/test';

// A route as on a road map: from a place found by name to an answer, by touch. The forecast and the
// place search are mocked; the coastline comes from the real basemap tiles.

test.use({ serviceWorkers: 'block' });

const H = 3600;
const T0 = Math.floor(Date.now() / 3_600_000) * H - 6 * H;
const PLACES: Record<string, object> = {
  palais: { name: 'Le Palais', latitude: 47.347, longitude: -3.153, admin1: 'Bretagne', country: 'France', population: 2500 },
  houat: { name: 'Houat', latitude: 47.392, longitude: -2.957, admin1: 'Bretagne', country: 'France', population: 240 }
};
const HOME = { name: 'La Trinité-sur-Mer', lat: 47.587, lon: -3.024 };

async function open(page: Page, query = 'c=47.45,-3.05,10', home: object | null = HOME) {
  await page.route(/open-meteo\.com\/v1\/(forecast|marine)/, (route) => {
    const q = new URL(route.request().url()).searchParams;
    const lats = (q.get('latitude') ?? '0').split(',');
    const time = Array.from({ length: 16 * 24 }, (_, i) => T0 + i * H);
    // As the real service: the optimiser asks for knots, the rest of the app for m/s
    const k = q.get('wind_speed_unit') === 'kn' ? 1.94384 : 1;
    const value = (v: string) => (/current_velocity/.test(v) ? 0.1 : /direction/.test(v) ? 300 : /gusts/.test(v) ? 7.7 * k : /wind_speed/.test(v) ? 5.6 * k : /wave/.test(v) ? 0.6 : 9);
    const one = { latitude: 47, longitude: -3, utc_offset_seconds: 0, hourly: Object.fromEntries([['time', time], ...(q.get('hourly') ?? '').split(',').filter(Boolean).map((v) => [v, time.map(() => value(v))])]) };
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(lats.length > 1 ? lats.map(() => one) : one) });
  });
  await page.route(/geocoding-api\.open-meteo\.com/, (route) => {
    const name = (new URL(route.request().url()).searchParams.get('name') ?? '').toLowerCase();
    const hit = Object.entries(PLACES).find(([k]) => name.includes(k));
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ results: hit ? [hit[1]] : [] }) });
  });
  if (home) await page.addInitScript((h) => localStorage.setItem('kornog.home.v1', JSON.stringify(h)), home);
  await page.goto(`./?${query}`);
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
}
const field = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true });
const plan = (page: Page) => page.locator('.plan:not(.departures)');
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('from a place searched to a computed route in three taps', async ({ page }) => {
    await open(page);
    await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
    let taps = 0;
    const tap = async (l: ReturnType<Page['locator']>) => {
      taps++;
      await l.tap();
    };
    await page.locator('.search input').fill('le palais');
    await tap(page.getByRole('option', { name: /Le Palais/ }).first());
    const go = page.getByRole('button', { name: 'Itinéraire vers ce lieu' });
    // The main action of a place looks like one, even as an icon
    expect(await go.evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    await tap(go);
    // Nothing else to press: my port is the departure and the result comes by itself
    await expect(plan(page)).toBeVisible();
    expect(taps).toBeLessThanOrEqual(3);
    const line = page.locator('.route-line');
    await expect(line).toContainText('La Trinité-sur-Mer → Le Palais');
    await expect(field(page, 'Départ')).toBeHidden();
    await expect(page.locator('.tool-sheet')).toHaveAttribute('data-snap', 'half');
    await expect(page.getByTestId('route-navigate')).toBeInViewport();
    await expect(page.locator('[data-choice="fast"]')).toHaveAttribute('data-state', 'ready');
    await page.waitForTimeout(900);
    await shot(page, 'phone-result');
    // The line gives the fields back
    await line.tap();
    await expect(field(page, 'Arrivée')).toHaveValue('Le Palais');
  });

  test('without a home port or a position the departure asks, and a tap on the map answers', async ({ page }) => {
    await open(page, 'c=47.45,-3.05,10&pt=47.347,-3.153,forecast', null);
    await page.getByRole('button', { name: 'Itinéraire vers ce lieu' }).tap();
    await expect(field(page, 'Départ')).toBeFocused();
    await expect(page.getByRole('option', { name: 'Ma position' })).toBeVisible();
    await shot(page, 'phone-ask');
    await page.getByRole('option', { name: 'Choisir sur la carte' }).tap();
    await page.locator('.map canvas').first().tap({ position: { x: 200, y: 260 } });
    await expect(field(page, 'Départ')).not.toHaveValue('');
    await expect(plan(page)).toBeVisible();
  });
});

test('places searched in the tool, a step, the swap, and the names everywhere', async ({ page }) => {
  await open(page);
  await page.locator('[data-tool="route"]').click();
  await expect(field(page, 'Départ')).toHaveValue('La Trinité-sur-Mer');
  await shot(page, 'desk-empty');
  await field(page, 'Arrivée').fill('palais');
  await page.getByRole('option', { name: /Le Palais/ }).click();
  await expect(plan(page)).toBeVisible();
  await expect(page.locator('.plan__place').last()).toHaveText('Le Palais');
  await expect(page.locator('[data-choice="fast"]')).toHaveAttribute('data-state', 'ready');
  await page.waitForTimeout(900);
  await shot(page, 'desk-result');
  await page.getByRole('button', { name: 'Ajouter une étape' }).click();
  await page.keyboard.type('houat');
  await expect(page.getByRole('option', { name: /Houat/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('.plan__place').filter({ hasText: 'Houat' })).toHaveCount(1);
  await expect(page.locator('[data-choice="fast"]')).toContainText('sans vos étapes');
  await page.getByRole('button', { name: 'Retirer l’étape 1' }).click();
  await page.getByRole('button', { name: 'Inverser le départ et l’arrivée' }).click();
  await expect(field(page, 'Départ')).toHaveValue('Le Palais');
  await expect(page.locator('.plan__place').last()).toHaveText('La Trinité-sur-Mer');
});

test('the two routes are choices: the card chosen changes the plan, and it is kept in the address', async ({ page }) => {
  await open(page, 'c=47.45,-3.05,10&trajet=47.587,-3.024,La Trinité;47.347,-3.153,Le Palais');
  await expect(plan(page)).toBeVisible();
  const [short, fast] = [page.locator('[data-choice="short"]'), page.locator('[data-choice="fast"]')];
  await expect(short).toHaveAttribute('aria-pressed', 'true');
  await expect(fast).toHaveAttribute('data-state', 'ready');
  await fast.click();
  await expect(fast).toHaveAttribute('aria-pressed', 'true');
  await expect(plan(page)).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('trajet')).toContain('!rapide');
  await page.reload();
  await expect(fast).toHaveAttribute('aria-pressed', 'true');
  await expect(field(page, 'Arrivée')).toHaveValue('Le Palais');
  await expect(plan(page)).toBeVisible();
});

test('a route is saved, renamed, deleted and brought back; the best departure stands beside the plan', async ({ page }) => {
  await open(page, 'c=47.45,-3.05,10&trajet=47.587,-3.024,La Trinité;47.347,-3.153,Le Palais');
  await expect(plan(page)).toBeVisible();
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await page.getByRole('button', { name: 'Renommer La Trinité → Le Palais' }).click();
  await page.getByLabel('Nom de la route').fill('Belle-Île');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Supprimer Belle-Île' }).click();
  await page.getByRole('button', { name: 'Annuler' }).click();
  await expect(page.getByRole('button', { name: 'Ouvrir Belle-Île' })).toBeVisible();
  await page.getByTestId('route-departures').click();
  await expect(page.locator('.departures')).toBeVisible();
  await expect(plan(page)).toBeVisible();
  await page.getByRole('radio', { name: '1 jour' }).click();
  await expect(page.locator('.departures__all tbody tr')).toHaveCount(24);
  await shot(page, 'desk-best');
});
