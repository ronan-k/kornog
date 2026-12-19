import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// These tests talk to the real open data services (Open-Meteo, OpenFreeMap): they need network.

/** Uncaught errors and console errors from our own code. A third-party tile or radar frame that
 * fails to load is the network's business, not a bug, so resource load failures are left out. */
function collectErrors(page: import('@playwright/test').Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|ERR_|net::/.test(m.text())) errors.push(m.text());
  });
  return errors;
}

test('the map shows the default wind layer with a timeline', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('./');
  // The production bundle must start MapLibre's worker: without it the canvas never appears
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
  await expect(page.locator('.legend__title')).toHaveText('Vent');
  await expect(page.locator('.model-chip__name')).toContainText('ECMWF');
  expect(errors).toEqual([]);
});

test('a shared link restores layer, model, place and time', async ({ page }) => {
  await page.goto('./?couche=temp&modele=gfs&c=45.76,4.84,7');
  await expect(page.locator('.legend__title')).toHaveText('Température');
  await expect(page.locator('.model-chip__name')).toContainText('GFS');
  await expect.poll(() => new URL(page.url()).searchParams.get('couche')).toBe('temp');
});

test('an invalid link falls back and says so', async ({ page }) => {
  await page.goto('./?couche=nimportequoi');
  await expect(page.getByRole('status').filter({ hasText: 'lien partagé' })).toBeVisible();
  await expect(page.locator('.legend__title')).toHaveText('Vent');
});

test('choosing a layer from the rail updates the legend and the URL', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Température' }).click();
  await page.getByRole('radio', { name: /^Température/ }).first().click();
  await expect(page.locator('.legend__title')).toHaveText('Température');
  await expect.poll(() => new URL(page.url()).searchParams.get('couche')).toBe('temp');
});

test('the timeline moves with the keyboard', async ({ page }) => {
  await page.goto('./');
  const slider = page.getByRole('slider', { name: 'Heure de la prévision' });
  await expect(slider).toHaveAttribute('aria-valuetext', /\d/);
  const before = await slider.getAttribute('aria-valuenow');
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(slider).not.toHaveAttribute('aria-valuenow', before ?? '');
  await expect.poll(() => new URL(page.url()).searchParams.get('t')).not.toBeNull();
});

test('clicking the map opens the point forecast', async ({ page }) => {
  await page.goto('./?c=46.5,2.5,5');
  await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
  await page.locator('.map canvas').first().click({ position: { x: 700, y: 400 } });
  await expect(page.locator('.point-panel')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Prévision' })).toHaveAttribute('aria-selected', 'true');
});

test('no serious accessibility violations on the main view', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
  const results = await new AxeBuilder({ page }).exclude('.maplibregl-canvas').analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
});

test('the sea tab gives a sailing bulletin and the tide at a coastal point', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('./?pt=48.3,-4.75,sea');
  const bulletin = page.locator('.sea-bulletin');
  await expect(bulletin).toBeVisible();
  // The verdict is one of the four honest wordings, never blank
  await expect(bulletin.locator('.chart__summary')).toHaveText(/force 7/i);
  await expect(bulletin.locator('tbody tr').first()).toContainText(/nd|km\/h|m\/s|Bft|mph/);
  await expect(page.locator('.tide-list li').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('a layer change shows the map loading bar until the layer is ready', async ({ page }) => {
  await page.goto('./');
  const bar = page.getByRole('progressbar', { name: 'Chargement de la carte' });
  await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
  await expect(bar).toBeHidden();
  // Slow the forecast files a little so the bar's 150 ms show delay is always passed
  await page.route(/\.om(\?|$)/, async (route) => {
    await new Promise((r) => setTimeout(r, 400));
    await route.continue().catch(() => undefined);
  });
  await page.getByRole('button', { name: 'Température' }).click();
  await page.getByRole('radio', { name: /^Température/ }).first().click();
  await expect(bar).toBeVisible();
  await expect(page.locator('main#map')).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('.legend__title')).toHaveText('Température');
  await expect(bar).toBeHidden();
  await expect(page.locator('main#map')).not.toHaveAttribute('aria-busy', 'true');
});

test('the Fenêtre tab shows window cards or says which limit blocks', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('./?pt=48.38,-4.49,window');
  await expect(page.getByRole('tab', { name: 'Fenêtre' })).toHaveAttribute('aria-selected', 'true');
  const cards = page.locator('.window-card');
  const none = page.locator('.window-none');
  // Whichever the real forecast gives, the panel must settle on one of the two honest answers
  await expect(cards.first().or(none)).toBeVisible({ timeout: 45_000 });
  if (await none.isVisible()) await expect(none).toContainText(/^Aucun créneau : /);
  else await expect(cards.first()).toContainText(/\d{2}:\d{2}–\d{2}:\d{2}|→/);
  await expect(page.locator('.window-strip__row')).not.toHaveCount(0);
  // Tab order: Mer comes right before Fenêtre
  const names = await page.getByRole('tab').allTextContents();
  expect(names.indexOf('Fenêtre')).toBe(names.indexOf('Mer') + 1);
  expect(errors).toEqual([]);
});

test('the OpenSeaMap toggle adds the seamark raster layer and it lands in the URL', async ({ page }) => {
  const tiles: string[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith('https://tiles.openseamap.org/seamark/')) tiles.push(r.url());
  });
  await page.goto('./?c=48.38,-4.49,12');
  await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
  expect(tiles).toEqual([]);
  await page.getByRole('button', { name: 'Vent' }).first().click();
  const toggle = page.getByRole('switch', { name: 'Balises et phares (OpenSeaMap)' });
  await expect(toggle).not.toBeChecked();
  // The switch's input is visually hidden: its label is what a user clicks
  const label = page.locator('label.switch', { hasText: 'Balises et phares (OpenSeaMap)' });
  await label.click();
  await expect(toggle).toBeChecked();
  await expect.poll(() => tiles.length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(tiles[0]).toMatch(/seamark\/1[1-3]\/\d+\/\d+\.png$/);
  await expect.poll(() => new URL(page.url()).searchParams.get('balises')).toBe('1');
  await label.click();
  await expect(toggle).not.toBeChecked();
  await expect.poll(() => new URL(page.url()).searchParams.get('balises')).toBeNull();
});
