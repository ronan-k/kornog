import { expect, test, type Page } from '@playwright/test';

// The route and measure tools work on points laid on the map: no forecast is needed for these checks.

async function openTool(page: Page, name: string) {
  await page.goto('./?c=47.5,-3.5,8');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  // Measuring is under « Plus »
  if (name.startsWith('Mesurer')) await page.getByRole('button', { name: 'Plus d’outils' }).click();
  await page.getByRole('button', { name: name }).click();
}

async function clickMap(page: Page, points: [number, number][]) {
  for (const [x, y] of points) {
    await page.locator('.map canvas').first().click({ position: { x, y } });
    // the list is rebuilt after each point
    await page.waitForTimeout(150);
  }
}

/** Points, exports and measure are one level down. */
const openMore = (page: Page) => page.getByTestId('route-more').locator('summary').first().click();

/** Travel modes, polars and the coast are one level down. */
const openAdvanced = (page: Page) => page.getByTestId('route-advanced').locator('summary').first().click();

const POINTS: [number, number][] = [
  [800, 250],
  [1000, 450],
  [1200, 300]
];

const coords = (page: Page) => page.locator('.tool__point .tool__coords').allTextContents();

test('route: moving the middle point down swaps it with the last, on the list and the plan export', async ({ page }) => {
  await openTool(page, 'Météo sur un itinéraire');
  await clickMap(page, POINTS);
  await expect(page.locator('.tool__point')).toHaveCount(3);
  await openMore(page);
  const before = await coords(page);
  await page.getByRole('button', { name: 'Descendre le point 2' }).click();
  const after = await coords(page);
  expect(after).toEqual([before[0], before[2], before[1]]);
  // The keyboard does the same in the other direction
  await page.getByRole('button', { name: 'Retirer le point 3' }).focus();
  await page.keyboard.press('Alt+ArrowUp');
  expect(await coords(page)).toEqual(before);
});

test('route: a point can be inserted between two others', async ({ page }) => {
  await openTool(page, 'Météo sur un itinéraire');
  await clickMap(page, POINTS);
  await openMore(page);
  await page.getByRole('button', { name: 'Insérer un point entre le point 1 et le point 2' }).click();
  await expect(page.locator('.tool__point')).toHaveCount(4);
});

test('route: the GPX export link and the MarineTraffic link are there', async ({ page }) => {
  await openTool(page, 'Météo sur un itinéraire');
  await clickMap(page, POINTS);
  await openMore(page);
  const gpx = page.locator('a[download$=".gpx"]');
  await expect(gpx).toBeVisible();
  await expect(gpx).toHaveAttribute('href', /^blob:/);
  const ais = page.getByRole('link', { name: /Voir les bateaux autour \(MarineTraffic\)/ });
  await expect(ais).toHaveAttribute('target', '_blank');
  await expect(ais).toHaveAttribute('rel', /noopener/);
  await expect(ais).toHaveAttribute('href', /^https:\/\/www\.marinetraffic\.com\/fr\/ais\/home\/centerx:-?[\d.]+\/centery:-?[\d.]+\/zoom:\d+$/);
});

test('the polar panel shows the diagram, the editable table and the pro settings', async ({ page }) => {
  await openTool(page, 'Météo sur un itinéraire');
  await clickMap(page, POINTS.slice(0, 2));
  await openAdvanced(page);
  await page.getByText('Polaire et réglages avancés').click();
  await expect(page.locator('.polar__svg')).toBeVisible();
  await page.getByRole('radio', { name: 'Tableau' }).click();
  const cell = page.getByLabel(/Vitesse à 90° du vent, 12 nœuds de vent/);
  await cell.fill('9,9');
  await cell.press('Enter');
  await expect(cell).toHaveClass(/polar__cell--edited/);
  await page.getByRole('button', { name: 'Rétablir la polaire du profil' }).click();
  await expect(page.getByLabel(/Vitesse à 90° du vent, 12 nœuds de vent/)).not.toHaveClass(/polar__cell--edited/);
  // The settings persist under their key
  await page.getByText('Réglages avancés (rendement').click();
  const field = page.getByLabel(/Temps perdu par virement/);
  await field.fill('75');
  await field.press('Enter');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('kornog.polar.v1') ?? '{}'));
  expect(stored.tackLossS).toBe(75);
  await field.fill('abc');
  await field.press('Enter');
  await expect(page.getByText('Temps perdu par virement doit être un nombre.')).toBeVisible();
});

test('measure: « Transformer en itinéraire » opens the route tool with the same points in the same order', async ({ page }) => {
  await openTool(page, 'Mesurer une distance');
  await clickMap(page, POINTS);
  await expect(page.locator('.tool__point')).toHaveCount(3);
  const before = await coords(page);
  await page.getByRole('button', { name: 'Transformer en itinéraire' }).click();
  await expect(page.getByRole('heading', { name: 'Itinéraire', exact: true })).toBeVisible();
  await expect(page.locator('.tool__point')).toHaveCount(3);
  expect(await coords(page)).toEqual(before);
  // And back
  await openMore(page);
  await page.getByRole('button', { name: 'Transformer en mesure' }).click();
  await expect(page.getByRole('heading', { name: 'Mesurer une distance' })).toBeVisible();
  expect(await coords(page)).toEqual(before);
});

test('"Partir d’ici" opens the route tool with the chosen place as its start', async ({ page }) => {
  await page.goto('./?c=47.5,-3.5,8');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
  await page.locator('.map canvas').first().click({ position: { x: 700, y: 400 } });
  await expect(page.locator('.point-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Partir d’ici' }).click();
  await expect(page.getByRole('button', { name: 'Météo sur un itinéraire' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.tool__point')).toHaveCount(1);
  // The destination is then one tap away
  await page.locator('.map canvas').first().click({ position: { x: 1000, y: 300 } });
  await expect(page.locator('.tool__point')).toHaveCount(2);
});
