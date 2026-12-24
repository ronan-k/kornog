import { expect, test, type Page } from './fixtures';

/** Is the middle of this element what a finger would touch there? */
const reachable = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    const b = el.getBoundingClientRect();
    const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return b.width > 0 && b.bottom <= innerHeight && el.contains(hit);
  }, selector);

for (const [name, viewport] of [
  ['portrait', { width: 390, height: 844 }],
  ['small portrait', { width: 360, height: 740 }],
  ['landscape', { width: 844, height: 390 }]
] as const) {
  test.describe(`place open on a phone, ${name}`, () => {
    test.use({ viewport, hasTouch: true, isMobile: true });

    test('the hour can be changed while the place and the map are in sight', async ({ page }) => {
      await page.goto('./?c=47.5,-3,8&pt=47.58,-3.02,forecast');
      const ruler = page.getByRole('slider', { name: 'Heure de la prévision' });
      await expect(ruler).toHaveAttribute('aria-valuetext', /\d/);
      const wind = page.locator('.place-hour');
      await expect(wind).toHaveText(/^[NSEO]+ \d+ nd/);
      const panel = page.locator('.point-panel');
      const snaps = name === 'landscape' ? [null] : ['half', 'peek'];
      for (const snap of snaps) {
        if (snap === 'peek') await page.locator('.point-panel .sheet__handle').press('ArrowDown');
        if (snap) await expect(panel).toHaveAttribute('data-snap', snap);
        await expect.poll(() => reachable(page, '.timeline__ruler')).toBe(true);
        expect(await reachable(page, '.timeline__controls > :last-child')).toBe(true);
        // The wind of the place is on screen, not under the bar
        const tile = (await page.locator('.today__tile').boundingBox())!;
        const bar = (await page.locator('.timeline').boundingBox())!;
        if (name !== 'landscape') expect(tile.y + tile.height).toBeLessThanOrEqual(bar.y + 1);
        const before = await ruler.getAttribute('aria-valuenow');
        await page.getByRole('button', { name: 'Pas suivant' }).tap();
        await expect(ruler).not.toHaveAttribute('aria-valuenow', before!);
        await expect(wind).toHaveText(/^[NSEO]+ \d+ nd/);
      }
      // Large enough to aim at a day
      const box = (await page.locator('.timeline__ruler').boundingBox())!;
      expect(box.width).toBeGreaterThan(280);
      expect(box.height).toBeGreaterThan(32);
    });
  });
}

test.describe('first visit', () => {
  test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

  test('one question, room to do something else, and it does not come back', async ({ page }) => {
    await page.goto('./?c=47.5,-3,8');
    const card = page.locator('.home-question');
    await expect(card).toBeVisible();
    expect((await card.boundingBox())!.height).toBeLessThan(330);
    expect(await reachable(page, '.search input')).toBe(true);
    await expect.poll(() => reachable(page, '.timeline__ruler')).toBe(true);
    await page.getByRole('button', { name: 'Outils', exact: true }).tap();
    await expect(card).toBeHidden();
    await page.getByRole('button', { name: 'Aide', exact: true }).tap();
    const help = page.getByRole('dialog', { name: 'Aide' });
    await expect(help).toContainText('bulletin marine officiel');
    await help.getByText('Nœuds et Beaufort').tap();
    await expect(help.getByRole('row', { name: /F7/ })).toContainText('28 à 33');
    await page.goBack();
    await expect(help).toBeHidden();
    await page.reload();
    await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
    await expect(page.locator('.search input')).toBeVisible();
    await expect(card).toBeHidden();
  });
});

