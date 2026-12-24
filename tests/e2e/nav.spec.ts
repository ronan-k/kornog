import { expect, test, type Page } from './fixtures';

// Navigation mode: a 2-point route near Brest, the HUD, then the boat arrives at the last waypoint.
// Nothing here depends on the wind.

test.use({ geolocation: { latitude: 48.36, longitude: -4.6, accuracy: 10 }, permissions: ['geolocation'] });

/** "48°23,47′ N, 4°30,07′ O" -> { lat, lon } */
function parse(text: string): { lat: number; lon: number } {
  const m = text.match(/(\d+)°([\d,]+)′\s([NS]), (\d+)°([\d,]+)′\s([EO])/);
  if (!m) throw new Error(`unreadable coordinates: ${text}`);
  const n = (deg: string, min: string) => Number(deg) + Number(min.replace(',', '.')) / 60;
  return { lat: n(m[1], m[2]) * (m[3] === 'S' ? -1 : 1), lon: n(m[4], m[5]) * (m[6] === 'O' ? -1 : 1) };
}

/** The last point, with its name found in time (« Près de…, C’est l’arrivée ») or without (« Vers l’arrivée »). */
const LAST = /C’est l’arrivée|Vers l’arrivée/;

async function layRoute(page: Page) {
  await page.goto('./?c=48.4,-4.55,11');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.locator('.toolbar [data-tool="route"]').click();
  // The position is known here and would be the departure: the first tap is to replace it
  await page.getByRole('combobox', { name: 'Départ', exact: true }).click();
  for (const [x, y] of [[600, 500], [900, 300]]) {
    await page.locator('.map canvas').first().click({ position: { x, y } });
    await page.waitForTimeout(200);
  }
  await expect(page.locator('.tool__point')).toHaveCount(2);
  return (await page.locator('.tool__point .tool__coords').allTextContents()).map(parse);
}

test('navigation: HUD shows bearing and distance, then the boat arrives at the last waypoint', async ({ page, context }) => {
  const [, wp2] = await layRoute(page);
  await page.getByTestId('route-navigate').click();
  const hud = page.getByTestId('nav-hud');
  await expect(hud).toBeVisible();
  await expect(page.getByTestId('nav-disclaimer')).toContainText('ne remplace pas la veille');
  // A real GPS fix gives a bearing in degrees and a distance in NM
  await expect(page.getByTestId('nav-bearing')).toHaveText(/^\d{3}°$/);
  await expect(page.getByTestId('nav-dist')).toContainText('NM');
  await expect(hud.locator('.nav-hud__where')).toContainText(LAST);
  // The boat reaches the waypoint
  await context.setGeolocation({ latitude: wp2.lat + 0.0002, longitude: wp2.lon, accuracy: 5 });
  await expect(page.getByTestId('nav-wp')).toContainText('Arrivée');
  await expect(page.getByTestId('nav-alerts')).toContainText('Vous êtes à l’arrivée');
  // A press of a second: a tap must not end a navigation
  await page.getByTestId('nav-stop').hover();
  await page.mouse.down();
  await page.waitForTimeout(1300);
  await page.mouse.up();
  await expect(hud).toBeHidden();
});

test('navigation: reaching a middle waypoint advances to the next leg', async ({ page, context }) => {
  await page.goto('./?c=48.4,-4.55,11');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.locator('.toolbar [data-tool="route"]').click();
  // The position is known here and would be the departure: the first tap is to replace it
  await page.getByRole('combobox', { name: 'Départ', exact: true }).click();
  for (const [x, y] of [[500, 500], [800, 400], [1000, 250]]) {
    await page.locator('.map canvas').first().click({ position: { x, y } });
    await page.waitForTimeout(200);
  }
  const pts = (await page.locator('.tool__point .tool__coords').allTextContents()).map(parse);
  await page.getByTestId('route-navigate').click();
  await expect(page.locator('.nav-hud__where')).toContainText('Ensuite, l’arrivée');
  await context.setGeolocation({ latitude: pts[1].lat, longitude: pts[1].lon, accuracy: 5 });
  await expect(page.locator('.nav-hud__where')).toContainText(LAST);
});

for (const [width, height] of [[768, 1024], [820, 1180]] as const)
  test(`navigation on a tablet held upright ${width}x${height}: the search and every tool stay in reach under the figures`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('./?c=48.4,-4.55,11');
    await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
    await page.locator('.toolbar [data-tool="route"]').click();
    await page.getByRole('combobox', { name: 'Départ', exact: true }).click();
    for (const [x, y] of [[560, 330], [620, 600]]) {
      await page.locator('.map canvas').first().click({ position: { x, y } });
      await page.waitForTimeout(200);
    }
    await page.getByTestId('route-navigate').click();
    await expect(page.getByTestId('nav-hud')).toBeVisible();
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.rail button, .toolbar > button, .top-left input')].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && !e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }).map((e) => e.getAttribute('aria-label') ?? e.textContent))).toEqual([]);
  });
