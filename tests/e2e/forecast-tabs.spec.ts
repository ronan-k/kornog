import { expect, test, type Page } from './fixtures';

// Models by the hour, gust probabilities, sailing windows, sources and the weight of the panel.

const HOURS = 16 * 24;

async function mock(page: Page, gust = 12): Promise<void> {
  const fulfil = (value: (name: string, i: number) => number | null) => async (route: import('./fixtures').Route) => {
    const url = new URL(route.request().url());
    const t0 = Math.floor(Date.now() / 86_400_000) * 86400;
    const h: Record<string, (number | null)[]> = { time: Array.from({ length: HOURS }, (_, i) => t0 + i * 3600) };
    const names = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const models = (url.searchParams.get('models') ?? '').split(',').filter(Boolean);
    for (const n of names)
      for (const m of models.length > 1 ? models : ['']) h[m ? `${n}_${m}` : n] = Array.from({ length: HOURS }, (_, i) => (/ecmwf_aifs/.test(m || models[0] || '') && /gust/.test(n) ? null : value(n, i)));
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ latitude: 48.3, longitude: -4.75, utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: h }) });
  };
  const weather = (n: string, i: number) => (/direction/.test(n) ? 270 : /gust/.test(n) ? gust : /is_day/.test(n) ? Number(i % 24 > 7 && i % 24 < 19) : /precip|rain|snow/.test(n) ? 0 : /pressure/.test(n) ? 1015 : 1.5 + (i % 6) / 10);
  await page.route(/api\.open-meteo\.com\/v1\/forecast/, fulfil(weather));
  await page.route(/ensemble-api\.open-meteo\.com/, fulfil(weather));
  await page.route(/marine-api\.open-meteo\.com\/v1\/marine/, fulfil((n) => (/direction/.test(n) ? 270 : /period/.test(n) ? 9 : 0.6)));
  await page.route(/static\/meta\.json/, (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ last_run_initialisation_time: Date.parse('2026-12-22T03:00:00Z') / 1000, last_run_availability_time: 0 }) }));
}

