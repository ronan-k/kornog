import type { Locator } from '@playwright/test';
import { expect, test, type Page } from './fixtures';

// Under way, what counts stays in reach: the map with the person and the boat, the vital buttons with
// text at 200 %, the anchor alarm beside the man-overboard button and never over it.

const START = { latitude: 47.6, longitude: -4.3, accuracy: 8 };
const ROUTE = '47.6,-4.3,Penmarch;47.4,-4.3,Large';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block', geolocation: START, permissions: ['geolocation'] });

const H = 3600;
/** 12 kn from the west, gusts 16. */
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
const largeText = (page: Page) => page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

async function sail(page: Page) {
  await mockForecast(page);
  await page.goto(`./?c=47.5,-4.3,10&trajet=${encodeURIComponent(ROUTE)}`);
  await expect(page.locator('.plan:not(.departures)')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('route-navigate').click();
  await expect(hud(page)).toBeVisible();
  await expect(page.getByTestId('nav-dist')).toContainText('NM');
}

async function press(page: Page, target: Locator, ms: number) {
  const b = (await target.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}
const mobButton = (page: Page) => page.locator('[data-testid="mob-button"]:visible').first();

/** What lies over the middle of a marker, `null` when it is the bare map. The markers let the touch through. */
const over = (l: Locator) => l.evaluate((e) => {
  const r = e.getBoundingClientRect();
  const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return `off the screen: ${Math.round(x)},${Math.round(y)}`;
  const top = document.elementFromPoint(x, y);
  return top?.closest('.map') ? null : `${top?.className}`;
});
/** A button is whole on the screen, inside its panel, with nothing over it. */
async function inReach(l: Locator) {
  const said = await l.evaluate((e) => {
    const r = e.getBoundingClientRect();
    const box = e.closest('.nav-hud, .mob')!.getBoundingClientRect();
    const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    const label = e.getAttribute('data-testid') ?? e.textContent;
    if (r.left < box.left - 0.5 || r.right > Math.min(box.right, innerWidth) + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5) return `${label} out: ${Math.round(r.left)}-${Math.round(r.right)} x ${Math.round(r.top)}-${Math.round(r.bottom)} in ${Math.round(box.right)}`;
    if (e.scrollWidth > e.clientWidth + 1) return `${label}: its words are cut`;
    return e.contains(at) ? null : `${label} under ${at?.className}`;
  });
  expect(said).toBeNull();
}

/* ---------------------------------------------------------------- man overboard: the map */

for (const [width, height, large] of [[390, 844, false], [320, 568, false], [844, 390, false], [1400, 900, false], [390, 844, true]] as const)
  test(`man overboard, « Carte » from the enlarged navigation at ${width}x${height}${large ? ', text 200 %' : ''}: the mark and the boat on the map`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await sail(page);
    if (large) await largeText(page);
    if ((await page.getByTestId('nav-collapse').getAttribute('aria-expanded')) === 'false') await page.keyboard.press('c');
    await press(page, mobButton(page), 1300);
    await expect(page.getByTestId('mob')).toBeVisible();
    await context.setGeolocation({ ...START, latitude: 47.603 });
    await expect(page.getByTestId('mob-distance')).toHaveText('330 m');
    await page.getByTestId('mob').getByRole('button', { name: 'Carte' }).click();
    await expect(page.getByTestId('mob')).toBeHidden();
    // Settled, not on its way
    await page.waitForTimeout(1500);
    const seen = async () => [await over(page.locator('.mob-mark')), await over(page.locator('.boat'))];
    await expect.poll(seen, { timeout: 8000 }).toEqual([null, null]);
    await shot(page, `mob-map-${width}x${height}${large ? '-200' : ''}`);
    // The boat goes on: both stay in sight
    await context.setGeolocation({ ...START, latitude: 47.609 });
    await expect(page.getByTestId('mob-bar')).toContainText('0,54 NM', { timeout: 15_000 });
    await page.waitForTimeout(1500);
    await expect.poll(seen, { timeout: 8000 }).toEqual([null, null]);

    await page.getByTestId('mob-bar').click();
    await press(page, page.getByTestId('mob-end'), 1900);
    await expect(page.getByTestId('mob-bar')).toBeHidden();
    await expect(hud(page).locator('button', { hasText: 'Suivre' })).toHaveAttribute('aria-pressed', 'true');
  });

test('man overboard, « Carte » from the cockpit view: the mark and the boat on the map', async ({ page, context }) => {
  await mockForecast(page);
  await page.goto('./?c=47.6,-4.3,11');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Outils', exact: true }).click();
  await page.getByTestId('live-position').click();
  await expect(page.getByTestId('live-sog')).toBeVisible();
  await page.keyboard.press('c');
  await expect(page.getByTestId('cockpit')).toBeVisible();
  await press(page, page.getByTestId('cockpit').getByTestId('mob-button'), 1300);
  await context.setGeolocation({ ...START, latitude: 47.603 });
  await expect(page.getByTestId('mob-distance')).toHaveText('330 m');
  await page.getByTestId('mob').getByRole('button', { name: 'Carte' }).click();
  await page.waitForTimeout(1500);
  await expect.poll(async () => [await over(page.locator('.mob-mark')), await over(page.locator('.boat'))], { timeout: 8000 }).toEqual([null, null]);
  await shot(page, 'mob-map-from-cockpit');
});

/* ---------------------------------------------------------------- text at 200 % */

for (const [width, height] of [[390, 844], [320, 568], [568, 320], [844, 390]] as const)
  test(`text 200 %, under way at ${width}x${height}: the vital buttons stay whole on the screen`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await sail(page);
    await largeText(page);
    await page.waitForTimeout(300);
    await shot(page, `nav-200-${width}x${height}`);
    const vital = [mobButton(page), page.getByTestId('nav-stop'), page.getByTestId('nav-collapse'), page.getByTestId('nav-next')];
    for (const b of vital) await inReach(b);
    // Reduced, some of the map is left
    expect(await page.evaluate(() => { const r = document.querySelector('.nav-hud')!.getBoundingClientRect(); return 1 - (r.width * r.height) / (innerWidth * innerHeight); })).toBeGreaterThan(width === 390 ? 0.2 : 0);
    await page.keyboard.press('c');
    await expect(page.getByTestId('nav-collapse')).toHaveAttribute('aria-expanded', 'true');
    await hud(page).evaluate((e) => (e.scrollTop = 300));
    await shot(page, `nav-big-200-${width}x${height}`);
    await inReach(mobButton(page));
    await inReach(page.getByTestId('nav-collapse'));
    expect(await hud(page).evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);

    await press(page, mobButton(page), 1300);
    await expect(page.getByTestId('mob')).toBeVisible();
    await shot(page, `mob-200-${width}x${height}`);
    for (const b of [page.getByTestId('mob-end'), page.getByTestId('mob').getByRole('button', { name: 'Carte' }), page.getByTestId('mob').getByRole('button', { name: 'Nuit' })]) await inReach(b);
    expect(await page.getByTestId('mob').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
    // The first order to give is on the first screen
    await expect(page.locator('.mob__first strong')).toBeInViewport({ ratio: 0.3 });
  });

for (const [width, height] of [[320, 568], [390, 844]] as const)
  test(`text 200 %: the name of the place has a line of its own at ${width} px, its buttons under it`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await mockForecast(page);
    await page.goto('./?c=48.3,-4.6,9&pt=48.28,-4.6,forecast,Camaret-sur-Mer');
    await largeText(page);
    const panel = page.locator('.point-panel');
    await expect(panel).toBeVisible();
    await page.waitForTimeout(500);
    await shot(page, `place-200-${width}`);
    const share = await panel.evaluate((p) => p.querySelector('.point-panel__title')!.getBoundingClientRect().width / p.getBoundingClientRect().width);
    expect(share).toBeGreaterThan(0.8);
    for (const b of await panel.locator('.point-panel__actions button:visible').all()) {
      const r = (await b.boundingBox())!;
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(width);
      expect(await b.evaluate((e) => { const q = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2)); })).toBe(true);
    }
  });

