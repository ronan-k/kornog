import { expect, test, type Page } from '@playwright/test';

// The chart with no network, away from what the device holds. The basemap tiles are refused the way a
// lost connection refuses them; the service worker is left out so that every request passes here.

const BELLE_ILE = './?c=47.3,-3.2,10&couche=chart';
const TILE = /tiles\.openfreemap\.org\/planet\/[^/]+\/(\d+)\//;

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, serviceWorkers: 'block' });

/** Only the basemap answers, and of its tiles only those up to `deepest`: what a saved region leaves around itself. */
async function cutNetwork(page: Page, deepest: number, ownSite = true) {
  await page.route(
    // The app asks its own site, past every cache, whether the network is there
    (url) => !['localhost', '127.0.0.1'].includes(url.hostname) || (!ownSite && url.pathname.endsWith('manifest.webmanifest')),
    (route) => {
      const url = route.request().url();
      if (!url.startsWith('https://tiles.openfreemap.org/')) return route.abort('internetdisconnected');
      const zoom = TILE.exec(url)?.[1];
      return zoom !== undefined && Number(zoom) > deepest ? route.abort('internetdisconnected') : route.continue();
    }
  );
}

/** Shares of the map, above the panels, that are bluish (water) and neutral grey (no tile). */
async function mapShares(page: Page): Promise<{ water: number; grey: number }> {
  const png = await page.screenshot({ clip: { x: 0, y: 90, width: 375, height: 430 }, style: '.chrome, .notices, .maplibregl-marker { visibility: hidden !important; }' });
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data: px } = context.getImageData(0, 0, image.width, image.height);
    let water = 0;
    let grey = 0;
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
      if (b - r > 8) water++;
      else if (Math.abs(r - g) < 6 && Math.abs(g - b) < 6 && r > 150 && r < 225) grey++;
    }
    return { water: water / (px.length / 4), grey: grey / (px.length / 4) };
  }, png.toString('base64'));
}

test('next to what is saved, the sea stays the sea and the coarse coast is said', async ({ page }) => {
  await cutNetwork(page, 7);
  await page.goto(BELLE_ILE);
  const note = page.locator('.chart-key__coast');
  await expect(note).toContainText('Trait de côte approximatif');
  await expect(note).toBeInViewport();
  // The island in its sea, not one flat colour of land
  await expect.poll(async () => (await mapShares(page)).water).toBeGreaterThan(0.4);
  expect((await mapShares(page)).grey).toBeLessThan(0.05);
});

test('where nothing is saved, the chart is grey and says it is neither land nor water', async ({ page }) => {
  await cutNetwork(page, -1);
  await page.goto(BELLE_ILE);
  const note = page.locator('.chart-key__coast');
  await expect(note).toContainText('pas de carte ici');
  await expect(note).toBeInViewport();
  await expect.poll(async () => (await mapShares(page)).grey).toBeGreaterThan(0.8);
});

test('closer than the deepest tiles, a place with nothing saved is grey too', async ({ page }) => {
  await cutNetwork(page, -1);
  await page.goto('./?c=47.3,-3.2,16&couche=chart');
  await expect(page.locator('.chart-key__coast')).toContainText('pas de carte ici');
  await expect.poll(async () => (await mapShares(page)).grey).toBeGreaterThan(0.8);
});

test('when the network returns, the tiles that failed are asked for again and the grey goes', async ({ page }) => {
  await cutNetwork(page, -1, false);
  await page.goto(BELLE_ILE);
  const note = page.locator('.chart-key__coast');
  await expect(note).toContainText('pas de carte ici');
  // The app has found the network gone by itself
  await expect(page.locator('.offline-badge')).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await cutNetwork(page, 20);
  // It asks again by itself, a few seconds apart
  await expect(note).toBeHidden({ timeout: 60_000 });
  await expect.poll(async () => (await mapShares(page)).water).toBeGreaterThan(0.4);
  expect((await mapShares(page)).grey).toBeLessThan(0.05);
});


test('in the weather view, a place with no base map says that coasts are not drawn', async ({ page }) => {
  await cutNetwork(page, -1);
  await page.goto('./?c=47.3,-3.2,10&couche=wind');
  const note = page.locator('.coast-gap');
  await expect(note).toContainText('côtes et îles ne sont pas dessinées');
  await expect(note).toBeInViewport();
  // Switched to the chart, the chart key says it instead
  await page.goto(BELLE_ILE);
  await expect(page.locator('.chart-key__coast')).toContainText('pas de carte ici');
  await expect(page.locator('.coast-gap')).toBeHidden();
});

test('on a tilted chart, the place near the boat with nothing saved is said too', async ({ page }) => {
  await cutNetwork(page, -1);
  await page.goto('./?c=47.3,-3.2,14,0,80&couche=chart');
  await expect(page.locator('.chart-key__coast')).toContainText('pas de carte ici');
});
