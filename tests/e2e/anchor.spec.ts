import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.use({ geolocation: { latitude: 48.39, longitude: -4.49, accuracy: 8 }, permissions: ['geolocation'] });

test('anchor alarm: drop at the boat, the circle shows, dragging sounds the alarm, weighing stops it', async ({ page, context }) => {
  await page.goto('./?c=48.39,-4.49,15');
  await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
  await page.getByTestId('live-position').click();
  await expect(page.locator('.live__status')).toHaveText('Position active');
  await page.locator('.live__more > summary', { hasText: 'Mouillage' }).click();
  await page.getByTestId('anchor-drop').click();
  await expect(page.getByTestId('anchor-status')).toContainText('Au mouillage');
  await expect(page.locator('.anchor-mark')).toBeVisible();
  // The circle is drawn at the map scale: 50 m radius is many pixels at zoom 15
  const size = await page.locator('.anchor-mark__circle').evaluate((e) => (e as HTMLElement).getBoundingClientRect().width);
  expect(size).toBeGreaterThan(10);
  // Drift about 150 m north, twice: confirmed dragging
  await context.setGeolocation({ latitude: 48.3914, longitude: -4.49, accuracy: 8 });
  await expect(page.getByTestId('anchor-status')).toContainText(/Hors du cercle|Chasse/);
  await context.setGeolocation({ latitude: 48.3915, longitude: -4.49, accuracy: 8 });
  await expect(page.getByTestId('anchor-alarm')).toBeVisible();
  await expect(page.getByTestId('anchor-alarm')).toContainText('Chasse');
  await expect(page.locator('.anchor-mark--alarm')).toHaveCount(1);
  const axe = await new AxeBuilder({ page }).include('.live').include('[data-testid="anchor-alarm"]').analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await page.getByRole('button', { name: 'Couper l’alarme' }).click();
  await expect(page.getByTestId('anchor-alarm')).toBeHidden();
  await page.getByTestId('anchor-weigh').click();
  await expect(page.locator('.anchor-mark')).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test('one press on Back does not end the anchor watch', async ({ page }) => {
    await page.goto('./?c=48.39,-4.49,15');
    await page.getByRole('button', { name: 'Outils', exact: true }).click();
    await page.getByRole('button', { name: 'Alarme de mouillage' }).click();
    await expect(page.locator('.live__status')).toHaveText('Position active');
    await page.getByTestId('anchor-drop').click();
    await expect(page.getByTestId('anchor-status')).toContainText('Au mouillage');
    await page.evaluate(() => history.back());
    await expect(page.locator('.notice[data-id="leave"]')).toContainText('Le mouillage est surveillé');
    await expect(page.getByTestId('anchor-status')).toContainText('Au mouillage');
    await expect(page.getByTestId('anchor-health')).not.toContainText('NON surveillé');
  });
  test('anchor alarm: found in Outils, leaves the map free, and says when it no longer watches', async ({ page, context }) => {
    test.setTimeout(150_000);
    await page.goto('./?c=48.39,-4.49,15');
    await page.getByRole('button', { name: 'Outils', exact: true }).click();
    await page.getByRole('button', { name: 'Alarme de mouillage' }).click();
    await expect(page.locator('.live__status')).toHaveText('Position active');
    await page.getByTestId('anchor-drop').click();
    const health = page.getByTestId('anchor-health');
    await expect(health).toBeVisible();
    await expect(health).not.toContainText('NON surveillé');
    // The panel leaves the search box and the row of buttons free
    const panel = (await page.locator('.live').boundingBox())!;
    const search = (await page.locator('.search').boundingBox())!;
    const tools = (await page.getByRole('button', { name: 'Outils', exact: true }).boundingBox())!;
    expect(panel.height).toBeLessThan(844 / 2);
    expect(panel.y >= search.y + search.height || panel.y + panel.height <= search.y).toBe(true);
    expect(panel.y >= tools.y + tools.height || panel.y + panel.height <= tools.y).toBe(true);
    // GPS lost, then the page opened again: never a silent watch
    await context.setGeolocation(null);
    await expect(health, 'no fix for a minute').toContainText('NON surveillé', { timeout: 80_000 });
    await context.setGeolocation({ latitude: 48.39, longitude: -4.49, accuracy: 8 });
    await page.reload();
    await expect(health).toContainText('NON surveillé');
    await page.getByTestId('anchor-resume').click();
    await expect(health).not.toContainText('NON surveillé');
  });
});

test('logbook: records the track and exports a GPX file', async ({ page, context }) => {
  await page.goto('./?c=48.39,-4.49,13');
  await page.getByTestId('live-position').click();
  await expect(page.locator('.live__status')).toHaveText('Position active');
  await page.locator('.live__more > summary', { hasText: 'Journal de bord' }).click();
  await page.getByTestId('log-record').click();
  await context.setGeolocation({ latitude: 48.395, longitude: -4.49, accuracy: 8 });
  await expect(page.getByTestId('log-status')).toContainText('2 points');
  const download = page.waitForEvent('download');
  await page.getByTestId('log-export').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^kornog-trace-\d{4}-\d\d-\d\d\.gpx$/);
  const path = await file.path();
  const text = await (await import('node:fs/promises')).readFile(path, 'utf8');
  expect(text).toContain('<gpx version="1.1"');
  expect((text.match(/<trkpt /g) ?? []).length).toBe(2);
  // Survives a reload
  await page.reload();
  await page.getByTestId('live-position').click();
  await page.locator('.live__more > summary', { hasText: 'Journal de bord' }).click();
  await expect(page.getByTestId('log-status')).toContainText(/Enregistrement en cours.*points/);
});
