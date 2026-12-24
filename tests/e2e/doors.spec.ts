import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './fixtures';

// Few doors, the useful ones first, and nothing further than two taps from the map. Forecasts are mocked.

const HOURS = 16 * 24;
async function mock(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.route(/(api|ensemble-api|marine-api|air-quality-api)\.open-meteo\.com\/v1\//, async (route) => {
    const url = new URL(route.request().url());
    asked.push(url.hostname);
    const t0 = Math.floor(Date.now() / 86_400_000) * 86400;
    const names = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const models = (url.searchParams.get('models') ?? '').split(',').filter(Boolean);
    const value = (n: string) => (/direction/.test(n) ? 270 : /gust/.test(n) ? 8 : /wind/.test(n) ? 6 : /pressure/.test(n) ? 1015 : /aqi/.test(n) ? 25 : 1);
    const hourly: Record<string, number[]> = { time: Array.from({ length: HOURS }, (_, i) => t0 + i * 3600) };
    for (const n of names) for (const m of models.length > 1 ? models : ['']) hourly[m ? `${n}_${m}` : n] = Array.from({ length: HOURS }, () => value(n));
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ latitude: 48.3, longitude: -4.75, utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly }) });
  });
  return asked;
}
const map = async (page: Page, query = '') => {
  await page.goto(`./?c=48.3,-4.6,9${query}`);
  await expect(page.locator('.timeline')).toBeVisible();
};
const serious = async (page: Page, part: string) => {
  const { violations } = await new AxeBuilder({ page }).include(part).analyze();
  return violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};
