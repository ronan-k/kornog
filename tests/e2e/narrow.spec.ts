import { expect, test, type Page } from './fixtures';

// The narrowest phone, 320 px, then the same with text at 200 %: nothing off the screen, no word cut.

test.use({ hasTouch: true, isMobile: true, serviceWorkers: 'block' });

const lang = (page: Page, l: string) => page.addInitScript((x) => localStorage.setItem('kornog.lang.v1', x), l);
const largeText = (page: Page) => page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
async function open(page: Page, width: number, height: number, query = '') {
  await page.setViewportSize({ width, height });
  await page.goto(`./?c=48.3,-4.6,9${query}`);
  await expect(page.locator('.timeline')).toBeVisible();
}
/** What of these elements is outside the screen, sideways or under its foot. */
const outside = (page: Page, sel: string, foot = false) => page.locator(sel).evaluateAll((all, low) => all.filter((e) => (e as HTMLElement).offsetParent).flatMap((e) => {
  const b = e.getBoundingClientRect();
  return b.left < -0.5 || b.right > innerWidth + 0.5 || (low && b.bottom > innerHeight + 0.5) ? [`${e.getAttribute('aria-label') ?? e.textContent} ${Math.round(b.left)}-${Math.round(b.right)} ${Math.round(b.bottom)}`] : [];
}), foot);

for (const [width, height, large] of [[320, 568, false], [320, 568, true], [568, 320, true]] as const) {
  test(`race tabs stay on the screen in every view: ${width}x${height}${large ? ', text 200 %' : ''}`, async ({ page }) => {
    await open(page, width, height);
    if (large) await largeText(page);
    // The position is refused here: its long explanation takes the room the tabs need
    await page.getByTestId('race-open').evaluate((b: HTMLElement) => b.click());
    await expect(page.locator('.race-warning')).toBeVisible();
    for (const view of await page.locator('.race-tab').all()) {
      await view.evaluate((b: HTMLElement) => b.click());
      await expect(view).toHaveAttribute('aria-selected', 'true');
      expect(await outside(page, '.race-tab', true)).toEqual([]);
    }
    await shot(page, `race-${width}x${height}${large ? '-200' : ''}`);
  });
}

for (const l of ['fr', 'en'])
  for (const [width, large] of [[320, false], [320, true], [390, true]] as const) {
    test(`the tiles of the tools keep their words whole: ${l}, ${width}${large ? ', text 200 %' : ''}`, async ({ page }) => {
      await lang(page, l);
      await open(page, width, 844);
      if (large) await largeText(page);
      await page.locator('.tools-btn').tap();
      await page.waitForTimeout(400);
      await shot(page, `tools-${l}-${width}${large ? '-200' : ''}`);
      // The words are drawn by ::after: the room each has, against its longest word in the same font
      const cut = await page.locator('.toolbar .btn--icon:visible').evaluateAll((all) => all.flatMap((b) => {
        const s = getComputedStyle(b);
        const a = getComputedStyle(b, '::after');
        const pen = document.createElement('canvas').getContext('2d')!;
        pen.font = `${a.fontWeight} ${a.fontSize} ${a.fontFamily}`;
        const word = Math.max(...(b as HTMLElement).dataset.label!.split(' ').map((w) => pen.measureText(w).width));
        const beside = s.flexDirection === 'row' ? b.querySelector('svg')!.getBoundingClientRect().width + parseFloat(s.columnGap || '0') : 0;
        const room = b.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - beside;
        return word > room + 0.5 ? [`${(b as HTMLElement).dataset.label}: ${Math.round(word)} in ${Math.round(room)}`] : [];
      }));
      expect(cut).toEqual([]);
      expect(await outside(page, '.toolbar .btn--icon')).toEqual([]);
    });
  }

for (const l of ['fr', 'en'])
  for (const large of [false, true])
    test(`« Modèles »: both zoom buttons on the screen at 320 px, ${l}${large ? ', text 200 %' : ''}`, async ({ page }) => {
      await lang(page, l);
      await open(page, 320, 844, '&pt=48.3,-4.75,models');
      if (large) await largeText(page);
      await expect(page.locator('.zoombar__step').first()).toBeAttached();
      await page.locator('.zoombar').first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await shot(page, `models-${l}-320${large ? '-200' : ''}`);
      expect(await outside(page, '.zoombar button')).toEqual([]);
    });

test('« Modèles » in a narrow window with a mouse: the zoom buttons too', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 844 }, hasTouch: false, isMobile: false, serviceWorkers: 'block' });
  const page = await context.newPage();
  await open(page, 320, 844, '&pt=48.3,-4.75,models');
  await expect(page.locator('.zoombar__step').first()).toBeAttached();
  await page.locator('.zoombar').first().scrollIntoViewIfNeeded();
  await shot(page, 'models-fr-320-mouse');
  expect(await outside(page, '.zoombar button')).toEqual([]);
  await context.close();
});

test('the days of the place are 44 px wide at 320 px', async ({ page }) => {
  await open(page, 320, 844, '&pt=48.3,-4.75,forecast');
  const days = page.locator('.point-panel .days-ahead__day');
  await expect(days).toHaveCount(7);
  // The block is drawn again when the sea arrives
  await expect.poll(() => days.evaluateAll((all) => { all[0]?.scrollIntoView({ block: 'center' }); return Math.min(...all.map((d) => d.getBoundingClientRect().width)); })).toBeGreaterThanOrEqual(44);
  await page.waitForTimeout(500);
  await shot(page, 'days-320');
  expect(await outside(page, '.point-panel .days-ahead__day')).toEqual([]);
});

for (const [width, height] of [[768, 1024], [820, 1180], [1024, 768], [1180, 820]] as const)
  test(`tablet ${width}x${height}: the ruler of the timeline is wide enough to slide on, nothing covers the legend nor the credits`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('./?pt=48.3,-4.75');
    await expect(page.locator('.timeline__ruler')).toBeVisible();
    await expect(page.locator('.point-panel')).toBeVisible();
    await expect.poll(async () => (await page.locator('.timeline__ruler').boundingBox())!.width).toBeGreaterThan(250);
    const box = async (s: string) => (await page.locator(s).first().boundingBox())!;
    const [bottom, panel, credits] = [await box('.bottom'), await box('.point-panel'), await box('.maplibregl-ctrl-attrib')];
    expect(panel.y + panel.height).toBeLessThanOrEqual(bottom.y);
    expect(credits.y + credits.height).toBeLessThanOrEqual(bottom.y);
    const cut = await page.locator('.timeline__time').evaluate((e) => e.scrollWidth > e.clientWidth + 1);
    expect(cut).toBe(false);
  });
