import { expect, test, type Page } from './fixtures';

// The sea card of the Prévision tab and the phone bottom sheet of the measure/route tools.
// Open-Meteo is mocked, so neither depends on live data.

const HOURS = 48;

/** Hourly series for the requested variables: plausible, finite, deterministic. */
function hourly(url: URL, value: (name: string, i: number) => number): Record<string, number[]> {
  const t0 = Math.floor(Date.now() / 3_600_000) * 3600 - 6 * 3600;
  const out: Record<string, number[]> = { time: Array.from({ length: HOURS }, (_, i) => t0 + i * 3600) };
  for (const name of (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean)) out[name] = Array.from({ length: HOURS }, (_, i) => value(name, i));
  return out;
}

const body = (url: URL, h: Record<string, number[]>) => JSON.stringify({ latitude: Number(url.searchParams.get('latitude')), longitude: Number(url.searchParams.get('longitude')), utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: h });

async function mockOpenMeteo(page: Page, sea: (lat: number) => boolean) {
  await page.route(/api\.open-meteo\.com\/v1\/forecast/, (route) => {
    const url = new URL(route.request().url());
    const h = hourly(url, (n, i) => (/direction/.test(n) ? 240 : /code/.test(n) ? 3 : /pressure/.test(n) ? 1015 : /cloud|humidity/.test(n) ? 60 : 4 + (i % 6)));
    return route.fulfill({ contentType: 'application/json', body: body(url, h) });
  });
  await page.route(/marine-api\.open-meteo\.com\/v1\/marine/, (route) => {
    const url = new URL(route.request().url());
    if (!sea(Number(url.searchParams.get('latitude')))) return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: true, reason: 'Cannot initialize WeatherVariable from invalid String value' }) });
    const h = hourly(url, (n, i) => (/direction/.test(n) ? 270 : /period/.test(n) ? 9 + (i % 3) : /sea_level/.test(n) ? Math.sin(i / 2) : 1.2 + (i % 5) * 0.2));
    return route.fulfill({ contentType: 'application/json', body: body(url, h) });
  });
}

test('the Mer card shows waves and swell at a sea point', async ({ page }) => {
  await mockOpenMeteo(page, () => true);
  await page.goto('./?pt=48.3,-4.75');
  const card = page.locator('[data-slot="sea"]');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Mer : vagues et houle');
  await expect(card).toContainText('Hauteur significative');
  await expect(card).toContainText('houle de 9 à 11 s');
});

test('the Mer card is absent at an inland point', async ({ page }) => {
  await mockOpenMeteo(page, () => false);
  const marine = page.waitForResponse(/marine-api\.open-meteo\.com/);
  await page.goto('./?pt=47.5,2.5');
  await marine;
  // The rest of the forecast is there, the sea card is not
  await expect(page.getByText('Mer : vagues et houle')).toHaveCount(0);
  await expect(page.locator('[data-slot="sea"]')).toHaveCount(0);
  await expect(page.locator('.point-panel .chart').first()).toBeVisible();
});

test.describe('phone bottom sheet (390x844)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  for (const tool of ['measure', 'route'] as const) {
    test(`${tool}: the sheet opens, its handle cycles the snaps and its one way out closes it`, async ({ page }) => {
      await mockOpenMeteo(page, () => true);
      await page.goto('./?c=48.4,-4.55,10');
      await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
      const sheet = page.locator('div.tool-sheet');
      await expect(sheet).toBeHidden();
      // On phones the tools live in the "Outils" sheet, which closes once a tool is picked
      await page.getByRole('button', { name: 'Outils', exact: true }).click();
      await page.locator(`.toolbar [data-tool="${tool}"]`).click();
      await expect(sheet).toBeVisible();
      await expect(sheet).toHaveAttribute('data-snap', 'peek');
      const handle = sheet.locator('.sheet__handle');
      const height = async () => (await sheet.boundingBox())!.height;
      const peek = await height();
      expect(peek).toBeLessThan(844 * 0.4);
      await handle.click();
      await expect(sheet).toHaveAttribute('data-snap', 'half');
      await expect.poll(height).toBeGreaterThan(peek + 100);
      await handle.click();
      await expect(sheet).toHaveAttribute('data-snap', 'full');
      await expect.poll(height).toBeGreaterThan(844 * 0.85);
      await handle.click();
      await expect(sheet).toHaveAttribute('data-snap', 'peek');
      // Once the sheet is down: grabbed on its way, the handle is no longer where it was measured
      await expect.poll(async () => Math.abs((await height()) - peek)).toBeLessThan(1);
      // Drag up with the pointer: settles on a higher snap
      const box = (await handle.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - 150, { steps: 6 });
      await page.mouse.up();
      await expect(sheet).not.toHaveAttribute('data-snap', 'peek');
      // No route yet: the cross alone
      await sheet.getByRole('button', { name: tool === 'route' ? 'Fermer l’outil' : 'Terminer' }).click();
      await expect(sheet).toBeHidden();
      await expect(page.locator(`.toolbar [data-tool="${tool}"]`)).toHaveAttribute('aria-pressed', 'false');
    });
  }
});
