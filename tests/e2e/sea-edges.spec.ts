import type { Locator } from '@playwright/test';
import { expect, test, type Page } from './fixtures';

// The edges of the screens used at sea: rows of buttons, the key of the chart, the credits of the map,
// the anchor alarm over another screen. Boxes measured on screen, by day and by night, text at 100 and 200 %.

const START = { latitude: 47.6, longitude: -4.3, accuracy: 8 };
const ROUTE = '47.6,-4.3,Penmarch;47.4,-4.3,Large';
const CHART = './?couche=chart&c=47.565,-3.01,13';

test.use({ serviceWorkers: 'block', geolocation: START, permissions: ['geolocation'] });

type Size = readonly [width: number, height: number, large?: boolean];
const named = ([w, h, large]: Size) => `${w}x${h}${large ? ', text 200 %' : ''}`;
const largeText = (page: Page) => page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const box = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height, width: b.width, height: b.height };
};
type Box = Awaited<ReturnType<typeof box>>;
/** Space between two boxes, px; negative when they overlap. */
const gap = (a: Box, b: Box) => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
/** The middle of a control is its own: nothing lies over it, and it is on the screen. */
const free = (l: Locator) => l.evaluate((e) => {
  const r = e.getBoundingClientRect();
  return r.left >= -0.5 && r.right <= innerWidth + 0.5 && r.top >= -0.5 && r.bottom <= innerHeight + 0.5 && e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
});

async function map(page: Page, size: Size, url = './?c=47.6,-4.3,11') {
  await page.setViewportSize({ width: size[0], height: size[1] });
  await page.goto(url);
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  if (size[2]) await largeText(page);
}
async function sail(page: Page, size: Size) {
  await map(page, size, `./?c=47.5,-4.3,10&trajet=${encodeURIComponent(ROUTE)}`);
  await expect(page.locator('.plan:not(.departures)')).toBeVisible();
  await page.getByTestId('route-navigate').evaluate((e: HTMLElement) => e.click());
  await expect(page.getByTestId('nav-dist')).toContainText('NM');
  await page.waitForTimeout(400);
}

/* ---------------------------------------------------------------- the buttons of the navigation */

for (const size of [[320, 568, true], [390, 844, true], [390, 844], [844, 390], [1400, 900], [1400, 900, true]] as Size[])
  test(`navigation, ${named(size)}: every line of buttons is full, none is left alone at its start`, async ({ page }) => {
    await sail(page, size);
    await shot(page, `nav-${named(size)}`);
    const lines = await page.locator('.nav-hud__head .nav-hud__row').evaluate((row) => {
      const byTop = new Map<number, number>();
      for (const b of row.children) {
        const r = b.getBoundingClientRect();
        byTop.set(Math.round(r.top), Math.max(byTop.get(Math.round(r.top)) ?? 0, r.right));
      }
      const r = row.getBoundingClientRect();
      return [...byTop.values()].map((right) => (right - r.left) / r.width);
    });
    expect(lines.length).toBeLessThanOrEqual(size[2] ? 2 : 1);
    for (const l of lines) expect(l).toBeGreaterThan(0.97);
  });
