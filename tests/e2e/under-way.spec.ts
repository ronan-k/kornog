import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './fixtures';

// What a sailor needs under way, on a phone, with a mocked forecast and a mocked GPS.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, geolocation: { latitude: 48.3, longitude: -4.75, accuracy: 8 }, permissions: ['geolocation'] });

const H = 3600;
/** 12 kn from the west; gusts of 30 kn from two hours from now. */
async function mockForecast(page: Page) {
  const now = Math.floor(Date.now() / 1000 / H) * H;
  await page.route(/open-meteo\.com\/v1\/(forecast|marine)/, (route) => {
    const url = new URL(route.request().url());
    const lats = (url.searchParams.get('latitude') ?? '0').split(',');
    const time = Array.from({ length: 96 }, (_, i) => now - 24 * H + i * H);
    const value = (n: string, t: number) => (/ocean_current/.test(n) ? 0 : /direction/.test(n) ? 270 : /gusts/.test(n) ? (t >= now + 2 * H ? 15.4 : 8) : /wind_speed/.test(n) ? 6.2 : /pressure/.test(n) ? 1015 : /height/.test(n) ? 0.8 : /period/.test(n) ? 8 : 5);
    const vars = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const models = (url.searchParams.get('models') ?? '').split(',').filter(Boolean);
    const keys = models.length > 1 ? vars.flatMap((v) => models.map((m) => `${v}_${m}`)) : vars;
    const one = (i: number) => ({ latitude: Number(lats[i]), longitude: 0, utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: Object.fromEntries([['time', time], ...keys.map((k) => [k, time.map((t) => value(k, t))])]) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(lats.length > 1 ? lats.map((_, i) => one(i)) : one(0)) });
  });
}

async function gpsOn(page: Page, at = './?c=48.3,-4.75,11') {
  await mockForecast(page);
  await page.goto(at);
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Outils', exact: true }).click();
  await page.getByTestId('live-position').click();
  await expect(page.getByTestId('live-sog')).toBeVisible();
}

