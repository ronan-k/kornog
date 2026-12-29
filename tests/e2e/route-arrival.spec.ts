import { expect, test, type Page } from './fixtures';

// What decides comes first: the tide at the ports, a pass against the boat, the hour asked for.
// Spring tides of 24 December 2026, clock set, forecast mocked.
const NOW = Date.UTC(2026, 11, 23, 14);
const T0 = NOW / 1000 - 14 * 3600;
const RAZ = '48.13,-4.75,Nord;47.9,-4.8,Sud@2026-12-24T11:00Z';
const RE = '46.1591,-1.1517,La Rochelle;46.2033,-1.3672,Saint-Martin@2026-12-26T09:00Z';

test.use({ serviceWorkers: 'block' });

async function open(page: Page, route: string, wave = 0.5) {
  await page.clock.setFixedTime(NOW);
  await page.route(/open-meteo\.com\/v1\/(forecast|marine)/, (r) => {
    const url = new URL(r.request().url());
    const lats = (url.searchParams.get('latitude') ?? '0').split(',');
    const lons = (url.searchParams.get('longitude') ?? '0').split(',');
    const vars = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const time = Array.from({ length: 16 * 24 }, (_, i) => T0 + i * 3600);
    const value = (name: string) => (/ocean_current/.test(name) ? null : /direction/.test(name) ? 270 : /gusts/.test(name) ? 8 : /wind_speed/.test(name) ? 6 : /wave/.test(name) ? wave : 9);
    const one = (i: number) => ({ latitude: Number(lats[i]), longitude: Number(lons[i]), utc_offset_seconds: 0, hourly: Object.fromEntries([['time', time], ...vars.map((v) => [v, time.map(() => value(v))])]) });
    return r.fulfill({ contentType: 'application/json', body: JSON.stringify(lats.length > 1 ? lats.map((_, i) => one(i)) : one(0)) });
  });
  await page.goto(`./?c=48,-4,8&trajet=${encodeURIComponent(route)}`);
  await expect(page.locator('.route__shown .plan:not(.departures)')).toBeVisible();
}

test('waves out of limits do not hide the right hours of the pass', async ({ page }) => {
  await open(page, RAZ, 4);
  const gates = page.getByTestId('route-gates');
  await expect(gates).toContainText('Raz de Sein, prochaines bonnes heures');
  await expect(gates.getByRole('button', { name: /^Partir/ }).first()).toBeVisible();
  const words = await page.locator('.route__shown').innerText();
  expect(words).toContain('Ce départ sort des limites');
  expect(words.indexOf('prochaines bonnes heures')).toBeLessThan(words.indexOf('Ce départ sort des limites'));
});

test('the tide is said at both ports, and the legs are folded', async ({ page }) => {
  await open(page, RE);
  const tiles = page.locator('.route__shown .plan__stats').first();
  await expect(tiles).toContainText(/marée.*(basse|pleine) mer.*marée.*(basse|pleine) mer/s);
  const legs = page.locator('details.plan__legs');
  await expect(legs.locator('table')).toBeHidden();
  await legs.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(legs.locator('table')).toBeVisible();
});

/** The form folds when a result arrives, perhaps between the look and the tap: opened again then. */
const pick = (page: Page, name: string) =>
  expect(async () => {
    if (await page.locator('.route__setup').isHidden()) await page.locator('.route-line').click({ timeout: 2000 });
    await page.getByRole('radio', { name }).click({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });

for (const width of [390, 320]) {
  test(`« Choisir » keeps the form open with its date in view: ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, RE);
    await pick(page, 'Maintenant');
    await pick(page, 'Choisir');
    const date = page.locator('.route__setup input[type="datetime-local"]:visible').first();
    await expect(date).toBeInViewport();
    await page.waitForTimeout(2500);
    await expect(date).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
