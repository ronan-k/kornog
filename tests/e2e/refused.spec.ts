import { expect, test } from './fixtures';

// The free service answers « too many requests »: it is said on the forecast, never left as a grey block.

test('a place opened while the service refuses says so at once, and loads once it accepts again', async ({ page }) => {
  let refusing = true;
  const headers = { 'access-control-allow-origin': '*' };
  await page.route(/(api|marine-api|ensemble-api)\.open-meteo\.com\/v1\//, (route) => (refusing ? route.fulfill({ status: 429, headers, json: { error: true, reason: 'Daily API request limit exceeded. Please try again tomorrow.' } }) : route.fallback()));
  // Without the files of the map, which would give the wind meanwhile (see map-wind.spec.ts)
  await page.route(/openmeteo\.s3\.amazonaws\.com/, (route) => route.abort());
  await page.clock.install();
  await page.goto('./?c=47.5,-3,8&pt=48.38,-4.49,forecast');
  const panel = page.locator('.point-panel');
  const refusal = panel.getByText('Open-Meteo limite temporairement les requêtes');
  await expect(refusal).toBeVisible();

  // Another place in the minute that follows: no request can leave, and the sailor is told
  await page.goto('./?c=47.5,-3,8&pt=47.58,-3.02,forecast');
  await expect(refusal).toBeVisible({ timeout: 5000 });
  await expect(panel.locator('.today__tile')).toBeHidden();
  await expect(panel).toContainText(/Nouvel essai possible dans/);

  refusing = false;
  await page.clock.fastForward('01:05');
  await panel.getByRole('button', { name: 'Réessayer' }).first().click();
  await expect(panel.locator('.today__tile')).toContainText('nd');
});
