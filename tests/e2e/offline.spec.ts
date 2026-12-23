import { expect, test, type Page } from './fixtures';

// The whole offline path on the production build with its service worker: save a harbour-sized
// region near Brest from the live services, cut the network, reload, read it, come back online.

const PHONE = { width: 375, height: 812 };
/** A point of Brest harbour, with streets and quays around it at high zoom. */
const PORT = { name: 'Port de Brest', lat: 48.383, lon: -4.495 };
const VIEW = `./?c=${PORT.lat},${PORT.lon},13`;
/** Everything the app reads from outside its own origin while a region is involved. */
const REMOTE = /^https:\/\/(openmeteo\.s3\.amazonaws\.com|tiles\.openfreemap\.org|([a-z-]+\.)?open-meteo\.com)\//;

test.use({ viewport: PHONE, hasTouch: true, contextOptions: { reducedMotion: 'reduce' } });

/**
 * What the map canvas alone draws in its middle: the average colour, and the number of sharp
 * transitions between neighbouring pixels (coastlines, streets, labels; particles are off).
 */
async function mapPixels(page: Page): Promise<{ mean: number[]; edges: number }> {
  const png = await page.screenshot({
    clip: { x: 0, y: 150, width: PHONE.width, height: 420 },
    style: '.chrome, .notices, .maplibregl-marker { visibility: hidden !important; }'
  });
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data: px, width, height } = context.getImageData(0, 0, image.width, image.height);
    const mean = [0, 0, 0];
    let edges = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        for (let c = 0; c < 3; c++) mean[c] += px[i + c] / (width * height);
        if (x > 0 && Math.abs(px[i] - px[i - 4]) + Math.abs(px[i + 1] - px[i - 3]) + Math.abs(px[i + 2] - px[i - 2]) > 24) edges++;
      }
    }
    return { mean, edges };
  }, png.toString('base64'));
}

const distance = (a: number[], b: number[]) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0);

/** Nothing sticks out sideways: neither the page nor this element scrolls horizontally. */
async function expectNoSidewaysScroll(page: Page, selector: string) {
  const overflow = await page.locator(selector).evaluate((el) => Math.max(el.scrollWidth - el.clientWidth, document.documentElement.scrollWidth - innerWidth));
  expect(overflow).toBeLessThanOrEqual(0);
}

async function openRegions(page: Page) {
  await page.getByRole('button', { name: 'Outils', exact: true }).click();
  await page.locator('.toolbar').getByRole('button', { name: 'Zones hors ligne' }).click();
  await expect(page.locator('.offline-dialog')).toBeVisible();
}

