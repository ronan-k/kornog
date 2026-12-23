import { expect, test, type Page } from './fixtures';

// « Aujourd'hui », the hour-by-hour table and the time zoom of the charts. Open-Meteo is mocked.

const HOURS = 16 * 24;
/** AROME stops here, counted from the first hour served. */
const AROME_HOURS = 60;

async function mock(page: Page): Promise<URL[]> {
  const calls: URL[] = [];
  const answer = (url: URL, value: (name: string, i: number) => number | null) => {
    const t0 = Math.floor(Date.now() / 86_400_000) * 86400;
    const h: Record<string, (number | null)[]> = { time: Array.from({ length: HOURS }, (_, i) => t0 + i * 3600) };
    const names = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const models = (url.searchParams.get('models') ?? '').split(',').filter(Boolean);
    for (const n of names) for (const m of models.length > 1 ? models : ['']) h[m ? `${n}_${m}` : n] = Array.from({ length: HOURS }, (_, i) => (/arome/.test(m || models[0] || '') && i >= AROME_HOURS ? null : value(n, i)));
    return JSON.stringify({ latitude: 48.3, longitude: -4.75, utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: h });
  };
  await page.route(/api\.open-meteo\.com\/v1\/forecast/, (route) => {
    const url = new URL(route.request().url());
    // The light request that names the models of the blend is not a forecast
    if (url.searchParams.get('hourly') !== 'wind_speed_10m') calls.push(url);
    return route.fulfill({ contentType: 'application/json', body: answer(url, (n, i) => (/direction/.test(n) ? 240 : /code/.test(n) ? 3 : /pressure/.test(n) ? 1015 : /cloud|humidity/.test(n) ? 60 : /is_day/.test(n) ? Number(i % 24 > 7 && i % 24 < 19) : /precip|rain|snow/.test(n) ? 0 : 4 + (i % 6))) });
  });
  await page.route(/marine-api\.open-meteo\.com\/v1\/marine/, (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({ contentType: 'application/json', body: answer(url, (n, i) => (/direction/.test(n) ? 270 : /period/.test(n) ? 9 : /sea_level/.test(n) ? Math.sin(i / 2) : 1.2)) });
  });
  return calls;
}

const preset = (page: Page, name: string) => page.locator('.forecast-charts .zoombar').getByRole('button', { name, exact: true });
/** Text of the time axis is drawn on a canvas, so the window is read from the cursor's hour in the legend. */
const legendHour = (page: Page) => page.locator('[data-lead="wind"] .u-legend .u-value').first();

test.describe('desktop', () => {
  test('today, the table and a model that ends', async ({ page }) => {
    const calls = await mock(page);
    await page.goto('./?pt=48.3,-4.75');
    const today = page.locator('.today');
    await expect(today.locator('.today__speed')).toContainText('F');
    await expect(today.locator('.today__sentence')).toContainText('Rafales');
    await expect(today.locator('.today__facts')).toContainText('1,2 m');
    await expect(today.locator('.today__events')).toContainText('Pleine mer');

    const table = page.locator('table.wg');
    await expect(table.locator('thead .is-now')).toBeInViewport();
    // The names of the rows stay while the hours scroll
    const scroller = page.locator('.forecast-table__scroll');
    await scroller.evaluate((el) => (el.scrollLeft = 2000));
    const label = table.locator('tbody th').first();
    // The table is drawn again as the rest of the data follows the wind
    await expect(async () => expect((await label.boundingBox())!.x).toBeCloseTo((await scroller.boundingBox())!.x, -1)).toPass();

    await page.getByRole('button', { name: 'Une colonne toutes les 3 h' }).click();
    await expect(table).toHaveAttribute('data-step', '3');

    const before = calls.length;
    await page.getByLabel('Modèle du tableau').selectOption({ index: 0 });
    await expect(page.locator('.forecast-table__note')).toContainText('s’arrête');
    expect(calls.slice(before).map((u) => u.search)).toHaveLength(1);
    // Back on the blend, which runs past AROME: its row must say where it stops
    await page.getByLabel('Modèle du tableau').selectOption('auto');
    await page.getByRole('button', { name: 'Comparer', exact: true }).click();
    await expect(page.locator('.wg__compare')).toContainText(/Fin de AROME/);
    expect(calls.length).toBe(before + 2);
  });

  test('a column sets the map time', async ({ page }) => {
    await mock(page);
    await page.goto('./?pt=48.3,-4.75');
    const now = page.locator('table.wg thead .is-now');
    await expect(now).toBeVisible();
    const col = await now.evaluate((c) => (c as HTMLTableCellElement).cellIndex);
    await page.locator('table.wg tbody tr').first().locator('td').nth(col + 2).click();
    await expect(page.locator('table.wg thead .is-picked')).toHaveCount(1);
    await expect(page).toHaveURL(/[?&]t=/);
  });

  test('presets, buttons, wheel and keys move all the charts', async ({ page }) => {
    await mock(page);
    await page.goto('./?pt=48.3,-4.75');
    await expect(preset(page, '48 h')).toHaveAttribute('aria-pressed', 'true');
    await preset(page, 'Tout').click();
    await expect(preset(page, 'Tout')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Dézoomer' }).first()).toHaveAttribute('aria-disabled', 'true');
    await preset(page, 'Aujourd’hui').click();
    await page.getByRole('button', { name: 'Zoomer', exact: true }).first().click();
    await expect(preset(page, 'Aujourd’hui')).toHaveAttribute('aria-pressed', 'false');

    // The same pixel is another hour once the window has moved
    await preset(page, '48 h').click();
    const over = page.locator('[data-lead="wind"] .u-over');
    // Charts are drawn as they come near the screen
    await page.locator('[data-lead="wind"]').scrollIntoViewIfNeeded();
    await over.scrollIntoViewIfNeeded();
    const at = { position: { x: 200, y: 60 } };
    await over.hover(at);
    const first = await legendHour(page).textContent();
    await page.locator('[data-lead="wind"] .chart__plot').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await over.hover({ position: { x: 201, y: 60 } });
    await expect(legendHour(page)).not.toHaveText(first!);

    await preset(page, '48 h').click();
    await over.hover(at);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -200);
    await page.keyboard.up('Control');
    await expect(preset(page, '48 h')).toHaveAttribute('aria-pressed', 'false');
  });

  test('the panel widens, and remembers it', async ({ page }) => {
    await mock(page);
    await page.goto('./?pt=48.3,-4.75');
    const panel = page.locator('.point-panel');
    await expect(panel).toBeVisible();
    const width = async () => (await panel.boundingBox())!.width;
    const narrow = await width();
    await page.getByRole('button', { name: 'Élargir le panneau' }).click();
    await expect.poll(width).toBeGreaterThan(narrow * 1.7);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Réduire le panneau' })).toBeVisible();
    await expect.poll(width).toBeGreaterThan(narrow * 1.7);
  });
});