async function hold(page: Page, id: string, ms: number) {
  const b = (await page.locator(`[data-testid="${id}"]:visible`).first().boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

test('man overboard: a long press marks the place, a reload keeps it, a long press ends it', async ({ page, context }) => {
  await gpsOn(page);
  const button = page.locator('[data-testid="mob-button"]:visible');
  await expect(button).toHaveCount(1);
  const box = (await button.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(64);
  await hold(page, 'mob-button', 300);
  await expect(page.getByTestId('mob')).toBeHidden();
  await hold(page, 'mob-button', 1300);
  const mob = page.getByTestId('mob');
  await expect(mob).toBeVisible();
  await expect(page.getByTestId('mob-position')).toContainText('48° 18,00′ N');
  await expect(page.getByTestId('mob-call')).toContainText('Homme à la mer');

  await context.setGeolocation({ latitude: 48.303, longitude: -4.75, accuracy: 8 });
  await expect(page.getByTestId('mob-bearing')).toHaveText('180°');
  await expect(page.getByTestId('mob-distance')).toHaveText('330 m');
  expect((await new AxeBuilder({ page }).include('.mob').analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);

  await page.reload();
  await expect(mob).toBeVisible();
  await expect(page.getByTestId('mob-position')).toContainText('48° 18,00′ N');
  await page.keyboard.press('Escape');
  await expect(mob).toBeHidden();
  await page.getByTestId('mob-bar').click();
  await expect(mob).toBeVisible();
  await hold(page, 'mob-end', 1900);
  await expect(mob).toBeHidden();
  await expect(page.getByTestId('mob-bar')).toBeHidden();
  await page.getByTestId('live-toggle').click();
  await page.locator('summary', { hasText: 'Journal de bord' }).click();
  await expect(page.getByTestId('log-marks')).toContainText('homme à la mer, 48° 18,00′ N');
});

test('man overboard from the cockpit, with the keyboard, in red', async ({ page }) => {
  await gpsOn(page);
  await page.keyboard.press('c');
  await page.getByTestId('cockpit').getByRole('button', { name: 'Mode nuit' }).click();
  const button = page.getByTestId('cockpit').getByTestId('mob-button');
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toContainText('Confirmer');
  await expect(page.getByTestId('mob')).toBeHidden();
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('mob')).toBeVisible();
  await expect(page.getByTestId('mob')).toHaveAttribute('data-night', 'true');
});

test('the cockpit tells the next event, with the forecast it comes from', async ({ page }) => {
  await gpsOn(page);
  await page.keyboard.press('c');
  const next = page.getByTestId('cockpit-next-event');
  await expect(next).toContainText(/(Rafales|rafales) prévues à 30/);
  // On the first line, or in the list when the sunset comes before the gusts
  await expect(next).toContainText(/selon /i);
  await next.getByRole('button').click();
  await expect(next.getByRole('list')).toContainText('Les 12 prochaines heures');
});

for (const [width, height] of [[390, 844], [320, 640]] as const) {
  test(`man overboard at ${width} px: a silent GPS leaves no distance on the screen, only the mark`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    // A GPS that answers once, then never again
    await page.addInitScript(() => {
      const once = { sent: false };
      const answer = (ok: PositionCallback) => {
        if (once.sent) return;
        once.sent = true;
        setTimeout(() => ok({ coords: { latitude: 48.3, longitude: -4.75, accuracy: 6, speed: 4, heading: 90 }, timestamp: Date.now() } as GeolocationPosition), 50);
      };
      Object.defineProperty(navigator, 'geolocation', { value: { watchPosition: (ok: PositionCallback) => (answer(ok), 1), getCurrentPosition: answer, clearWatch: () => undefined } });
    });
    await gpsOn(page);
    await hold(page, 'mob-button', 1300);
    await expect(page.getByTestId('mob-side')).toHaveText('GPS muet : direction et distance inconnues', { timeout: 20_000 });
    await expect(page.getByTestId('mob-distance')).toHaveText('—');
    await expect(page.getByTestId('mob-position')).toContainText('48° 18,00′ N');
    expect(await page.getByTestId('mob').evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
    await expect(page.getByTestId('mob-side')).toBeInViewport({ ratio: 1 });
  });
}

test('« Rentrer avant » gives the last moment to turn back, with the button of a man overboard in sight', async ({ page, context }) => {
  await context.setGeolocation({ latitude: 47.79, longitude: -4.3, accuracy: 8 });
  await gpsOn(page, './?c=47.75,-4.3,10');
  await context.setGeolocation({ latitude: 47.7, longitude: -4.4, accuracy: 8 });
  await page.keyboard.press('c');
  const back = page.getByTestId('cockpit-turn-back');
  await back.getByRole('button', { name: /Rentrer avant/ }).click();
  // An hour far enough whatever the time the test runs at
  const at = new Date(Date.now() + 10 * 3_600_000).toISOString().slice(11, 13);
  await back.getByLabel('Heure de retour').fill(`${at}:00`);
  await back.getByTestId('cockpit-turn-back-start').click();
  await expect(back).toContainText('Demi-tour au plus tard à', { timeout: 30_000 });
  await expect(back).toContainText('de marge avant');
  const bar = (await page.getByTestId('cockpit').getByTestId('mob-button').boundingBox())!;
  await page.getByTestId('cockpit').evaluate((e) => (e.scrollTop = 500));
  // The vital button does not scroll away
  expect((await page.getByTestId('cockpit').getByTestId('mob-button').boundingBox())!.y).toBeLessThanOrEqual(bar.y);
  await expect(page.getByTestId('cockpit').getByTestId('mob-button')).toBeInViewport({ ratio: 0.9 });
  expect((await new AxeBuilder({ page }).include('.cockpit').analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
});

test('the cockpit says when it is not about me, then shows my position now', async ({ page }) => {
  await mockForecast(page);
  await page.goto('./?c=48.3,-4.75,11');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.keyboard.press('c');
  const source = page.getByTestId('cockpit-source');
  await expect(source).toContainText('Centre de la carte');
  await expect(source).toContainText('Pas votre position');
  await page.getByTestId('cockpit-gps').click();
  await expect(source).toContainText('Ma position, maintenant');
});
