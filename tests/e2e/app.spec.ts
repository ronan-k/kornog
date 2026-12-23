import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './fixtures';

// The map files and the basemap come from the real open data services: these tests need network. The
// forecast at a place is that of the tests (open-meteo.ts).

/** Uncaught errors and console errors from our own code. A third-party tile or radar frame that
 * fails to load is the network's business, not a bug, so resource load failures are left out. */
function collectErrors(page: Page): string[] {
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

const windowLimits = (page: Page, window: Record<string, number | boolean>) =>
  page.addInitScript((w) => localStorage.setItem('kornog.settings.v1', JSON.stringify({ window: w, windowChosen: true })), window);
const ANY_WEATHER = { windMin: 0, windMax: 30, gustMax: 40, waveMax: 5, rainMax: 20, durationH: 3, daylightOnly: false };

test('the « Quand sortir ? » tab says which limit blocks', async ({ page }) => {
  await windowLimits(page, { ...ANY_WEATHER, windMax: 0.5 });
  await page.goto('./?pt=48.38,-4.49,window');
  await expect(page.locator('.window-none')).toContainText(/^Aucun créneau : .*vent/);
  await expect(page.locator('.window-card')).toHaveCount(0);
});

test('the « Quand sortir ? » tab shows window cards', async ({ page }) => {
  const errors = collectErrors(page);
  await windowLimits(page, ANY_WEATHER);
  await page.goto('./?pt=48.38,-4.49,window');
  await expect(page.getByRole('tab', { name: 'Quand sortir ?' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.window-card').first()).toContainText(/\d{2}:\d{2}–\d{2}:\d{2}|→/);
  await expect(page.locator('.window-none')).toHaveCount(0);
  await expect(page.locator('.window-strip__row')).not.toHaveCount(0);
  // The panel fades in: its colours are read once it is there
  await page.locator('.point-panel').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  // A card is named by all it shows: nothing serious for a screen reader or a voice command
  const { violations } = await new AxeBuilder({ page }).include('.point-panel').analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  // The answers first: when to go comes right after the forecast
  const names = await page.getByRole('tab').allTextContents();
  expect(names).toEqual(['Prévision', 'Quand sortir ?', 'Mer', 'Modèles']);
  expect(errors).toEqual([]);
});

test('the seamarks come by themselves when zooming in, and the switch turns them off in the URL', async ({ page }) => {
  const tiles: string[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith('https://tiles.openseamap.org/seamark/')) tiles.push(r.url());
  });
  // From afar nothing is asked for; close enough, the marks come by themselves
  await page.goto('./?c=48.38,-4.49,7');
  await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
  expect(tiles).toEqual([]);
  await page.goto('./?c=48.38,-4.49,12');
  await expect.poll(() => tiles.length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(tiles[0]).toMatch(/seamark\/1[1-3]\/\d+\/\d+\.png$/);
  await page.getByRole('button', { name: 'Vent' }).first().click();
  await page.getByTestId('layers-advanced').locator('summary').click();
  const toggle = page.getByRole('switch', { name: 'Balises et phares (OpenSeaMap)' });
  await expect(toggle).toBeChecked();
  // The switch's input is visually hidden: its label is what a user clicks
  const label = page.locator('label.switch', { hasText: 'Balises et phares (OpenSeaMap)' });
  await label.click();
  await expect(toggle).not.toBeChecked();
  await expect.poll(() => new URL(page.url()).searchParams.get('balises')).toBe('0');
  await label.click();
  await expect(toggle).toBeChecked();
  await expect.poll(() => new URL(page.url()).searchParams.get('balises')).toBeNull();
});

test('the selected point is marked on the map and the mark goes away with the panel', async ({ page }) => {
  await page.goto('./?pt=48.38,-4.49');
  await expect(page.locator('.point-panel')).toBeVisible();
  const marker = page.getByRole('button', { name: 'Point sélectionné' });
  await expect(marker).toBeVisible();
  // Not hidden under the open panel
  const box = (await marker.boundingBox())!;
  const panel = (await page.locator('.point-panel').boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(panel.x + 1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.point-panel')).toBeHidden();
  await expect(marker).toHaveCount(0);
});

test('the cockpit view opens and closes with C and shows the wind', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('./?c=48.38,-4.49,8');
  await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
  const cockpit = page.getByTestId('cockpit');
  await expect(cockpit).toBeHidden();
  await page.locator('body').press('c');
  await expect(cockpit).toBeVisible();
  await expect(page.locator('.toolbar button[aria-label="Vue cockpit"]')).toHaveAttribute('aria-pressed', 'true');
  // The wind arrives first: a number in the big wind tile
  await expect(cockpit.locator('.cockpit__tile--wind .cockpit__value')).toHaveText(/^\d+([,.]\d)?$/, { timeout: 45_000 });
  await expect(cockpit.locator('.cockpit__tile--gust .cockpit__value')).toHaveText(/\d/);
  // A half-width figure stays on one line: « 1 029 h / Pa » was seen on a 1440 x 900 screen
  const pressure = cockpit.locator('.cockpit__tile', { hasText: 'Pression' }).locator('.cockpit__value');
  await expect(pressure).toHaveText(/\d.*hPa/, { timeout: 45_000 });
  // Asked again when a new figure has just taken the place of the one measured
  await expect.poll(() => pressure.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)))).toBe(1);
  // Touch targets are at least 48 px
  for (const b of await cockpit.getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await page.keyboard.press('c');
  await expect(cockpit).toBeHidden();
  expect(errors).toEqual([]);
});

test('the model chip says so when the timeline goes beyond the end of AROME', async ({ page }) => {
  await page.goto('./?couche=wind&modele=arome&c=47,-3,6');
  const slider = page.getByRole('slider', { name: 'Heure de la prévision' });
  await expect(slider).toHaveAttribute('aria-valuetext', /\d/);
  await expect(page.locator('.model-chip__name')).toHaveText('AROME');
  // The ruler grows beyond AROME's last step once the next models are known: a mark shows where AROME stops
  await expect(page.locator('.tl-horizon')).toHaveCount(1, { timeout: 45_000 });
  await slider.focus();
  await page.keyboard.press('End');
  await expect(page.locator('.model-chip__name')).toContainText('AROME → ', { timeout: 45_000 });
  await expect(page.getByTestId('model-switch-note')).toContainText(/^AROME s’arrête le .+ à \d\d:\d\d : affichage d’.+ au-delà$/);
  // The user's choice is still AROME in the link
  expect(new URL(page.url()).searchParams.get('modele')).toBe('arome');
  // And back within range, AROME is shown again
  await page.keyboard.press('Home');
  await expect(page.locator('.model-chip__name')).toHaveText('AROME', { timeout: 45_000 });
  await expect(page.getByTestId('model-switch-note')).toBeHidden();
});

test.describe('live position', () => {
  test.use({ geolocation: { latitude: 48.39, longitude: -4.49, accuracy: 12 }, permissions: ['geolocation'] });
  test('Ma position shows the boat, its readout and can be stopped', async ({ page }) => {
    await page.goto('./?c=48.38,-4.49,9');
    await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
    await page.getByTestId('live-position').click();
    await expect(page.locator('.boat')).toBeVisible();
    await expect(page.locator('.live__status')).toHaveText('Position active');
    await expect(page.getByTestId('live-sog')).toBeVisible();
    await page.getByRole('button', { name: 'Arrêter' }).click();
    await expect(page.locator('.boat')).toHaveCount(0);
    await expect(page.locator('.live')).toBeHidden();
  });
});

test('split view: each side has its own model selector and the right one only changes the right map', async ({ page }) => {
  await page.goto('./?couche=wind&modele=ecmwf_ifs&cmp=gfs&c=46.5,2.5,5');
  const chipA = page.getByTestId('model-chip');
  const chipB = page.getByTestId('model-chip-b');
  await expect(chipB).toBeVisible();
  await expect(chipA).toHaveCount(2);
  // The chip of the left map sits in the split overlay; the bottom one is hidden to avoid a duplicate control
  await expect(page.locator('.bottom__row > .model-chip')).toBeHidden();
  await expect(page.locator('.split__side--a .model-chip')).toBeVisible();
  await expect(chipB).toContainText('GFS');
  const boxA = (await page.locator('.split__side--a .model-chip').boundingBox())!;
  const boxB = (await chipB.boundingBox())!;
  expect(boxA.x).toBeLessThan(boxB.x);
  expect(boxA.height).toBeGreaterThanOrEqual(44);
  expect(boxB.height).toBeGreaterThanOrEqual(44);
  await chipB.click();
  await page.getByRole('radio', { name: /DWD ICON(?!-)/ }).first().click();
  await expect.poll(() => new URL(page.url()).searchParams.get('cmp')).toBe('icon');
  expect(new URL(page.url()).searchParams.get('modele')).toBe('ecmwf_ifs');
  await expect(page.locator('.split__side--a .model-chip__name')).toContainText('ECMWF');
});
