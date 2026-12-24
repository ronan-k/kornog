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
