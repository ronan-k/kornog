import { expect, test } from '@playwright/test';

test.describe('search on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('« La Rochelle » is the port, and the map really zooms to it', async ({ page }) => {
    await page.goto('/');
    await page.locator('#map canvas').first().waitFor();
    await page.getByRole('combobox', { name: 'Rechercher un lieu' }).fill('La Rochelle');
    const first = page.getByRole('option').first();
    await expect(first).toContainText('Nouvelle-Aquitaine');
    await first.click();
    await expect(page.locator('.point-panel__title')).toContainText('La Rochelle');
    // The URL carries the settled view: c=lat,lon,zoom
    await expect.poll(() => Number(new URL(page.url()).searchParams.get('c')?.split(',')[2] ?? 0), { timeout: 20_000 }).toBeGreaterThan(8.5);
    const marker = await page.locator('.point-marker').boundingBox();
    const panel = await page.locator('.point-panel').boundingBox();
    expect(marker!.y).toBeGreaterThan(0);
    expect(marker!.y + marker!.height).toBeLessThanOrEqual(panel!.y + 1);
  });

  test('a typo still finds the place', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('combobox', { name: 'Rechercher un lieu' }).fill('la rochele');
    await expect(page.getByRole('option').first()).toContainText('La Rochelle');
  });
});
