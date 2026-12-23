import { expect, test, type Page } from '@playwright/test';

// « What changed since last night » and the hours over a sill, on the home card and in the place
// panel. Open-Meteo is mocked; the forecast seen the night before is put in the device's storage.

const H = 3600;
const HOME = { name: 'Saint-Malo', lat: 48.64, lon: -2.03, region: 'Bretagne, France' };
const SILL = { v: 1, places: [{ k: '48.6400,-2.0300', sill: 4, draught: 1.8, margin: 0.5 }] };
const kn = (v: number) => v / 1.943844;

async function mock(page: Page, o: { models?: boolean; delay?: number } = {}) {
  const t0 = Math.floor(Date.now() / 86_400_000) * 86_400;
  const time = Array.from({ length: 16 * 24 }, (_, i) => t0 + i * H);
  const soon = Math.floor(Date.now() / 1000 / H) * H + 30 * H;
  const value = (n: string, t: number, i: number) => (/direction/.test(n) ? 240 : /gust/.test(n) ? kn(t === soon ? 26 : 18) : /wind_speed/.test(n) ? kn(12) + (i % 5) / 100 : /pressure/.test(n) ? 1015 : /is_day/.test(n) ? Number(i % 24 > 6 && i % 24 < 20) : /temperature/.test(n) ? 12 : 0);
  await page.route(/api\.open-meteo\.com\/v1\/forecast/, async (route) => {
    const url = new URL(route.request().url());
    const names = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const models = (url.searchParams.get('models') ?? '').split(',').filter((m) => m && m !== 'best_match');
    if (models.length && o.delay) await new Promise((r) => setTimeout(r, o.delay));
    const series = models.length ? (o.models === false ? [] : [['wind_speed_10m_meteofrance_arome_seamless', time.map((t, i) => value('wind_speed_10m', t, i))]]) : names.map((n) => [n, time.map((t, i) => value(n, t, i))]);
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: Object.fromEntries([['time', time], ...series]) }) });
  });
  await page.route(/marine-api\.open-meteo\.com/, (route) => {
    const names = (new URL(route.request().url()).searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: Object.fromEntries([['time', time], ...names.map((n) => [n, time.map(() => 1.2)])]) }) });
  });
  await page.route(/meta\.json/, (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ last_run_initialisation_time: Math.floor(Date.now() / 1000) - 4 * H, last_run_availability_time: Math.floor(Date.now() / 1000) - 2 * H }) }));
}
/** What was seen ten hours ago: gusts of 18 kt all along. */
function night() {
  const at = Math.floor(Date.now() / 1000) - 10 * H;
  const start = Math.floor(at / H) * H;
  const run = at - 4 * H;
  return { v: 1, places: [{ k: '48.640,-2.030', at, lat: HOME.lat, lon: HOME.lon, m: ['AROME', 'MFWAM'], h: Array.from({ length: 110 }, (_, i) => [start + i * H, 6.2, 9.26, 240, 1.2, 0, 1, 0, run, 1, run]) }] };
}
const seed = (page: Page, values: Record<string, unknown>) => page.addInitScript((v) => {
  for (const [k, x] of Object.entries(v)) if (localStorage.getItem(k) === null) localStorage.setItem(k, JSON.stringify(x));
}, { 'kornog.home.v1': HOME, 'kornog.home-question.v1': 'seen', ...values });
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } as const;
const openTide = async (page: Page) => {
  await page.locator('.home__open').click();
  await page.getByRole('tab', { name: 'Mer' }).click();
  await expect(page.locator('.sill')).toBeVisible();
};

