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

for (const scheme of ['light', 'dark'] as const)
  for (const kind of ['info', 'warning', 'error'])
    test(`a message over the map is opaque: ${kind}, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto('./?c=48.1,-4.7,9');
      await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
      await page.locator('.notices').evaluate((el, k) => {
        el.innerHTML = `<div class="notice notice--${k}"><span class="notice__text">La limite de requêtes gratuites est atteinte pour aujourd’hui. Vous pouvez réessayer.</span></div>`;
      }, kind);
      await page.waitForTimeout(300);
      await shot(page, `notice-${kind}-${scheme}`);
      const color = await page.locator('.notice').evaluate((el) => getComputedStyle(el).backgroundColor);
      // An alpha is only written when there is one
      expect(color).toMatch(/^rgb\(/);
    });
