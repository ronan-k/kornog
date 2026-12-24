import { expect, test } from './fixtures';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('« Ma position » touched on a phone does not open the keyboard over the route', async ({ page }) => {
  // The phone is still asking: nothing is filled yet
  await page.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = () => {};
    navigator.geolocation.watchPosition = () => 1;
  });
  await page.goto('./?pt=47.34,-2.87');
  await page.locator('.point-panel').getByRole('button', { name: 'Y aller' }).tap();
  await page.getByRole('option', { name: /Ma position/ }).tap();
  await expect(page.locator('.route-places')).toContainText(/position/i);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('INPUT');
});

test('« Ma position » under way: the next positions do not stop the map on its way in', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 47.52, longitude: -2.985, accuracy: 6 });
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto('./?c=46.5,2,4.5');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.locator('.toolbar button[aria-label="Suivre ma position"]').click();
  // A boat gives a position a second, some phones more
  for (let i = 1; i <= 12; i++) {
    await context.setGeolocation({ latitude: 47.52 - i * 0.00003, longitude: -2.985, accuracy: 6 });
    await page.waitForTimeout(250);
  }
  await expect.poll(() => Number(new URL(page.url()).searchParams.get('c')!.split(',')[2])).toBeGreaterThanOrEqual(10);
});