const TILES = ['Favoris', 'Ma position', 'Itinéraire', 'Mouillage', 'Régate', 'Zones hors ligne'];

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('six tools, then the rest as lines, all in sight without a scroll', async ({ page }) => {
    await mock(page);
    await map(page);
    await page.locator('.tools-btn').tap();
    const words = await page.locator('.toolbar button:visible').evaluateAll((bs) => bs.map((b) => b.dataset.label));
    expect(words).toEqual([...TILES, 'Vue cockpit', 'Mesurer une distance', 'Partager cette vue', 'Réglages', 'Aide']);
    for (const b of await page.locator('.toolbar button:visible').all()) {
      await expect(b).toBeInViewport({ ratio: 1 });
      expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(await serious(page, '.top-right')).toEqual([]);
  });

  test('two taps from the map: cockpit, measure, two models', async ({ page }) => {
    await mock(page);
    await map(page);
    await page.locator('.tools-btn').tap();
    await page.getByRole('button', { name: 'Vue cockpit' }).tap();
    await expect(page.getByTestId('cockpit')).toBeVisible();
    await page.keyboard.press('c');
    await expect(page.getByTestId('cockpit')).toBeHidden();

    await page.locator('.tools-btn').tap();
    await page.getByRole('button', { name: 'Mesurer une distance' }).tap();
    await expect(page.getByRole('heading', { name: 'Mesurer une distance' })).toBeVisible();
    await page.getByRole('button', { name: 'Terminer' }).tap();

    await page.locator('.layers-btn').tap();
    const compare = page.getByTestId('compare-models');
    await expect(compare).toBeInViewport({ ratio: 1 });
    expect(await serious(page, '.drawer')).toEqual([]);
    await compare.tap();
    await expect(page.locator('.drawer')).toBeHidden();
    await expect(page.locator('.split')).toBeVisible();
    await expect(page.getByTestId('model-chip-b')).toBeVisible();
    await page.getByRole('button', { name: 'Fermer la comparaison' }).tap();
    await expect(page.locator('.split')).toBeHidden();
  });

  test('« Naviguer » shows once a route is there, even with its tool closed', async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 48.33, longitude: -4.7 });
    await mock(page);
    await map(page);
    await page.locator('.tools-btn').tap();
    await expect(page.getByTestId('nav-start')).toBeHidden();
    await map(page, '&trajet=48.32,-4.75;48.31,-4.65');
    await expect(page.getByTestId('route-navigate')).toBeEnabled();
    await page.getByRole('button', { name: 'Fermer l’outil' }).tap();
    await page.locator('.tools-btn').tap();
    await page.getByTestId('nav-start').tap();
    await expect(page.locator('html')).toHaveAttribute('data-navigating', 'on');
    await expect(page.getByTestId('nav-start')).toBeHidden();
  });

  test('a link saved on the air opens the forecast on it; the fold asks only when opened', async ({ page }) => {
    const asked = await mock(page);
    await map(page, '&pt=48.3,-4.75,air');
    await expect(page.getByRole('tab', { name: 'Prévision' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.aqi')).toBeInViewport({ timeout: 15_000 });
    await expect(page.locator('.air-fold .uplot').first()).toBeAttached();
    await page.locator('.air-fold > summary').tap();
    await expect(page).toHaveURL(/pt=48\.3,-4\.75,forecast/);

    asked.length = 0;
    await map(page, '&pt=48.31,-4.76');
    await expect(page.locator('.today__tile')).toContainText('nd');
    expect(asked).not.toContain('air-quality-api.open-meteo.com');
  });

  test('the models: three views under one tab, each with its address', async ({ page }) => {
    // The contrast is read on a panel that is there, not on one that fades in
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mock(page);
    await map(page, '&pt=48.3,-4.75');
    await page.getByRole('tab', { name: 'Modèles' }).tap();
    await expect(page.locator('.wg--models')).toBeVisible();
    const choice = page.getByRole('group', { name: 'Interroger les modèles' });
    await choice.getByRole('button', { name: 'Ensembles' }).tap();
    await expect(page.getByTestId('ensemble-advanced')).toBeVisible();
    await expect(page.locator('.wg--models')).toBeHidden();
    await expect(page).toHaveURL(/pt=48\.3,-4\.75,ensembles/);
    await page.reload();
    await expect(choice.getByRole('button', { name: 'Ensembles' })).toHaveAttribute('aria-pressed', 'true');
    expect(await serious(page, '.point-panel')).toEqual([]);
  });
});

for (const [width, height] of [[320, 640], [844, 390]] as const)
  test(`no tool, tab or choice is cut at ${width}x${height}, nor with large text`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await mock(page);
    for (const large of [false, true]) {
      await map(page, '&pt=48.3,-4.75,ensembles');
      if (large) await page.addStyleTag({ content: 'html { font-size: 200% !important }' });
      await expect(page.locator('.models-choice')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${large}`).toBeLessThanOrEqual(width);
      const last = page.getByRole('tab', { name: 'Modèles' });
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport({ ratio: 0.99 });
      await page.keyboard.press('Escape');
      const cut = await page.locator('.models-choice button').evaluateAll((bs) => bs.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent));
      expect(cut, `${large}`).toEqual([]);
    }
  });

test('computer: two clicks to compare two models, from the name of the model', async ({ page }) => {
  await mock(page);
  await map(page);
  await page.getByTestId('model-chip').click();
  await page.getByRole('dialog', { name: 'Modèle de prévision' }).getByRole('button', { name: 'Comparer deux modèles' }).click();
  await expect(page.locator('.split')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('computer: the tabs and the models by the keyboard', async ({ page }) => {
  await mock(page);
  await map(page, '&pt=48.3,-4.75');
  await page.getByRole('tab', { name: 'Prévision' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Quand sortir ?' })).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(page.locator('.wg--models')).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('.models-choice button', { hasText: 'Ensembles' })).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page).toHaveURL(/ensembles/);
});

test('phone: the favourites open without hiding the title and the cross of the tools', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await map(page);
  await page.getByRole('button', { name: 'Outils' }).click();
  const title = page.getByRole('heading', { name: 'Outils' });
  await expect(title).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Favoris', exact: true }).click();
  await expect(page.locator('#favourites-menu')).toBeInViewport({ ratio: 0.5 });
  await expect(title).toBeInViewport({ ratio: 1 });
});
