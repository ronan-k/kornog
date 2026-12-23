import { expect, test, type Page } from '@playwright/test';

// The screens used at sea, on a phone, with a mocked forecast and a boat that moves.

const START = { latitude: 47.6, longitude: -4.3, accuracy: 8 };
/** Two miles down the route. */
const UNDER_WAY = { latitude: 47.5667, longitude: -4.3, accuracy: 8 };
const ROUTE = '47.6,-4.3,Penmarch;47.4,-4.3,Large';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block', geolocation: START, permissions: ['geolocation'] });

const H = 3600;
/** 12 kn from the west, a slight sea. */
async function mockForecast(page: Page) {
  const now = Math.floor(Date.now() / 1000 / H) * H;
  await page.route(/open-meteo\.com\/v1\//, (route) => {
    const url = new URL(route.request().url());
    const lats = (url.searchParams.get('latitude') ?? '0').split(',');
    const time = Array.from({ length: 8 * 24 }, (_, i) => now - 24 * H + i * H);
    const value = (n: string) => (/current/.test(n) ? 0 : /direction/.test(n) ? 270 : /gusts/.test(n) ? 8 : /wind_speed/.test(n) ? 6.2 : /pressure/.test(n) ? 1015 : /height/.test(n) ? 0.8 : /period/.test(n) ? 8 : 5);
    const vars = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const models = (url.searchParams.get('models') ?? '').split(',').filter(Boolean);
    const keys = models.length > 1 ? vars.flatMap((v) => models.map((m) => `${v}_${m}`)) : vars;
    const one = (i: number) => ({ latitude: Number(lats[i]), longitude: 0, utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: Object.fromEntries([['time', time], ...keys.map((k) => [k, time.map(() => value(k))])]) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(lats.length > 1 ? lats.map((_, i) => one(i)) : one(0)) });
  });
}

const hud = (page: Page) => page.getByTestId('nav-hud');
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

/** The plan of the route on screen, then its navigation. */
async function sail(page: Page) {
  await mockForecast(page);
  await page.goto(`./?c=47.5,-4.3,10&trajet=${encodeURIComponent(ROUTE)}`);
  await expect(page.locator('.plan:not(.departures)')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Démarrer', exact: true }).click();
  await expect(hud(page)).toBeVisible();
  await expect(page.getByTestId('nav-dist')).toContainText('NM');
}

async function press(page: Page, id: string, ms: number) {
  const b = (await page.locator(`[data-testid="${id}"]:visible`).first().boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

test('a tap on « Arrêter » does not end the navigation; a long press does, and gives the plan back', async ({ page }) => {
  await sail(page);
  await press(page, 'nav-stop', 80);
  await expect(hud(page)).toBeVisible();
  await expect(page.getByTestId('nav-stop')).toContainText('Gardez appuyé');
  await shot(page, 'stop-tap');
  await press(page, 'nav-stop', 1300);
  await expect(hud(page)).toBeHidden();
  await expect(page.getByRole('combobox', { name: 'Départ', exact: true })).toHaveValue('Penmarch');
  await expect(page.getByRole('combobox', { name: 'Arrivée', exact: true })).toHaveValue('Large');
  await expect(page.locator('.plan:not(.departures)')).toBeVisible();
  await shot(page, 'stop-plan');
  await page.getByRole('button', { name: 'Reprendre la route', exact: true }).click();
  await expect(hud(page)).toBeVisible();
  await expect(page.locator('.tool-sheet[data-open]')).toHaveCount(0);
});

test('the keyboard stops with two presses, not one', async ({ page }) => {
  await sail(page);
  await page.getByTestId('nav-stop').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('nav-stop')).toContainText('Confirmer');
  await expect(hud(page)).toBeVisible();
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter');
  await expect(hud(page)).toBeHidden();
});

test('after a crash under way, the route is offered and taken up where the boat is', async ({ page, context }) => {
  await sail(page);
  await context.setGeolocation(UNDER_WAY);
  await page.goto('about:blank');
  await page.goto('./');
  await page.getByRole('button', { name: 'Reprendre la route', exact: true }).click();
  await expect(hud(page)).toBeVisible();
  await expect(page.getByTestId('nav-to-end')).toContainText(/Reste (9,9\d|10,[01]) NM/);
});
