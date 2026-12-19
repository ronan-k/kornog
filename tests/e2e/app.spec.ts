import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// These tests talk to the real open data services (Open-Meteo, OpenFreeMap): they need network.

test('the map shows the default wind layer with a timeline', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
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