test('a saved region is readable with no network', async ({ page, context }) => {
  test.setTimeout(300_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.addInitScript((port) => {
    localStorage.setItem('kornog.favourites.v1', JSON.stringify([{ id: 'brest', ...port, addedAt: '2026-01-01T00:00:00.000Z' }]));
  }, PORT);

  await page.goto(VIEW);
  // The first visit installs the service worker, which then keeps the app's own files, without any reload
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 60_000 });
  const slider = page.getByRole('slider', { name: 'Heure de la prévision' });
  await expect(slider).toHaveAttribute('aria-valuetext', /\d/);

  // Save the visible harbour: 24 h, wind only
  await openRegions(page);
  const dialog = page.locator('.offline-dialog');
  // As it opens, the choice offered can be downloaded, and what it lacks is said
  await expect(dialog.getByRole('button', { name: 'Télécharger', exact: true })).toBeEnabled({ timeout: 60_000 });
  await expect(dialog.locator('.offline-dialog__contents')).toContainText('Non compris : les profondeurs');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/dialog.png` });
  await dialog.getByLabel('Nom').fill('Rade de Brest');
  await dialog.getByTestId('offline-advanced').locator('summary').click();
  await dialog.locator('.segmented__opt', { hasText: '24 h' }).click();
  await dialog.getByLabel('Rafales').uncheck();
  await dialog.getByLabel('Vagues').uncheck();
  const download = dialog.getByRole('button', { name: 'Télécharger', exact: true });
  await expect(download).toBeEnabled({ timeout: 60_000 });
  await expect(dialog.locator('.offline-dialog__total')).toContainText('Total estimé');
  await expectNoSidewaysScroll(page, '.offline-dialog');
  await download.scrollIntoViewIfNeeded();
  await expect(download).toBeInViewport();
  await download.click();
  const row = dialog.locator('.offline-dialog__row');
  await expect(row.locator('.offline-dialog__state')).toHaveText('Complète', { timeout: 180_000 });
  await expectNoSidewaysScroll(page, '.offline-dialog');
  await dialog.getByRole('button', { name: 'Fermer' }).click();

  // Only the region may answer from here on: drop what browsing alone had cached
  await page.evaluate(async () => {
    for (const name of await caches.keys()) if (name.startsWith('kornog-om-') || name.startsWith('kornog-basemap-')) await caches.delete(name);
    const shell = await caches.open('kornog-shell-v2');
    for (const r of await shell.keys()) if (r.url.includes('/seamarks/')) await shell.delete(r);
  });

  // No network: the browser says so, and nothing gets through to the data hosts
  const deepTiles: string[] = [];
  await context.route(REMOTE, (route) => {
    if (/\/planet\/[^/]+\/(1[5-9]|2\d)\//.test(route.request().url())) deepTiles.push(route.request().url());
    return route.abort('internetdisconnected');
  });
  await context.setOffline(true);
  await page.reload();

  const badge = page.locator('.offline-badge');
  await expect(badge).toBeVisible();
  await expect(badge).toContainText('Hors ligne');
  await expect(badge).toContainText('Rade de Brest');

  // The saved forecast is drawn and says when it was downloaded
  const run = page.locator('.timeline__run');
  await expect(run).toContainText('téléchargée le', { timeout: 60_000 });
  await expect(run).toBeVisible();
  await expect(run).toBeInViewport();
  await expect(page.locator('main#map')).not.toHaveAttribute('aria-busy', 'true');
  const problem = page.locator('.notice[data-id="layer-error"], .notice[data-id="offline-missing"], .notice[data-id="basemap"]');
  await expect(problem).toHaveCount(0);
  await expectNoSidewaysScroll(page, '.bottom');
  await expect.poll(async () => (await mapPixels(page)).edges, { timeout: 30_000 }).toBeGreaterThan(200);

  // Past the stored zoom, the deepest stored tiles are stretched: still a map, no new tile asked for
  await page.locator('canvas.maplibregl-canvas').first().focus();
  for (let zoom = 14; zoom <= 16; zoom++) {
    await page.keyboard.press('Equal');
    await expect.poll(() => Number(new URL(page.url()).searchParams.get('c')?.split(',')[2])).toBeGreaterThanOrEqual(zoom - 0.1);
  }
  await expect.poll(async () => (await mapPixels(page)).edges, { timeout: 30_000 }).toBeGreaterThan(100);
  const zoomed = await mapPixels(page);

  // Past the downloaded window: said on screen, and no field is left drawn
  await slider.focus();
  const savedStep = Number(await slider.getAttribute('aria-valuenow'));
  await page.keyboard.press('End');
  const missing = page.locator('.notice[data-id="offline-missing"]');
  await expect(missing).toContainText('n’a pas été téléchargé');
  await expect(missing).toBeInViewport();
  await expect.poll(async () => distance((await mapPixels(page)).mean, zoomed.mean)).toBeGreaterThan(15);
  // Back inside the window the field returns (hiding the chrome for a screenshot drops the focus)
  await slider.focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < savedStep; i++) await page.keyboard.press('ArrowRight');
  await expect(missing).toHaveCount(0);
  await expect(run).toContainText('téléchargée le');
  await expect.poll(async () => distance((await mapPixels(page)).mean, zoomed.mean)).toBeLessThan(15);
  expect(deepTiles).toEqual([]);

  // The favourite's forecast, from the region
  await page.getByRole('button', { name: 'Outils', exact: true }).click();
  await page.getByRole('button', { name: 'Favoris', exact: true }).click();
  await page.getByRole('button', { name: PORT.name }).first().click();
  const panel = page.locator('.point-panel');
  await expect(panel).toBeVisible();
  const dated = panel.getByText(/Données hors ligne du/).first();
  await expect(dated).toBeVisible({ timeout: 60_000 });
  await expect(dated).toBeInViewport();
  const line = (await dated.boundingBox())!;
  expect(line.x).toBeGreaterThanOrEqual(0);
  expect(line.x + line.width).toBeLessThanOrEqual(PHONE.width);
  // The charts too, drawn as they come near the screen: their code is a lazy chunk that no panel had loaded while there was a network
  await panel.locator('.chart').first().scrollIntoViewIfNeeded();
  await expect(panel.locator('.uplot').first()).toBeAttached();

  // The chart: marks from the region, said to be so, and the badge
  await page.goto(`${VIEW}&couche=chart`);
  await expect(page.locator('.chart-key__marks')).toContainText('Balises enregistrées sur l’appareil', { timeout: 60_000 });
  await expect(badge).toContainText('Rade de Brest');
  if (process.env.SHOTS) {
    await page.waitForTimeout(3000);
    await page.screenshot({ path: `${process.env.SHOTS}/chart-offline.png` });
  }

  // The network returns
  await context.unroute(REMOTE);
  await context.setOffline(false);
  await expect(badge).toBeHidden();
  expect(pageErrors).toEqual([]);
});