for (const phone of [false, true]) {
  test.describe(phone ? 'phone' : 'desktop', () => {
    if (phone) test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('the forecast names its model and run, and keeps only the days and charts in sight', async ({ page }) => {
      await mock(page);
      await page.goto('./?pt=48.3,-4.75');
      await expect(page.locator('.today__source')).toContainText(/Vent et temps : .+ \(run\s22\/12, 03\sUTC\)/);
      await expect(page.locator('.forecast-table__blend').first()).toContainText(/run\s22\/12, 03\sUTC/);
      await expect(page.locator('.today__sentence strong')).toContainText(/D’ici minuit|Ce soir et demain/);
      await expect(page.locator('.day-strip__scope').first()).toHaveText('jour entier');

      const table = page.locator('table.wg');
      expect(await table.locator('td').count()).toBeLessThan(1400);
      // The last day is one scroll away, though it was not in the page
      const scroller = page.locator('.forecast-table__scroll');
      await page.locator('.point-panel').evaluate((el) => (el.dataset.snap = 'full'));
      await scroller.evaluate((el) => el.scrollIntoView());
      await scroller.evaluate((el) => (el.scrollLeft = el.scrollWidth));
      await expect(table.locator('thead button').last()).toBeInViewport();
      expect(await table.locator('td').count()).toBeLessThan(1400);

      const plots = page.locator('.point-panel .uplot');
      expect(await plots.count()).toBeLessThan(5);
      await page.locator('[data-slot="cloud"]').evaluate((el) => el.scrollIntoView());
      await expect(page.locator('[data-slot="cloud"] .uplot')).toBeVisible();
      await page.getByRole('tab', { name: 'Quand sortir ?' }).click();
      await expect(plots).toHaveCount(0);
    });

    test('models: wind first, Météo-France on top, one column sets the map', async ({ page }) => {
      await mock(page);
      await page.goto('./?pt=48.3,-4.75,models');
      const table = page.locator('.wg--models');
      await expect(table.locator('tbody th').first()).toContainText('Météo-France');
      await expect(table.locator('tbody th').first()).toContainText(/run\s22\/12, 03\sUTC/);
      await expect(page.locator('.point-panel .chart__title').nth(1)).toHaveText('Vent moyen');
      const cell = table.locator('tbody tr').first().locator('.is-trio').nth(3);
      await expect(cell).toContainText('O');
      await cell.click();
      await expect(table.locator('thead .is-picked')).toHaveCount(1);
      await expect(page).toHaveURL(/[?&]t=/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone ? 390 : 1400);
    });

    test('ensembles: chance of gusts, or a plain word when there are none', async ({ page }) => {
      await mock(page, 14);
      await page.goto('./?pt=48.3,-4.75,ensembles');
      const first = page.locator('.point-panel .chart').first();
      await expect(first).toContainText('Rafales > 25 nd : jusqu’à 100 %');
      await page.getByTestId('ensemble-advanced').locator('summary').click();
      await page.getByLabel('Seuil de rafales').fill('30');
      await page.getByLabel('Seuil de rafales').press('Enter');
      await expect(first).toContainText('Rafales > 30 nd : aucun membre');
      await page.getByLabel('Ensemble', { exact: true }).selectOption('ecmwf_aifs025');
      await expect(page.locator('.ensemble__nogust')).toContainText('ne donne pas de rafales');
      await expect(first).not.toContainText('Rafales >');
    });

    test('windows: too little wind is not danger, and a cautious profile exists', async ({ page }) => {
      await mock(page, 4);
      await page.goto('./?pt=48.3,-4.75,window');
      await expect(page.locator('.window-strip__why').nth(1)).toHaveText('trop calme');
      await expect(page.locator('.window-strip__cell.is-danger')).toHaveCount(0);
      await page.getByTestId('window-advanced').locator('summary').click();
      const own = page.getByLabel('Vent moyen max');
      await own.fill('18');
      await own.press('Enter');
      await page.getByRole('button', { name: 'Débutant, prudent' }).click();
      await expect(own).toHaveValue('12');
      await page.getByRole('button', { name: 'Les miennes' }).click();
      await expect(own).toHaveValue('18');
      await expect(page.getByRole('link', { name: /bulletin marine officiel/ })).toHaveAttribute('href', /meteofrance\.com/);
    });

    test('sea: strong gusts are told next to « no force 7 »', async ({ page }) => {
      await mock(page, 24);
      await page.goto('./?pt=48.3,-4.75,sea');
      await expect(page.locator('.sea-bulletin .chart__summary')).toContainText(/^Rafales jusqu’à 47 nd .*reste sous la force 7/);
      await expect(page.locator('.sea-bulletin').getByRole('link')).toBeVisible();
    });
  });
}

test('desktop: the place panel stops above the legend', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await mock(page);
  await page.goto('./?pt=48.3,-4.75');
  await expect(page.locator('.today__tile')).toBeVisible();
  const legend = page.locator('.legend');
  await expect(legend).toContainText('Vent');
  await expect.poll(async () => (await legend.boundingBox())!.y - ((b) => b.y + b.height)((await page.locator('.point-panel').boundingBox())!)).toBeGreaterThanOrEqual(0);
});

test('phone: « Quand sortir ? » shows the best window without scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await page.goto('./?pt=48.3,-4.75,window');
  // Winds of 3 to 4 knots in the synthetic weather: the wait is for the answer, whatever it is
  const answer = page.locator('.window-card, .window-none').first();
  await expect(answer).toBeVisible();
  await expect(answer).toBeInViewport({ ratio: 0.9 });
  const covered = await answer.evaluate((e) => {
    const b = e.getBoundingClientRect();
    return !e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height * 0.8));
  });
  expect(covered).toBe(false);
});

test('phone: the sea tab opens on the tide, then the waves, before the summary that is mostly wind', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await page.goto('./?pt=48.3,-4.75,sea');
  await expect(page.locator('.sea-bulletin')).toBeAttached();
  await expect(page.getByRole('heading', { name: 'Température de la mer' })).toBeAttached();
  // The tab is drawn again when the wind comes after the sea: the order is that of the last drawing
  const order = async () => {
    const titles = await page.locator('.point-panel h3.chart__title').allTextContents();
    return ['Marée', 'Hauteur des vagues', 'Bulletin'].map((t) => titles.findIndex((x) => x.startsWith(t)));
  };
  await expect.poll(async () => { const [tide, waves, summary] = await order(); return tide === 0 && waves > 0 && waves < summary; }).toBe(true);
  await expect(page.getByRole('heading', { name: /^Marée/ }).first()).toBeInViewport();
  await expect(page.getByRole('region', { name: 'Bulletin pour la voile', exact: true })).toBeAttached();
});
