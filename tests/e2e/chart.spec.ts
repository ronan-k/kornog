import { expect, test, type Page } from '@playwright/test';

const TRINITE = './?couche=chart&c=47.565,-3.01,13';
/** Screen points at that view, 1400x900: the hills of Saint-Philibert, and the open bay. */
const LAND = { x: 1250, y: 300 };
const SEA = { x: 480, y: 660 };

/** Mean colour of a small square of the screen. */
async function colour(page: Page, at: { x: number; y: number }): Promise<number[]> {
  const shot = await page.screenshot({ clip: { x: at.x - 6, y: at.y - 6, width: 12, height: 12 } });
  return page.evaluate(async (data) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const c = new OffscreenCanvas(img.width, img.height).getContext('2d')!;
    c.drawImage(img, 0, 0);
    const px = c.getImageData(0, 0, img.width, img.height).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < px.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += px[i + k];
    return sum.map((v) => Math.round(v / (px.length / 4)));
  }, shot.toString('base64'));
}

/** Land is warm (more red than blue), water is cold. */
async function expectChart(page: Page): Promise<void> {
  await expect(page.locator('.chart-key__note')).toContainText('115 m');
  await expect
    .poll(async () => {
      const [land, sea] = [await colour(page, LAND), await colour(page, SEA)];
      return land[0] - land[2] > 15 && sea[2] - sea[0] > 15;
    })
    .toBe(true);
}

test('chart view: no weather is loaded, land and water differ, and what it is worth is said', async ({ page }) => {
  const weather: string[] = [];
  page.on('request', (r) => r.url().includes('/data_spatial/') && r.url().endsWith('.om') && weather.push(r.url()));
  await page.goto(TRINITE);
  await expectChart(page);
  await expect(page.locator('.chart-key')).toContainText('pas une carte marine officielle');
  await expect(page.locator('.timeline')).toBeHidden();
  expect(weather).toEqual([]);
});

test('chart view: opens from the rail, takes wind arrows, and the link keeps both', async ({ page }) => {
  await page.goto('./?couche=wind&c=47.565,-3.01,13');
  await page.locator('.rail').getByRole('button', { name: 'Carte' }).click();
  await page.keyboard.press('Escape');
  await page.locator('.chart-key__wind').click();
  await expect(page.locator('.timeline')).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('couche')).toBe('chart');
  await expect.poll(() => new URL(page.url()).searchParams.get('fleches')).toBe('1');
});

test('chart view: comes back after a lost graphics context and in the other theme', async ({ page }) => {
  await page.goto(TRINITE);
  await expectChart(page);
  await page.evaluate(async () => {
    const gl = document.querySelector<HTMLCanvasElement>('#map > .maplibregl-canvas-container canvas')!.getContext('webgl2')!;
    const ext = gl.getExtension('WEBGL_lose_context')!;
    ext.loseContext();
    await new Promise((r) => setTimeout(r, 500));
    ext.restoreContext();
  });
  await page.waitForTimeout(1000);
  await expectChart(page);
  const light = await colour(page, SEA);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(async () => (await colour(page, SEA))[1] < light[1] - 60).toBe(true);
  await expectChart(page);
});

test('browser Back closes the open panel, then leaves', async ({ page }) => {
  await page.goto('about:blank');
  await page.goto('./?couche=chart&c=47.565,-3.01,13');
  await page.getByRole('button', { name: 'Plus d’outils' }).click();
  await page.getByRole('button', { name: 'Aide' }).click();
  await expect(page.locator('dialog[open]')).toBeVisible();
  await page.goBack();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  expect(page.url()).toContain('couche=chart');
});

test.describe('phone', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

  test('the Couches sheet reaches every category, the chart first', async ({ page }) => {
    await page.goto('./?couche=wind&c=47.5,-3,8');
    await page.getByRole('button', { name: 'Couches', exact: true }).click();
    const chips = page.locator('.drawer__cats button');
    await expect(chips).toHaveCount(10);
    await expect(chips.first()).toHaveText('Carte');
    for (const chip of await chips.all()) {
      const box = (await chip.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(360);
    }
    await page.locator('.drawer__cats').getByRole('button', { name: 'Mer' }).tap();
    await page.locator('.drawer__list').getByRole('radio', { name: 'Houle' }).tap();
    await expect.poll(() => new URL(page.url()).searchParams.get('couche')).toBe('swell');
    // The colour scale and its unit are in sight without opening anything
    await expect(page.locator('.legend')).toBeVisible();
    await expect(page.locator('.legend__title')).toHaveText('Houle');
  });

  test('Favoris opens in sight', async ({ page }) => {
    await page.goto('./?couche=chart&c=47.5,-3,8');
    await page.getByRole('button', { name: 'Outils', exact: true }).click();
    await page.getByRole('button', { name: 'Favoris' }).tap();
    await expect(page.locator('#favourites-menu')).toBeInViewport({ ratio: 0.5 });
  });

  test('a tool can be closed from its sheet', async ({ page }) => {
    await page.goto('./?couche=chart&c=47.5,-3,8');
    await page.getByRole('button', { name: 'Outils', exact: true }).click();
    await page.getByRole('button', { name: 'Mesurer une distance' }).tap();
    const close = page.getByRole('button', { name: 'Fermer l’outil' });
    await expect(close).toBeInViewport();
    await close.tap();
    await expect(page.locator('.tool-sheet[data-open]')).toHaveCount(0);
  });
});

test('sea layers open with a model that publishes them', async ({ page }) => {
  for (const id of ['swell', 'currents', 'sst']) {
    await page.goto(`./?couche=${id}&c=47,-5,6`);
    // The legend names the model when it serves the layer, and says why when it does not
    await expect(page.locator('.legend__source')).toHaveText(/^Météo-France/, { timeout: 30_000 });
    await expect(page.locator('.timeline__sub')).toContainText('prévision du', { timeout: 30_000 });
  }
});