test('the search comes before the map for the keyboard', async ({ page }) => {
  await page.goto('./?c=47.5,-3,8');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  const input = page.locator('.search input');
  for (let i = 0; i < 3 && !(await input.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
});

test.describe('slow network', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });

  test('a place can be searched and read while the map is still loading', async ({ page }) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    // Not the style: the map opens without it after a moment
    await page.route(/\/map-part[-.][^/]*(js|ts)(\?|$)/, async (route) => {
      await held;
      await route.continue().catch(() => undefined);
    });
    await page.goto('./', { waitUntil: 'commit' });
    await expect(page.locator('.start-note')).toHaveText(/Chargement du fond de carte/, { timeout: 5000 });
    await page.getByRole('combobox').first().fill('Brest');
    await page.getByRole('option').first().tap();
    await expect(page.locator('.today__tile')).toContainText('nd');
    await expect(page.locator('canvas.maplibregl-canvas')).toHaveCount(0);
    release();
    // The late map keeps the place open and takes its hour
    await expect(page.locator('.place-hour')).toHaveText(/nd/);
    await expect(page.locator('.point-panel')).toBeVisible();
    await expect(page.locator('.start-note')).toHaveCount(0);
  });

  test('before any script runs, the page is not blank', async ({ page }) => {
    await page.route(/\/(src|assets)\/.*\.(ts|js)/, () => undefined);
    await page.goto('./', { waitUntil: 'commit' });
    await expect(page.getByText('Chargement de Kornog…')).toBeVisible({ timeout: 3000 });
  });
});

test('a map code that does not load is said, and can be asked for again', async ({ page }) => {
  let blocked = true;
  await page.route(/\/map-part[-.][^/]*(js|ts)(\?|$)/, (route) => (blocked ? route.abort() : route.continue()));
  await page.goto('./?c=47.5,-3,8');
  const notice = page.locator('.notice[data-id="map-part"]');
  await expect(notice).toContainText('La carte n’a pas pu être chargée');
  await expect(page.locator('.start-note')).toHaveCount(0);
  // The forecast still works meanwhile
  await page.locator('.search input').fill('Brest');
  await page.getByRole('option').first().click();
  await expect(page.locator('.today__tile')).toContainText('nd');
  await expect.poll(() => page.url()).toContain('pt=');
  blocked = false;
  await notice.getByRole('button', { name: 'Réessayer' }).click();
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await expect(page.locator('.point-panel')).toBeVisible();
});

test.describe('sheet of a place while the map is on its way', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the height chosen stays when the map arrives, and on another tab', async ({ page }) => {
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/map-part[-.][^/]*(js|ts)(\?|$)/, async (route) => {
      await gate;
      await route.continue();
    });
    await page.goto('./?c=47.5,-3,8&pt=47.58,-3.02,forecast');
    const panel = page.locator('.point-panel');
    await panel.locator('.sheet__handle').press('ArrowUp');
    await expect(panel).toHaveAttribute('data-snap', 'full');
    release();
    await expect(page.locator('.timeline')).toBeAttached();
    await expect(panel).toHaveAttribute('data-snap', 'full');
    await page.getByRole('tab', { name: 'Mer', exact: true }).tap();
    await expect(page.getByRole('tab', { name: 'Mer', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(panel).toHaveAttribute('data-snap', 'full');
  });
});

test.describe('phone on the time of the place', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the time zone is not told, and the word of the legend is clear of its unit', async ({ page }) => {
    await page.goto('./?c=47.5,-3,8');
    const [word, unit] = [page.locator('.legend__title'), page.locator('.legend__unit')];
    await expect(unit).toBeVisible();
    const gap = (await unit.boundingBox())!.x - ((await word.boundingBox())!.x + (await word.boundingBox())!.width);
    expect(gap).toBeGreaterThanOrEqual(3);
    await page.goto('./?c=47.5,-3,8&pt=47.58,-3.02,forecast');
    await expect(page.locator('.today__speed').first()).toContainText('nd');
    await expect(page.locator('.point-panel__zone')).toBeEmpty();
  });
});

test.describe('very narrow screen', () => {
  // A phone left on the time of another place: the zone is told
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true, timezoneId: 'Atlantic/Azores' });

  test('the line under the name of a place is read whole, time zone included', async ({ page }) => {
    await page.goto('./?c=47.5,-3,8&pt=47.58,-3.02,forecast');
    await expect(page.locator('.point-panel__zone')).toHaveText(/Heure locale : Europe\/Paris/);
    const cut = await page.locator('.point-panel__meta').evaluate((meta) => {
      const box = meta.getBoundingClientRect();
      return [...meta.children]
        .filter((c) => c.textContent)
        .filter((c) => {
          const b = c.getBoundingClientRect();
          return c.scrollWidth > c.clientWidth + 1 || b.bottom > box.bottom + 1 || b.right > innerWidth + 1;
        })
        .map((c) => c.textContent);
    });
    expect(cut).toEqual([]);
  });
});