/* ---------------------------------------------------------------- at a glance, and the wind alert */

for (const [width, height] of [[390, 844], [320, 568], [844, 390]] as const)
  test(`reduced at ${width}x${height}: the next point by its name, the speed and the forecast wind of the hour, on half of the screen at most`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await sail(page);
    await expect(page.getByTestId('nav-wp')).toHaveText('Large');
    await expect(page.getByTestId('nav-glance-wind')).toHaveText(/12\snd raf\.\s16/);
    await expect(page.getByTestId('nav-glance-when')).toHaveText(/Vent prévu \d\d:00/);
    for (const id of ['nav-glance-wind', 'nav-glance-sog']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('nav-next-event')).toBeHidden();
    await shot(page, `glance-${width}x${height}`);
    const box = (await hud(page).boundingBox())!;
    expect((box.width * box.height) / (width * height)).toBeLessThan(0.5);
  });

for (const [width, height, large] of [[390, 844, false], [320, 568, false], [390, 844, true]] as const)
  test(`the wind alert at ${width}x${height}${large ? ', text 200 %' : ''}: a switch that says its limits, and others for this outing`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await sail(page);
    if (large) await largeText(page);
    await page.keyboard.press('c');
    const row = page.getByTestId('nav-wind-alert');
    const sw = row.getByRole('switch');
    await expect(sw).toBeChecked();
    await expect(row).toContainText(/Alerte vent\s: active à 20\snd, rafales 25\snd/);
    // In the upper half of what the panel scrolls through
    if (!large) expect(await hud(page).evaluate((e) => (e.querySelector('[data-testid="nav-wind-alert"]')!.getBoundingClientRect().top + e.scrollTop) / e.scrollHeight)).toBeLessThan(0.5);
    await row.scrollIntoViewIfNeeded();
    // The words beside their control
    const gap = await row.locator('.switch').evaluate((l) => l.lastElementChild!.getBoundingClientRect().left - l.querySelector('.switch__track')!.getBoundingClientRect().right);
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThan(32);
    await row.locator('summary').click();
    await row.getByLabel('D’autres pour cette sortie').check();
    await row.getByLabel('Rafales (nd)').fill('15');
    await row.getByLabel('Rafales (nd)').press('Tab');
    await expect(page.getByTestId('nav-alerts')).toContainText(/Rafales prévues de 16\snd, au-dessus de la limite de 15\snd/);
    await expect(row).toContainText('cette sortie seulement');
    await row.scrollIntoViewIfNeeded();
    await shot(page, `wind-alert-${width}x${height}${large ? '-200' : ''}`);
    await row.locator('label.switch').click();
    await expect(sw).not.toBeChecked();
    await expect(page.getByTestId('nav-alerts')).toBeEmpty();
    expect(await hud(page).evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  });

