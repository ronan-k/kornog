import { expect, test, type Page } from './fixtures';

// Passes ruled by the stream, and « Arriver avant ». The tides are computed in the page, so the clock
// is set: neap tides, 17 December 2026 (high water at Brest about 10:40 and 23:15). Mocked forecast.
const NOW = Date.UTC(2026, 11, 17, 5, 30);
const H = 3600;
const T0 = NOW / 1000 - 5.5 * H;
const NBSP = /[\u00a0\u202f]/g;
const SOUTHBOUND = [[48.13, -4.75], [48.05, -4.785], [47.9, -4.8]];
const OPEN_SEA = [[47.45, -3.4], [47.4, -3.0]];

test.use({ serviceWorkers: 'block' });

async function open(page: Page, points: number[][], query = '') {
  await page.clock.setFixedTime(NOW);
  await page.route(/open-meteo\.com\/v1\/(forecast|marine)/, (route) => {
    const url = new URL(route.request().url());
    const lats = (url.searchParams.get('latitude') ?? '0').split(',');
    const lons = (url.searchParams.get('longitude') ?? '0').split(',');
    const vars = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const time = Array.from({ length: 16 * 24 }, (_, i) => T0 + i * H);
    // 12 kn from the west, gusts 16 kn, half a metre of sea
    const value = (name: string) => (/ocean_current/.test(name) ? null : /direction/.test(name) ? 270 : /gusts/.test(name) ? 8 : /wind_speed/.test(name) ? 6 : /wave/.test(name) ? 0.5 : 9);
    const one = (i: number) => ({ latitude: Number(lats[i]), longitude: Number(lons[i]), utc_offset_seconds: 0, hourly: Object.fromEntries([['time', time], ...vars.map((v) => [v, time.map(() => value(v))])]) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(lats.length > 1 ? lats.map((_, i) => one(i)) : one(0)) });
  });
  await page.goto(`./?c=48.1,-4.7,9${query}`);
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  const tools = page.getByRole('button', { name: /^(Outils|Tools)$/ });
  // On a phone the tools are behind one button: wait for whichever the screen draws
  await expect(tools.or(page.locator('button[data-tool="route"]:visible')).first()).toBeVisible();
  if (await tools.isVisible()) await tools.click();
  await page.locator('button[data-tool="route"]:visible').first().click();
  await page.locator('.route__file[accept*=".gpx"]').setInputFiles({
    name: 'r.gpx',
    mimeType: 'application/gpx+xml',
    buffer: Buffer.from(`<gpx xmlns="http://www.topografix.com/GPX/1/1"><rte>${points.map(([la, lo]) => `<rtept lat="${la}" lon="${lo}"/>`).join('')}</rte></gpx>`)
  });
  await expect(page.locator('.plan:not(.departures)')).toBeVisible();
}
const said = async (page: Page, sel: string) => (await page.locator(sel).innerText()).replace(NBSP, ' ');
const shot = async (page: Page, name: string, target = '.gates') => {
  if (!process.env.SHOTS) return;
  await page.locator(target).first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const arriveField = (page: Page) => page.getByLabel(/Arriver avant|Arrive before/).and(page.locator('input'));

test('a pass at the wrong hour is said in one line, and one tap leaves at the right one', async ({ page }) => {
  await open(page, SOUTHBOUND);
  const gates = page.getByTestId('route-gates');
  await expect(gates).toContainText('Raz de Sein');
  expect(await said(page, '.gates__list')).toMatch(/^Raz de Sein : vous y seriez à \d\d:\d\d, courant contre vous \(\d,\d nd\) : arrivée non fiable\.$/);
  await expect(gates).toContainText('Marée prédite : vérifiez dans les documents officiels.');
  await expect(gates.locator('.gates__item')).toHaveCount(1);
  const leave = page.getByTestId('route-gates-hours').getByRole('button').first();
  await expect(leave).toBeVisible();
  await shot(page, 'desktop-wrong-hour');
  await gates.locator('summary').click();
  await expect(gates.getByRole('link', { name: 'Shom, atlas de courants de marée 2D' })).toBeVisible();
  await shot(page, 'desktop-sources', '.gates__sources');

  await leave.focus();
  await page.keyboard.press('Enter');
  await expect(gates).toContainText('bonne heure de marée');
  await expect(gates.locator('.gates__item--change')).toHaveCount(0);
  await expect(page.locator('.route-verdict')).toBeVisible();
  await shot(page, 'desktop-right-hour');
});

test('nothing is added on a route without a pass', async ({ page }) => {
  await open(page, OPEN_SEA);
  await expect(page.locator('.gates')).toHaveCount(0);
});

test('« Arriver avant » plans the last departure in time, the pass at its hour', async ({ page }) => {
  await open(page, SOUTHBOUND);
  await page.getByRole('radio', { name: 'Arriver avant' }).click();
  await expect(arriveField(page)).toBeVisible();
  await arriveField(page).fill('2026-12-17T18:00');
  await arriveField(page).blur();
  const note = page.getByTestId('route-arrive-note');
  await expect(note).toContainText('Dernier départ dans vos limites');
  await expect(page.getByTestId('route-gates')).toContainText('bonne heure de marée');
  await expect(page).toHaveURL(/2026-12-1/);
  await shot(page, 'desktop-arrive', '.arrive');

  await arriveField(page).fill('2026-12-17T07:30');
  await arriveField(page).blur();
  await expect(page.getByTestId('route-arrive-none')).toContainText('Trop tôt');
  await expect(note).toContainText('Trop tôt');
  await expect(page.locator('.plan:not(.departures)')).toHaveCount(0);
  await shot(page, 'desktop-arrive-none', '.arrive');
});

for (const [name, width, query, zoom, scheme] of [
  ['phone-390', 390, '', 1, 'light'],
  ['phone-320-dark', 320, '', 1, 'dark'],
  ['phone-390-english', 390, '&lang=en', 1, 'light'],
  ['phone-390-text-200', 390, '', 2, 'light']
] as const) {
  test(`fits the screen: ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: scheme });
    if (query) await page.addInitScript(() => localStorage.setItem('kornog.lang.v1', 'en'));
    await open(page, SOUTHBOUND);
    if (zoom > 1) await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    const leave = page.getByTestId('route-gates-hours').getByRole('button').first();
    await expect(leave).toBeVisible();
    expect((await leave.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const wide = await page.locator('.gates, .arrive').evaluateAll((all) => all.some((el) => el.scrollWidth > el.clientWidth + 1));
    expect(wide).toBe(false);
    await shot(page, name);
    // The fields are folded under the result
    if (await page.locator('.route__setup').isHidden()) await page.locator('.route-line').click();
    await page.getByRole('radio', { name: /Arriver avant|Arrive before/ }).click();
    await expect(arriveField(page)).toBeVisible();
    await expect(page.getByTestId('route-arrive-note')).toContainText(/Dernier départ|Latest departure|Aucun départ|No departure/);
    expect(await page.locator('.arrive').evaluate((el) => el.scrollWidth > el.clientWidth + 1)).toBe(false);
    await shot(page, `${name}-arrive`, '.arrive');
  });
}
