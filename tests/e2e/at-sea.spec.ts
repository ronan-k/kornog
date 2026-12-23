import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './fixtures';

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
  await page.getByTestId('route-navigate').click();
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

test('after a crash, the notice closed, the route tool still offers the route without a scroll', async ({ page }) => {
  await sail(page);
  await page.goto('about:blank');
  await page.goto('./');
  await page.locator('[data-id="nav-resume"] .notice__close').click();
  await page.getByRole('button', { name: 'Outils', exact: true }).click();
  await page.locator('.toolbar [data-tool="route"]').click();
  const offer = page.getByRole('button', { name: /^Reprendre la route : Penmarch/ });
  await expect(offer).toBeInViewport({ ratio: 1 });
  await offer.click();
  await expect(page.locator('.plan:not(.departures)')).toBeVisible({ timeout: 30_000 });
});

const SIZES = [[390, 844], [844, 390], [320, 640]] as const;
/** Space between two boxes, px; negative when they overlap. */
async function gap(a: ReturnType<Page['locator']>, b: ReturnType<Page['locator']>) {
  const [p, q] = [(await a.boundingBox())!, (await b.boundingBox())!];
  return Math.max(q.x - p.x - p.width, p.x - q.x - q.width, q.y - p.y - p.height, p.y - q.y - q.height);
}

for (const [width, height] of SIZES)
  test(`under way at ${width}x${height}: one screen of large figures, its ways out in sight`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await sail(page);
    // The cockpit has no door here: its key enlarges the panel
    await expect(page.getByTestId('cockpit-toggle')).toBeHidden();
    await page.keyboard.press('c');
    await expect(page.getByTestId('cockpit')).toBeHidden();
    const out = page.getByTestId('nav-collapse');
    await expect(out).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('nav-tws')).toHaveText(/^12/);
    await expect(page.getByTestId('nav-gust')).toHaveText(/^16/);
    await shot(page, `big-${width}`);
    await hud(page).evaluate((e) => (e.scrollTop = e.scrollHeight));
    await shot(page, `big-end-${width}`);
    for (const b of [out, page.getByTestId('nav-stop')]) await expect(b).toBeInViewport({ ratio: 1 });
    expect(await gap(out, page.getByTestId('nav-stop'))).toBeGreaterThanOrEqual(8);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    // Nothing lies over them
    for (const id of ['nav-collapse', 'nav-stop']) {
      const el = hud(page).getByTestId(id);
      expect(await el.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), id).toBe(true);
    }
    await page.keyboard.press('c');
    await expect(out).toHaveAttribute('aria-expanded', 'false');
  });

test('a cockpit open when the navigation starts gives way to it', async ({ page }) => {
  await sail(page);
  await press(page, 'nav-stop', 1300);
  await page.locator('.tool-sheet__close').click();
  await page.keyboard.press('c');
  await expect(page.getByTestId('cockpit')).toBeVisible();
  await page.getByRole('button', { name: 'Reprendre la route', exact: true }).click();
  await expect(page.getByTestId('cockpit')).toBeHidden();
  await expect(hud(page)).toBeVisible();
});

for (const [width, height] of SIZES)
  test(`a sheet opened under way at ${width}x${height} keeps its way out in sight`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await sail(page);
    await page.getByRole('button', { name: 'Outils', exact: true }).click();
    const sheet = page.locator('#tools-sheet');
    for (const snap of ['half', 'full']) {
      if (snap === 'full') await sheet.locator('.sheet__handle').click();
      await page.waitForTimeout(400);
      await shot(page, `sheet-${snap}-${width}`);
      const close = sheet.getByRole('button', { name: 'Fermer les outils' });
      expect(await close.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), snap).toBe(true);
    }
  });

for (const [width, height] of SIZES)
  test(`one arrival hour under way at ${width}x${height}: that of the plan, shifted by the advance`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await sail(page);
    await page.keyboard.press('c');
    const from = page.getByTestId('nav-eta-from');
    await expect(from).toHaveText(/^D’après le plan \(\d\d:\d\d( demain)?\), à l’heure\.$/);
    const planned = (await from.textContent())!.match(/\d\d:\d\d/)![0];
    // Two miles done at once: the plan had her there twenty minutes later
    await context.setGeolocation({ ...START, latitude: 47.599 });
    await page.waitForTimeout(1200);
    await context.setGeolocation(UNDER_WAY);
    await expect(from).toHaveText(/avec (1\d|2\d)\smin d’avance\.$/);
    const min = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
    const shown = (await page.getByTestId('nav-eta-end').textContent())!.match(/\d\d:\d\d/)![0];
    const early = Number((await from.textContent())!.match(/avec (\d+)/)![1]);
    expect(Math.abs(((min(planned) - min(shown) + 1440) % 1440) - early)).toBeLessThanOrEqual(1);
    // No second hour anywhere
    await expect(page.getByTestId('nav-eta-wp')).toBeHidden();
    await expect(hud(page)).not.toContainText('Aux polaires');
    expect(await hud(page).evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
    await shot(page, `eta-${width}`);
    expect((await new AxeBuilder({ page }).include('.nav-hud').analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
  });

/** Share of the pixels of the screen, and the brightest green or blue of each, that would dazzle at night. */
async function dazzle(page: Page): Promise<number> {
  const png = await page.screenshot();
  return page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const c = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    c.drawImage(image, 0, 0);
    const d = c.getImageData(0, 0, image.width, image.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 150 || d[i + 2] > 150) n++;
    return n / (d.length / 4);
  }, png.toString('base64'));
}

for (const [width, height] of [[390, 844], [1400, 900]] as const)
  test(`the night mode of the navigation is of the whole screen, map and tools included, at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await sail(page);
    const night = hud(page).getByRole('button', { name: 'Mode nuit' });
    if (!(await night.isVisible())) await page.keyboard.press('c');
    await night.click();
    if (width < 900) await page.keyboard.press('c');
    await page.waitForTimeout(600);
    await shot(page, `night-${width}`);
    expect(await dazzle(page)).toBeLessThan(0.002);
    // The words of the key stay readable: light ink, on the dark panel
    const ink = await page.getByRole('heading', { name: /^Profondeurs/ }).evaluate((e) => Number(getComputedStyle(e).color.match(/\d+/)![0]));
    expect(ink).toBeGreaterThan(150);
    // The day comes back whole
    if (!(await night.isVisible())) await page.keyboard.press('c');
    await night.click();
    if (width < 900) await page.keyboard.press('c');
    await expect(page.locator('html')).not.toHaveAttribute('data-night', 'on');
    expect(await dazzle(page)).toBeGreaterThan(0.2);
  });
