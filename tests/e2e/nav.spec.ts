import { expect, test, type Page } from '@playwright/test';

// Navigation mode: a 2-point route near Brest, the HUD, then the boat arrives at the last waypoint.
// The forecast wind may or may not load (live data): nothing here depends on it.

test.use({ geolocation: { latitude: 48.36, longitude: -4.6, accuracy: 10 }, permissions: ['geolocation'] });

/** "48,3912° N, 4,5011° O" -> { lat, lon } */
function parse(text: string): { lat: number; lon: number } {
  const m = text.match(/([\d,]+)° ([NS]), ([\d,]+)° ([EO])/);
  if (!m) throw new Error(`unreadable coordinates: ${text}`);
  const n = (s: string) => Number(s.replace(',', '.'));
  return { lat: n(m[1]) * (m[2] === 'S' ? -1 : 1), lon: n(m[3]) * (m[4] === 'O' ? -1 : 1) };
}

async function layRoute(page: Page) {
  await page.goto('./?c=48.4,-4.55,11');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Météo sur un itinéraire' }).click();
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
  await page.getByRole('button', { name: 'Démarrer', exact: true }).click();
  const hud = page.getByTestId('nav-hud');
  await expect(hud).toBeVisible();
  await expect(page.getByTestId('nav-disclaimer')).toContainText('ne remplace pas la veille');
  // A real GPS fix gives a bearing in degrees and a distance in NM
  await expect(page.getByTestId('nav-bearing')).toHaveText(/^\d{3}°$/);
  await expect(page.getByTestId('nav-dist')).toContainText('NM');
  await expect(page.getByTestId('nav-wp')).toContainText('Point 2 sur 2');
  // The boat reaches the waypoint
  await context.setGeolocation({ latitude: wp2.lat + 0.0002, longitude: wp2.lon, accuracy: 5 });
  await expect(page.getByTestId('nav-wp')).toContainText('Arrivée');
  await expect(page.getByTestId('nav-alerts')).toContainText('Arrivée au point 2');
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
  await page.getByRole('button', { name: 'Météo sur un itinéraire' }).click();
  // The position is known here and would be the departure: the first tap is to replace it
  await page.getByRole('combobox', { name: 'Départ', exact: true }).click();
  for (const [x, y] of [[500, 500], [800, 400], [1000, 250]]) {
    await page.locator('.map canvas').first().click({ position: { x, y } });
    await page.waitForTimeout(200);
  }
  const pts = (await page.locator('.tool__point .tool__coords').allTextContents()).map(parse);
  await page.getByRole('button', { name: 'Démarrer', exact: true }).click();
  await expect(page.getByTestId('nav-wp')).toContainText('Point 2 sur 3');
  await context.setGeolocation({ latitude: pts[1].lat, longitude: pts[1].lon, accuracy: 5 });
  await expect(page.getByTestId('nav-wp')).toContainText('Point 3 sur 3');
});
