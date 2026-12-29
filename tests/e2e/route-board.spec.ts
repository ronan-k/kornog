import { expect, test, type Page } from './fixtures';

// The sheet to take aboard and the text for someone ashore. The tides are computed in the page, so the
// clock is set: 17 December 2026. Mocked forecast, 12 kn from the west.
const NOW = Date.UTC(2026, 11, 17, 5, 30);
const H = 3600;
const T0 = NOW / 1000 - 5.5 * H;
type Place = [number, number, string?];
const SEIN: Place[] = [[48.29, -4.6, 'Camaret'], [48.13, -4.75], [48.05, -4.785], [47.9, -4.8], [47.87, -3.92, 'Concarneau <b>x</b>']];
const DEVON: Place[] = [[50.33, -4.14, 'Plymouth'], [50.2, -3.85], [50.33, -3.55, 'Dartmouth']];

test.use({ serviceWorkers: 'block' });

async function open(page: Page, points: Place[]) {
  await page.clock.setFixedTime(NOW);
  await page.route(/open-meteo\.com\/v1\/(forecast|marine)/, (route) => {
    const url = new URL(route.request().url());
    const lats = (url.searchParams.get('latitude') ?? '0').split(',');
    const vars = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const time = Array.from({ length: 16 * 24 }, (_, i) => T0 + i * H);
    const value = (name: string) => (/ocean_current/.test(name) ? null : /direction/.test(name) ? 270 : /gusts/.test(name) ? 8 : /wind_speed/.test(name) ? 6 : /wave/.test(name) ? 0.5 : 9);
    const one = { utc_offset_seconds: 0, hourly: Object.fromEntries([['time', time], ...vars.map((v) => [v, time.map(() => value(v))])]) };
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(lats.length > 1 ? lats.map(() => one) : one) });
  });
  const r = points.map(([la, lo, name]) => `${la},${lo}${name ? `,${name}` : ''}`).join(';');
  await page.goto(`./?c=48.1,-4.4,8&trajet=${encodeURIComponent(r)}`);
  await expect(page.locator('.plan:not(.departures)')).toBeVisible();
}
const share = (page: Page) => page.locator('.route-actions > .btn', { hasText: /^(Partager|Share)$/ });
const item = async (page: Page, name: RegExp) => {
  await share(page).click();
  await page.locator('.route-share .btn', { hasText: name }).click();
};
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
/** Pages of a PDF, read from its page tree. */
const pages = (pdf: Buffer) => pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length;

test('the sheet prints on one page, A5 or A4, black on white in the dark theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await open(page, SEIN);
  await share(page).click();
  await expect(page.locator('.route-share .btn').last()).toBeInViewport({ ratio: 1 });
  await share(page).click();
  await item(page, /Fiche de bord/);
  const sheet = page.getByRole('dialog').locator('.board');
  await expect(sheet).toContainText('Camaret → Concarneau <b>x</b>');
  await expect(sheet.locator('b')).toHaveCount(0);
  await expect(sheet.locator('.board__passes')).toContainText('Raz de Sein');
  await expect(sheet.locator('.board__tides')).toContainText('Arrivée, marée de Concarneau');
  await expect(sheet.locator('.board__rescue')).toHaveText(/VHF.16 · CROSS.196/);
  await expect(sheet.locator('.board__expiry')).toContainText('Prévision à renouveler après');
  await shot(page, 'board-desktop-dark');
  for (const format of ['A5', 'A4'] as const) {
    const pdf = await page.pdf({ format, printBackground: true, preferCSSPageSize: false, margin: { top: '8mm', bottom: '8mm', left: '8mm', right: '8mm' }, ...(process.env.SHOTS ? { path: `${process.env.SHOTS}/board-${format}.pdf` } : {}) });
    expect(pages(pdf), format).toBe(1);
  }
  await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
  await expect(page.locator('.board-print .board')).toHaveCSS('color', 'rgb(0, 0, 0)');
  await expect(page.locator('.board-print .board')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.locator('#app')).toBeHidden();
});

test('both work without a network once the route is computed', async ({ page, context }) => {
  await open(page, SEIN);
  await context.setOffline(true);
  await item(page, /Fiche de bord/);
  await expect(page.getByRole('dialog').locator('.board tbody tr').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(share(page)).toBeFocused();
  await expect(page.locator('.board-print')).toHaveCount(0);
  await share(page).click();
  await item(page, /Prévenir/);
  await expect(page.getByTestId('shore-text')).toContainText('appelle le CROSS au 196');
});

test('the text ashore is copied as shown, and the names stay out of every address', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, SEIN);
  const asked: string[] = [];
  page.on('request', (r) => asked.push(r.url() + (r.postData() ?? '')));
  await item(page, /Prévenir/);
  await page.getByLabel('Qui est à bord').fill('Zorglub');
  await page.getByLabel('Nom du bateau (facultatif)').fill('Gwalarn');
  await page.getByRole('button', { name: 'Copier le texte' }).click();
  await expect(page.locator('.shore__said')).toContainText('Texte copié');
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain('À bord : Zorglub');
  expect(/https?:\S+/.exec(text)![0]).not.toMatch(/Zorglub|Gwalarn/);
  expect([page.url(), ...asked].join()).not.toMatch(/Zorglub|Gwalarn/);
  await shot(page, 'shore-desktop');
});

test('no French number away from French waters', async ({ page }) => {
  await open(page, DEVON);
  await item(page, /Fiche de bord/);
  await expect(page.getByRole('dialog').locator('.board__rescue')).toHaveText(/^VHF.16$/);
  await page.keyboard.press('Escape');
  await share(page).click();
  await item(page, /Prévenir/);
  await expect(page.getByTestId('shore-text')).toContainText('secours en mer du pays');
  await expect(page.getByTestId('shore-text')).not.toContainText('196');
});

for (const [name, width, scheme, lang] of [['phone-390', 390, 'light', 'fr'], ['phone-320-dark-english', 320, 'dark', 'en']] as const) {
  test(`fits the screen: ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: scheme });
    if (lang === 'en') await page.addInitScript(() => localStorage.setItem('kornog.lang.v1', 'en'));
    await open(page, SEIN);
    await share(page).click();
    for (const b of await page.locator('.route-share .btn').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // Opened under the fold, it comes into sight by itself
    await expect(page.locator('.route-share .btn').last()).toBeInViewport({ ratio: 1 });
    await shot(page, `${name}-menu`);
    await share(page).click();
    const fits = () => page.getByRole('dialog').evaluate((d) => [d, ...d.querySelectorAll('.board, .board__legs, .dialog__body')].every((el) => el.scrollWidth <= el.clientWidth + 1));
    await item(page, /Fiche|sheet/);
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await fits()).toBe(true);
    await shot(page, `${name}-board`);
    await page.keyboard.press('Escape');
    await share(page).click();
    await item(page, /Prévenir|ashore/);
    expect(await fits()).toBe(true);
    await shot(page, `${name}-shore`);
  });
}
