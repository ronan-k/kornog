import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './fixtures';

/** Houat, Treac'h er Gourèd. */
const HOUAT = { latitude: 47.386, longitude: -2.945, accuracy: 8 };
test.use({ geolocation: HOUAT, permissions: ['geolocation'] });

/** A westerly of 12 kn, gusts 20, veering north after eight hours; a swell of 0.8 m. */
async function mockWeather(page: Page) {
  const series = (url: URL, value: (name: string, i: number) => number) => {
    const t0 = Math.floor(Date.now() / 3_600_000) * 3600;
    const n = 16 * 24;
    const out: Record<string, number[]> = { time: Array.from({ length: n }, (_, i) => t0 + i * 3600) };
    for (const name of (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean)) out[name] = Array.from({ length: n }, (_, i) => value(name, i));
    return JSON.stringify({ latitude: 47.4, longitude: -3, utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: out });
  };
  await page.route(/api\.open-meteo\.com\/v1\/forecast/, (r) => r.fulfill({ contentType: 'application/json', body: series(new URL(r.request().url()), (n) => (/gust/.test(n) ? 20 * 0.514444 : /direction/.test(n) ? 270 : 12 * 0.514444)) }));
  await page.route(/marine-api\.open-meteo\.com/, (r) => r.fulfill({ contentType: 'application/json', body: series(new URL(r.request().url()), (n) => (/height/.test(n) ? 0.8 : /period/.test(n) ? 11 : /direction/.test(n) ? 247 : 0)) }));
}
const openTool = async (page: Page) => {
  await page.getByRole('button', { name: 'Outils', exact: true }).click();
  await page.getByRole('button', { name: 'Mouillage : chaîne et alarme' }).click();
  await expect(page.getByTestId('scope')).toBeVisible();
};

for (const [name, width, height] of [['a phone', 390, 844], ['a narrow phone', 320, 700]] as const) {
  test.describe(`the coming night on ${name}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true });
    test('wind, shore and swell in four lines, nothing overflowing', async ({ page }) => {
      await mockWeather(page);
      await page.goto('./?c=47.386,-2.945,13');
      await openTool(page);
      const night = page.getByTestId('scope-night');
      await expect(night).toContainText('Vent d’O jusqu’à 12');
      // Real coastline of the basemap
      await expect(night).toContainText(/Par vent d’O\s: (côte à|ouvert)/);
      await expect(night).toContainText('Houle au large : 0,8');
      await expect(night).toContainText('La prévision peut se tromper');
      expect(await night.locator('.scope__night-lines p').count()).toBeLessThanOrEqual(4);
      expect(await page.getByTestId('scope').evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
      // Nothing typed yet: it starts on the first screen, with no line repeating it
      await expect(night.getByRole('heading')).toBeInViewport();
      await expect(page.getByTestId('scope-night-jump')).toBeHidden();
      for (const [id, v] of [['depth', '5'], ['bow', '1,2'], ['length', '10'], ['draught', '1,8']]) await page.getByTestId(`scope-${id}`).fill(v);
      // Pushed down by the answer: one tap from the top of the tool
      await page.getByTestId('scope-night-jump').click();
      await expect(night.getByRole('heading')).toBeInViewport();
      const axe = await new AxeBuilder({ page }).include('.scope').analyze();
      expect(axe.violations.map((v) => v.id)).toEqual([]);
    });
  });
}

test('without the forecast, the night says so and nothing more', async ({ page }) => {
  await page.route(/open-meteo\.com/, (r) => r.abort());
  await page.goto('./?c=47.386,-2.945,13');
  await page.getByTestId('anchor-open').click();
  await expect(page.getByTestId('scope-night')).toContainText('Pas de prévision');
  await expect(page.getByTestId('scope-night').locator('.scope__night-lines p')).toHaveCount(1);
});
