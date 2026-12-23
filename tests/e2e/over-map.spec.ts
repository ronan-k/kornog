import { expect, test, type Page } from './fixtures';

// What is laid over the map: the credits never under a panel, the messages never see-through.

test.use({ serviceWorkers: 'block' });
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

for (const [width, height] of [[800, 800], [1024, 768], [1400, 900]] as const)
  test(`the credits of the map stay clear of the route panel: ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('./?c=48.1,-4.7,9');
    await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
    await page.locator('button[data-tool="route"]:visible').click();
    await expect(page.locator('.tool-host')).toBeVisible();
    await expect(page.locator('.maplibregl-ctrl-attrib')).toContainText('OpenStreetMap');
    // The credits grow as the sources of the map arrive
    await page.waitForTimeout(1000);
    await shot(page, `credits-${width}`);
    const gap = await page.evaluate(() => document.querySelector('.maplibregl-ctrl-attrib')!.getBoundingClientRect().top - document.querySelector('.tool-host')!.getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(0);
    const under = await page.evaluate(() => document.querySelector('.bottom')!.getBoundingClientRect().top - document.querySelector('.maplibregl-ctrl-attrib')!.getBoundingClientRect().bottom);
    expect(under).toBeGreaterThanOrEqual(0);
  });
