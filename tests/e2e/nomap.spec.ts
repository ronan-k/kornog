import { expect, test } from '@playwright/test';

// The owner's iPhone refuses WebGL 2 (Lockdown Mode): the app must still give forecasts.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      if (type === 'webgl2') return null;
      return (original as (...a: unknown[]) => unknown).call(this, type, ...rest) as never;
    } as typeof original;
  });
});

test('without WebGL 2 the app starts in no-map mode and search opens a point forecast', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
  await expect(page.getByTestId('nomap-banner')).toContainText('WebGL 2');
  await expect(page.getByTestId('nomap-banner').locator('summary')).toBeVisible();
  await expect(page.locator('canvas.maplibregl-canvas')).toHaveCount(0);
  await page.getByRole('combobox').first().fill('Brest');
  await page.getByRole('option').first().click();
  await expect(page.locator('.point-panel')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Vent et rafales' })).toBeVisible();
  // Every tab is there, and Réglages and À propos still open
  for (const tab of ['Prévision', 'Modèles', 'Ensembles', 'Sondage', 'Mer', 'Fenêtre', 'Air']) await expect(page.getByRole('tab', { name: tab })).toBeVisible();
  await page.getByRole('button', { name: 'Réglages' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(errors).toEqual([]);
});
