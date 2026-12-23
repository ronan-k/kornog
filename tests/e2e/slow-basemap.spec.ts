import { expect, test, type Page } from './fixtures';
import { mockBasemap, mockForecast } from './mock-basemap';

// The basemap service is slow, or never answers: what a sailor needs is there all the same, and the
// real map takes its place when it comes.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, geolocation: { latitude: 48.3, longitude: -4.75, accuracy: 8 }, permissions: ['geolocation'] });

const VIEW = './?c=48.3,-4.75,11';
/** Long before the « longer than usual » of the start note. */
const SOON = { timeout: 5000 };
const LEFT = { points: [{ lat: 48.3, lon: -4.75 }, { lat: 48.2, lon: -4.8 }], plan: null };
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const leaveUnderWay = (page: Page) => page.addInitScript((s) => {
  if (!localStorage.getItem('kornog.nav.session.v1')) localStorage.setItem('kornog.nav.session.v1', JSON.stringify({ ...s, seenMs: Date.now() }));
}, LEFT);
/** Average colour of the map alone in a square around a point of the screen. */
async function colourAt(page: Page, x: number, y: number): Promise<number[]> {
  const png = await page.screenshot({ clip: { x, y, width: 12, height: 12 }, style: '.chrome, .notices, .maplibregl-marker { visibility: hidden !important; }' });
  return page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const c = new OffscreenCanvas(12, 12).getContext('2d')!;
    c.drawImage(image, 0, 0);
    return [...c.getImageData(6, 6, 1, 1).data.slice(0, 3)];
  }, png.toString('base64'));
}
const apart = (a: number[], b: number[]) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0);
async function hold(page: Page, id: string, ms: number) {
  const b = (await page.locator(`[data-testid="${id}"]:visible`).first().boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

async function everythingIsThere(page: Page) {
  await expect(page.getByRole('button', { name: 'Reprendre la route' })).toBeVisible(SOON);
  await expect(page.getByRole('button', { name: 'Outils', exact: true })).toBeVisible(SOON);
  await expect(page.getByTestId('nomap-banner')).toHaveCount(0);
  await page.getByRole('button', { name: 'Outils', exact: true }).click();
  const tools = page.getByRole('toolbar', { name: 'Outils' });
  await expect(tools.getByRole('button', { name: /Mouillage/ })).toBeVisible();
  await tools.getByTestId('live-position').click();
  await expect(page.getByTestId('live-sog')).toBeVisible();
  await hold(page, 'mob-button', 1300);
  await expect(page.getByTestId('mob')).toBeVisible();
  await expect(page.getByTestId('mob-position')).toContainText('48° 18,00′ N');
  await hold(page, 'mob-end', 1900);
  await expect(page.getByTestId('mob')).toBeHidden();
  await page.getByRole('button', { name: 'Reprendre la route' }).click();
  await expect(page.getByTestId('nav-hud')).toBeVisible();
  await expect(page.getByTestId('nav-bearing')).toHaveText(/^\d{3}°$/);
}

test.describe('cold', () => {
  test.use({ serviceWorkers: 'block' });

  test('no style ever: tools, position, man overboard and the interrupted route are there at once', async ({ page }) => {
    await mockForecast(page);
    await mockBasemap(page, { styleDelay: Infinity, tiles: false });
    await leaveUnderWay(page);
    await page.goto(VIEW);
    await everythingIsThere(page);
    // The chart opened with the navigation: nothing of it has come, and nothing passes for the sea
    await expect(page.locator('.chart-key__coast')).toContainText('n’est pas encore arrivée');
    await shot(page, 'never-nav');
  });

  test('the style never comes but tiles do: the coast is drawn all the same', async ({ page }) => {
    await mockForecast(page);
    await mockBasemap(page, { styleDelay: Infinity });
    await page.goto(`${VIEW}&couche=chart`);
    await expect(page.getByRole('button', { name: 'Outils', exact: true })).toBeVisible(SOON);
    // Water on the left, land on the right
    await expect.poll(async () => apart(await colourAt(page, 60, 330), await colourAt(page, 330, 330))).toBeGreaterThan(25);
    await shot(page, 'plain-chart');
  });

  test('a style thirty seconds late takes its place under a route being drawn, without reloading', async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await mockForecast(page);
    const basemap = await mockBasemap(page, { styleDelay: 30 });
    // Wide enough for the points not to be under the sheet of the tool
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(VIEW);
    await page.evaluate(() => ((window as { same?: boolean }).same = true));
    await page.getByRole('button', { name: 'Itinéraire', exact: true }).click(SOON);
    const map = page.locator('.map canvas').first();
    await page.getByRole('combobox', { name: 'Départ', exact: true }).click();
    await map.click({ position: { x: 600, y: 500 } });
    await map.click({ position: { x: 900, y: 300 } });
    await expect(page.locator('.tool__point')).toHaveCount(2);
    await shot(page, 'late-before');
    expect(basemap.asked.style).toBe(1);
    await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource').some((e) => /\/styles\//.test(e.name) && (e as PerformanceResourceTiming).responseEnd > 0)), { timeout: 45_000 }).toBe(true);
    await page.waitForTimeout(3000);
    await shot(page, 'late-after');
    expect(basemap.asked.style).toBe(1);
    expect(await page.evaluate(() => (window as { same?: boolean }).same)).toBe(true);
    // The departure is still a point of the map, where the view was fitted to the route: it can be caught and moved
    await expect(page.locator('.tool__point')).toHaveCount(2);
    const before = await page.locator('.tool__point .tool__coords').allTextContents();
    await page.mouse.move(635, 613);
    await page.mouse.down();
    await page.mouse.move(600, 560, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => page.locator('.tool__point .tool__coords').allTextContents()).not.toEqual(before);
    expect(errors).toEqual([]);
  });
});

test('service worker warm, style never: everything is there at once', async ({ page, context }) => {
  await mockForecast(context);
  const basemap = await mockBasemap(context);
  await page.goto(VIEW);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Outils', exact: true })).toBeVisible();
  await page.waitForTimeout(3000);
  // The browser dropped what it kept of the basemap, and the service no longer answers
  await page.evaluate(() => caches.delete('kornog-basemap-v1'));
  basemap.styleDelay = Infinity;
  basemap.tiles = false;
  await leaveUnderWay(page);
  await page.goto(VIEW);
  await everythingIsThere(page);
});