/* ---------------------------------------------------------------- the anchor alarm */

for (const [width, height, large] of [[390, 844, false], [320, 568, false], [844, 390, false], [390, 844, true]] as const)
  test(`the drag alarm at ${width}x${height}${large ? ', text 200 %' : ''}: beside the man-overboard button, the anchor and the boat in sight`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await mockForecast(page);
    await page.goto('./?c=47.6,-4.3,13');
    await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
    await page.getByRole('button', { name: 'Outils', exact: true }).click();
    await page.getByTestId('live-position').click();
    await expect(page.getByTestId('live-sog')).toBeVisible();
    await page.getByTestId('live-toggle').click();
    await page.locator('summary', { hasText: 'Mouillage' }).click();
    await page.getByTestId('anchor-drop').click();
    await page.getByTestId('live-toggle').click();
    if (large) await largeText(page);
    const alarm = page.getByTestId('anchor-alarm');
    await context.setGeolocation({ ...START, latitude: 47.6012 });
    await page.waitForTimeout(1500);
    await context.setGeolocation({ ...START, latitude: 47.60121 });
    await expect(alarm).toBeVisible();
    const gap = async () => {
      const [a, b] = [(await alarm.boundingBox())!, (await mobButton(page).boundingBox())!];
      return Math.max(b.x - a.x - a.width, a.x - b.x - b.width, b.y - a.y - a.height, a.y - b.y - b.height);
    };
    expect(await gap()).toBeGreaterThanOrEqual(8);
    await expect(alarm).toBeInViewport({ ratio: 1 });
    // Settled, not on its way
    await page.waitForTimeout(1500);
    const seen = async () => [await over(page.locator('.anchor-mark__glyph')), await over(page.locator('.boat'))];
    await expect.poll(seen, { timeout: 8000 }).toEqual([null, null]);
    await shot(page, `anchor-alarm-${width}x${height}${large ? '-200' : ''}`);

    // A hand on the map: it is the sailor's, the next positions leave it alone
    const at = (await page.locator('.map').boundingBox())!;
    const [x, y] = [at.width * 0.75, height * (height < 500 ? 0.6 : 0.42)];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 150, y + 20, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(1200);
    const before = (await page.locator('.anchor-mark__glyph').boundingBox())!;
    await context.setGeolocation({ ...START, latitude: 47.6013 });
    await page.waitForTimeout(1500);
    const after = (await page.locator('.anchor-mark__glyph').boundingBox())!;
    expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(2);
  });

test('under way, the drag alarm leaves the man-overboard button and the figures free', async ({ page, context }) => {
  await page.addInitScript((a) => localStorage.setItem('kornog.anchor', JSON.stringify(a)), { lat: 47.6, lon: -4.3, radiusM: 50, setAt: Date.now() });
  await sail(page);
  await context.setGeolocation({ ...START, latitude: 47.598 });
  await page.waitForTimeout(1500);
  await context.setGeolocation({ ...START, latitude: 47.5979 });
  const alarm = page.getByTestId('anchor-alarm');
  await expect(alarm).toBeVisible();
  await shot(page, 'anchor-alarm-under-way');
  await inReach(hud(page).getByTestId('mob-button'));
  await inReach(page.getByTestId('nav-stop'));
  expect((await alarm.boundingBox())!.y).toBeGreaterThan((await hud(page).boundingBox())!.height - 1);
});
