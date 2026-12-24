import type { Locator } from '@playwright/test';
import { expect, test, type Page } from './fixtures';

// A sailor who opens Kornog for the first time: nothing over the ways out, one word for one action,
// a screen that can be read with large text and at night.

const PHONE = { width: 390, height: 844 };
const ROUTE = '47.6,-4.3;47.4,-4.3';
test.use({ viewport: PHONE, hasTouch: true, serviceWorkers: 'block', geolocation: { latitude: 47.62, longitude: -4.36, accuracy: 8 }, permissions: ['geolocation'] });

const largeText = (page: Page) => page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
/** Whole on the screen, and what a finger meets at its centre and near its corners. */
const free = (l: Locator) => l.evaluate((e) => {
  const r = e.getBoundingClientRect();
  if (r.top < -0.5 || r.left < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) return false;
  return [[0.5, 0.5], [0.1, 0.2], [0.9, 0.2], [0.1, 0.8], [0.9, 0.8]].every(([x, y]) => e.contains(document.elementFromPoint(r.x + r.width * x, r.y + r.height * y)));
});
async function sail(page: Page) {
  await page.goto(`./?c=47.5,-4.3,10&trajet=${encodeURIComponent(ROUTE)}`);
  await expect(page.locator('.plan:not(.departures)')).toBeVisible();
  await page.getByTestId('route-navigate').click();
  await expect(page.getByTestId('nav-hud')).toBeVisible();
  await expect(page.getByTestId('nav-dist')).toContainText('NM');
}

/* ---------------------------------------------------------------- a notice under way */

for (const [width, height, large, open] of [[390, 844, false, false], [320, 568, false, false], [390, 844, true, false], [390, 844, false, true], [844, 390, false, false], [1000, 700, false, false]] as const)
  test(`a notice under way hides no button of the navigation: ${width}x${height}${large ? ', text 200 %' : ''}${open ? ', enlarged' : ''}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await sail(page);
    if (large) await largeText(page);
    if (open) await page.keyboard.press('c');
    // « Retour » under way asks before it leaves
    await page.evaluate(() => history.back());
    const notice = page.locator('.notice');
    await expect(notice).toBeVisible();
    await shot(page, `notice-${width}x${height}${large ? '-200' : ''}${open ? '-open' : ''}`);
    for (const id of ['nav-stop', 'nav-prev', 'nav-next', 'nav-collapse']) expect(await free(page.getByTestId(id)), id).toBe(true);
    expect(await free(notice.locator('.notice__close'))).toBe(true);
    if (width === 390 && !large && !open) for (const b of await page.locator('.bottom__actions .btn:visible').all()) expect(await free(b)).toBe(true);
  });

/* ---------------------------------------------------------------- one word for one action */

test('« Y aller » is the word for the route to a place, on a phone and on a computer', async ({ page }) => {
  await page.goto('./?c=48.3,-4.6,9&pt=48.28,-4.6,forecast,Camaret-sur-Mer');
  const go = page.getByRole('button', { name: 'Y aller : itinéraire vers ce lieu' });
  await expect(go).toHaveText('Y aller');
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect(go).toHaveCount(1);
  await expect(go).toHaveText('Y aller');
  await expect(page.getByRole('button', { name: 'Partir d’ici' })).toBeVisible();
});

test('the empty route tool of a phone has one way out', async ({ page }) => {
  await page.goto('./?c=48.3,-4.6,9');
  await page.locator('.tools-btn').tap();
  await page.locator('.toolbar [data-tool="route"]').tap();
  const sheet = page.locator('.tool-sheet');
  const close = sheet.getByRole('button', { name: 'Fermer l’outil' });
  await expect(close).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Terminer' })).toBeHidden();
  await page.waitForTimeout(400);
  await shot(page, 'route-empty');
  await close.tap();
  await expect(sheet).toBeHidden();
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.locator('.toolbar [data-tool="route"]').click();
  await expect(page.getByRole('button', { name: 'Terminer' })).toBeVisible();
});

/* ---------------------------------------------------------------- large text */

for (const [width, height] of [[320, 568], [390, 844]] as const)
  test(`the weather map with text at 200 %, ${width}x${height}: the search is free and the map is seen`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('./?c=48.3,-4.6,9');
    await expect(page.locator('.timeline__time')).not.toHaveText('—');
    await largeText(page);
    await page.waitForTimeout(400);
    await shot(page, `map-200-${width}`);
    const seen = () => page.evaluate(() => document.querySelector('.bottom')!.getBoundingClientRect().top - document.querySelector('.search')!.getBoundingClientRect().bottom);
    expect(await seen()).toBeGreaterThan(height * 0.25);
    expect(await free(page.locator('.search'))).toBe(true);
    for (const b of await page.locator('.bottom :is(button, .timeline__ruler):visible').all()) expect(await free(b)).toBe(true);
    // The scale is behind the arrow, and leaves the search free too
    await page.locator('.details-btn').tap();
    await expect(page.locator('.legend')).toBeVisible();
    await page.waitForTimeout(300);
    await shot(page, `map-200-${width}-open`);
    expect(await seen()).toBeGreaterThanOrEqual(0);
    expect(await free(page.locator('.search'))).toBe(true);
  });

/* ---------------------------------------------------------------- at night */

for (const theme of ['light', 'dark'] as const)
  test(`the key of the chart is read at night, red on black: ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(() => localStorage.setItem('kornog.nav.v1', JSON.stringify({ night: true })));
    await sail(page);
    await page.getByTestId('chart-key-toggle').click();
    await expect(page.locator('.chart-key__note')).toBeVisible();
    await shot(page, `night-key-${theme}`);
    const said = await page.locator('.chart-key').evaluate((key) => {
      const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const rgb = (...colours: string[]) => {
        pen.clearRect(0, 0, 1, 1);
        for (const c of colours) (pen.fillStyle = c), pen.fillRect(0, 0, 1, 1);
        return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const veil = rgb(getComputedStyle(document.querySelector('.night-veil')!).backgroundColor);
      const seen = (c: number[]) => c.map((v, i) => (v * veil[i]) / 255);
      const light = (c: number[]) => c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
      // The card over the brightest the map can be under it
      const ground = seen(rgb('#fff', getComputedStyle(key).backgroundColor));
      return [...key.querySelectorAll('*')]
        .filter((e) => (e as HTMLElement).offsetParent && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()))
        .map((e) => {
          const ink = seen(rgb(getComputedStyle(e).color));
          return { text: e.textContent!.trim().slice(0, 30), ratio: Math.round(((light(ink) + 0.05) / (light(ground) + 0.05)) * 100) / 100, red: ink[0] > 2 * Math.max(ink[1], ink[2]) };
        });
    });
    if (process.env.SHOTS) console.log(theme, said);
    expect(said.length).toBeGreaterThan(4);
    expect(said.filter((s) => s.ratio < 4.5 || !s.red)).toEqual([]);
  });
