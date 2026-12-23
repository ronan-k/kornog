import { expect, test, type Page } from '@playwright/test';

/** Keyboard only: the focus is never left on the page itself when a tool opens, changes or closes. */
const focusIsLost = (page: Page) => page.evaluate(() => !document.activeElement || document.activeElement === document.body);

const ready = async (page: Page) => {
  await page.goto('./?c=47.6,-3.2,10');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await expect(page.locator('.toolbar [data-tool="route"]')).toBeVisible();
};

test('a route is drawn and closed without the mouse', async ({ page }) => {
  await ready(page);
  const button = page.locator('.toolbar [data-tool="route"]');
  await button.focus();
  await page.keyboard.press('Enter');
  // The panel is twenty stops away from its button: the focus starts in it
  await expect(page.locator('.tool-host .tool__title')).toBeFocused();

  // The list of points is one level down, opened by the keyboard too
  await page.getByTestId('route-more').locator('summary').first().focus();
  await page.keyboard.press('Enter');
  const add = page.locator('.tool-host [data-tool-add]');
  await add.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.tool-host [data-tool-remove]')).toHaveCount(1);
  await expect(add).toBeFocused();

  // From the map: the arrows move it, Enter places the next point at its centre
  const map = page.locator('canvas.maplibregl-canvas').first();
  await map.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(800);
  await page.keyboard.press('Enter');
  await expect(page.locator('.tool-host [data-tool-remove]')).toHaveCount(2);
  await expect(map).toBeFocused();

  // The list is rebuilt when the result arrives: a control in it keeps the focus
  await page.locator('.tool-host [data-tool-remove="1"]').focus();
  await page.waitForTimeout(3000);
  expect(await focusIsLost(page)).toBe(false);

  await page.keyboard.press('Escape');
  await expect(page.locator('.tool-host > *')).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
});

test('« Terminer » gives the focus back to the button of the tool', async ({ page }) => {
  await ready(page);
  // Measuring is under « Plus », which gets the focus back: its own button is folded away again
  const button = page.getByRole('button', { name: 'Plus d’outils' });
  await button.focus();
  await page.keyboard.press('Enter');
  await page.locator('.toolbar [data-tool="measure"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.tool-host .tool__title')).toBeFocused();
  await page.locator('.tool-host [data-tool-add]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.tool-host [data-tool-add]')).toBeFocused();
  await page.locator('.tool-host').getByRole('button', { name: 'Terminer' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.tool-host > *')).toHaveCount(0);
  await expect(button).toBeFocused();
});

test('Enter on the map opens the forecast of its centre, Escape comes back to the map', async ({ page }) => {
  await ready(page);
  const map = page.locator('canvas.maplibregl-canvas').first();
  await map.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.point-panel')).toBeVisible();
  await expect(page.locator('.point-panel__title')).toBeFocused();
  expect(page.url()).toMatch(/pt=47\.6\d*,-3\.2/);
  await page.keyboard.press('Escape');
  await expect(page.locator('.point-panel')).toBeHidden();
  expect(await focusIsLost(page)).toBe(false);
});

test('the layers of a category and the favourites keep the keyboard', async ({ page }) => {
  await ready(page);
  await page.locator('.rail__btn').nth(7).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.drawer .layer-item[aria-checked="true"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.drawer .layer-item[aria-checked="true"]')).toBeFocused();
  await page.keyboard.press('Escape');
  expect(await focusIsLost(page)).toBe(false);

  const fav = page.locator('.toolbar button[aria-controls="favourites-menu"]');
  await fav.focus();
  await page.keyboard.press('Enter');
  await expect(fav).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(fav).toHaveAttribute('aria-expanded', 'false');
  await expect(fav).toBeFocused();
});