test('the tile of today shows the hour picked in the table, and its day', async ({ page }) => {
  await mock(page);
  const at = new Date();
  at.setHours(10, 20, 0, 0);
  await page.clock.setFixedTime(at);
  await page.goto('./?pt=48.3,-4.75');
  const when = page.locator('.today__when');
  await expect(when).toHaveText(/^Maintenant, 10 h$/);
  const speed = page.locator('.today__speed strong');
  const now = await speed.textContent();
  // Later in the table: another wind (the mock steps it every hour). The table is drawn again as data arrives.
  const here = page.locator('table.wg thead .is-now');
  await expect(async () => {
    const col = await here.evaluate((c) => (c as HTMLTableCellElement).cellIndex, undefined, { timeout: 2000 });
    await page.locator('table.wg tbody tr').first().locator('td').nth(col + 2).click({ timeout: 2000 });
    await expect(page.locator('table.wg thead .is-picked')).toHaveCount(1, { timeout: 2000 });
  }).toPass();
  await expect(when).toHaveText(/^Aujourd’hui, \d+ h$/);
  await expect(when).not.toHaveText(/, 10 h$/);
  await expect(speed).not.toHaveText(now!);
  await expect(page.locator('.ribbon__hour.is-picked')).toHaveCount(1);
});

test.describe('phone (390x844)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  // The sentence is two or three lines long according to the hour: both are checked, not the one of the moment
  for (const hour of [12, 23]) test(`today is whole at the middle height, without scrolling, at ${hour} h`, async ({ page }) => {
    await mock(page);
    const at = new Date();
    at.setHours(hour, 35, 0, 0);
    await page.clock.setFixedTime(at);
    await page.goto('./?pt=48.3,-4.75');
    await expect(page.locator('.point-panel')).toHaveAttribute('data-snap', 'half');
    await expect(page.locator('.today__events')).toContainText('Pleine mer');
    await page.waitForTimeout(400);
    // The next days and the answer first; the ribbon of the hours comes after, above the table that repeats it
    await expect(page.locator('.point-panel .days-ahead__day')).toHaveCount(7);
    const end = await page.locator('.today__events').boundingBox();
    expect(end!.y + end!.height).toBeLessThanOrEqual(844);
    // All the tabs are in sight, and nothing is wider than the page
    await expect(page.getByRole('tab', { name: 'Modèles' })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test('a sideways swipe moves the chart, a vertical one scrolls the page, two fingers zoom', async ({ page }) => {
    await mock(page);
    await page.goto('./?pt=48.3,-4.75');
    await page.locator('.point-panel').evaluate((el) => (el.dataset.snap = 'full'));
    const over = page.locator('[data-lead="wind"] .u-over');
    // The chart is drawn when its place is on screen, and what is above it may still be growing
    await expect(async () => {
      await page.locator('[data-lead="wind"]').evaluate((el) => el.scrollIntoView());
      await expect(over).toBeVisible({ timeout: 1500 });
    }).toPass({ timeout: 30_000 });
    await over.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(400);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: string, pts: [number, number][]) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
    const body = page.locator('.point-panel__body');
    const top = () => body.evaluate((el) => el.scrollTop);
    const box = async () => (await over.boundingBox())!;

    let b = await box();
    const start = await top();
    const cx = b.x + b.width / 2;
    let cy = b.y + b.height / 2;
    await touch('touchStart', [[cx, cy]]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [[cx, cy - i * 12]]);
    await touch('touchEnd', []);
    await expect.poll(top).toBeGreaterThan(start + 30);
    await expect(preset(page, '48 h')).toHaveAttribute('aria-pressed', 'true');

    await over.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(400);
    b = await box();
    cy = b.y + b.height / 2;
    const held = await top();
    await touch('touchStart', [[cx + 60, cy]]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [[cx + 60 - i * 14, cy]]);
    await touch('touchEnd', []);
    await expect(preset(page, '48 h')).toHaveAttribute('aria-pressed', 'false');
    expect(Math.abs((await top()) - held)).toBeLessThan(3);

    await preset(page, '48 h').click();
    await touch('touchStart', [[cx - 30, cy], [cx + 30, cy]]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [[cx - 30 - i * 8, cy], [cx + 30 + i * 8, cy]]);
    await touch('touchEnd', []);
    await expect(preset(page, '48 h')).toHaveAttribute('aria-pressed', 'false');
  });
});