test.describe('phone', () => {
  test.use(PHONE);

  test('the change since last night comes without moving anything, and is still there on reopening', async ({ page }) => {
    await mock(page, { delay: 1500 });
    await seed(page, { 'kornog.seen.v1': night(), 'kornog.sill.v1': SILL });
    await page.goto('./');
    const line = page.locator('.home .changes__text');
    await expect(line).toContainText('Comparaison avec la prévision vue');
    await expect(page.locator('.home .today__events')).toContainText('Pleine mer');
    // From the line itself: the wind measured nearby comes above it, from another service
    const top = () => page.locator('.home .today__events').evaluate((el) => el.getBoundingClientRect().top - el.closest('.today')!.querySelector('.changes')!.getBoundingClientRect().top);
    const before = await top();
    await expect(line).toHaveText(/^Depuis .+ : rafales 18\s→\s26\snd /);
    expect(await top()).toBe(before);
    await page.reload();
    await expect(line).toHaveText(/^Depuis .+ : rafales 18\s→\s26\snd /);
    await page.locator('.home__open').click();
    const panel = page.locator('.point-panel');
    await expect(panel.locator('.changes__text')).toHaveText(/^Depuis .+ : rafales 18\s→\s26\snd /);
    await panel.getByText('Sources et limites').click();
    await expect(panel.locator('.today-more')).toContainText('Kornog ne signale pas un écart de moins de 5 nd');
  });

  test('nothing is said when the models are not known, nor on the first visit', async ({ page }) => {
    await mock(page, { models: false });
    await seed(page, { 'kornog.seen.v1': night() });
    await page.goto('./');
    await expect(page.locator('.home .today__events')).toContainText('Pleine mer');
    await expect(page.locator('.home .changes__text')).toHaveText('');
    await page.evaluate(() => localStorage.removeItem('kornog.seen.v1'));
    await page.addInitScript(() => localStorage.removeItem('kornog.seen.v1'));
    await page.reload();
    await expect(page.locator('.home .today__events')).toContainText('Pleine mer');
    await expect(page.locator('.home .changes')).toBeHidden();
  });

  test('a sill typed once answers in the tide tab and on the home card', async ({ page }) => {
    await mock(page);
    await seed(page, { 'kornog.anchor-boat.v1': { draught: '1,8' } });
    await page.goto('./');
    await expect(page.locator('.home .today__events')).toContainText('Pleine mer');
    await expect(page.locator('.home .today__sill')).toHaveCount(0);
    await openTide(page);
    await page.locator('.sill summary').click();
    await expect(page.getByLabel('Tirant d’eau')).toHaveValue('1,8');
    await page.getByRole('button', { name: 'Calculer mes heures' }).click();
    await expect(page.getByLabel(/^Hauteur du seuil/)).toBeFocused();
    await expect(page.getByLabel(/^Hauteur du seuil/)).toHaveAccessibleDescription(/zéro des cartes.*Indiquez la hauteur/);
    await page.keyboard.type('4');
    await page.keyboard.press('Enter');
    await expect(page.locator('.sill__answer')).toHaveText(/^Vous passez /);
    await expect(page.locator('.sill details')).not.toHaveAttribute('open', '');
    await page.getByRole('button', { name: 'Fermer la prévision' }).click();
    await expect(page.locator('.home .today__sill')).toHaveText(/^Seuil : vous passez .+\d\d:\d\d/);
  });
});

for (const [name, viewport, scale] of [['320 px', { width: 320, height: 640 }, 1], ['200 % text', { width: 390, height: 844 }, 2]] as const)
  test.describe(name, () => {
    test.use({ ...PHONE, viewport });
    test('neither the card nor the form overflows sideways', async ({ page }) => {
      await mock(page);
      await seed(page, { 'kornog.seen.v1': night(), 'kornog.sill.v1': SILL });
      await page.addInitScript((s) => addEventListener('DOMContentLoaded', () => (document.documentElement.style.fontSize = `${s * 100}%`)), scale);
      await page.goto('./');
      await expect(page.locator('.home .changes__text')).toHaveText(/^Depuis /);
      await expect(page.locator('.home .today__sill')).toBeVisible();
      const wide = (sel: string) => page.locator(sel).evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(await wide('.home__body')).toBeLessThanOrEqual(0);
      await openTide(page);
      // By the keyboard: at half height a small screen shows a few lines of the tab only
      await page.locator('.sill summary').press('Enter');
      expect(await wide('.sill')).toBeLessThanOrEqual(0);
      const box = await page.getByRole('button', { name: 'Calculer mes heures' }).boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    });
  });
