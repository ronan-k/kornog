import { expect, test, type Page } from '@playwright/test';

test.use({ locale: 'en-GB' });
// Names of wind stations are proper names, mostly French: keep the live ones out of the reading
test.beforeEach(({ page }) => page.route(/winds\.mobi\/api/, (route) => route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '[]' })));

/** Texts on screen, and those a screen reader or a hover gives, that still read as French. */
const french = (page: Page) =>
  page.evaluate(() => {
    const NAMES = /Français|Langue|Météo-France|Île|Raz de Sein|Raz Blanchard|Goulet de Brest|Chenal du Four|Le Conquet|Golfe|Finistère|Chargement de Kornog…/g;
    const FRENCH = /[àâèêëîïôùûçœ]|é(?!e?s? )|(?:^|[\s’'(«])(?:le|les|des|du|une|vers|dans|sur|pour|vent|vous|votre|heures?|jours?|nuit|mer|rafales?|carte|aucun|sans|avec|est|sont|fermer|ajouter)(?=[\s,.:;!?)»’]|$)/i;
    const out = new Set<string>();
    const look = (t: string | null | undefined) => {
      const text = t?.replace(NAMES, '').trim();
      if (text && FRENCH.test(text)) out.add(text.slice(0, 90));
    };
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
      if (el.closest('[lang="fr"], script, style, .maplibregl-ctrl-attrib') || !el.checkVisibility({ visibilityProperty: true })) continue;
      for (const a of ['aria-label', 'title', 'placeholder', 'aria-valuetext', 'alt']) look(el.getAttribute(a));
      for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE) look(n.textContent);
    }
    return [...out];
  });

test('the forecast of a place speaks English in every tab', async ({ page }) => {
  await page.goto('./?c=48.3,-4.7,9&pt=48.04,-4.75');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  const tabs = page.locator('.point-panel').getByRole('tab');
  await expect(tabs.first()).toBeVisible();
  for (let i = 0; i < (await tabs.count()); i++) {
    await tabs.nth(i).click();
    await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
    await page.waitForTimeout(1500);
    expect(await french(page), `tab ${i + 1}`).toEqual([]);
  }
});

test('the tools speak English', async ({ page }) => {
  await page.goto('./?c=48.3,-4.7,9');
  await expect(page.getByRole('slider', { name: /forecast/i })).toHaveAttribute('aria-valuetext', /\d/);
  expect(await french(page), 'map').toEqual([]);
  const buttons = page.locator('.toolbar button');
  const n = await buttons.count();
  expect(n).toBeGreaterThan(9);
  for (let i = 0; i < n; i++) {
    const name = await buttons.nth(i).getAttribute('aria-label');
    // Those under « More » open with it
    if (!(await buttons.nth(i).isVisible())) await page.getByRole('button', { name: 'More tools' }).click();
    await buttons.nth(i).click();
    await page.waitForTimeout(600);
    expect(await french(page), name ?? String(i)).toEqual([]);
    await page.goto('./?c=48.3,-4.7,9');
    await expect(page.getByRole('slider', { name: /forecast/i })).toHaveAttribute('aria-valuetext', /\d/);
  }
});

test('the language is chosen in the settings, and kept', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'More tools' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByText('Français', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(page.locator('.toolbar button[aria-label="Réglages"]')).toBeAttached();
});

test('the search stays clear of the tools, beside the navigation too', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('.toolbar')).toBeVisible();
  for (const navigating of [false, true]) {
    await page.evaluate((on) => { if (on) document.documentElement.dataset.navigating = 'on'; }, navigating);
    for (const width of [900, 1024, 1090, 1100, 1280, 1440, 1500]) {
      await page.setViewportSize({ width, height: 860 });
      const over = await page.evaluate(() => {
        const a = document.querySelector('.top-left > :last-child')!.getBoundingClientRect();
        const b = document.querySelector('.toolbar')!.getBoundingClientRect();
        return a.right > b.left && a.bottom > b.top;
      });
      expect(over, `${width} ${navigating}`).toBe(false);
    }
  }
});
