import { expect, test, type Page } from '@playwright/test';

// The route is framed in what is left of the map once the panel, the tools and the timeline are drawn over it.

test.use({ serviceWorkers: 'block' });

const ENDS = [[47.2, -3.0], [48.6, -6.0]];

async function lay(page: Page) {
  await page.route(/open-meteo\.com/, (route) => route.abort());
  await page.goto('./?c=48.22,-4.5,8');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Météo sur un itinéraire' }).click();
  await page.locator('.route__file[accept*=".gpx"]').setInputFiles({
    name: 'r.gpx',
    mimeType: 'application/gpx+xml',
    buffer: Buffer.from(`<gpx xmlns="http://www.topografix.com/GPX/1/1"><rte>${ENDS.map(([la, lo]) => `<rtept lat="${la}" lon="${lo}"/>`).join('')}</rte></gpx>`)
  });
  await expect(page.locator('.tool__point')).toHaveCount(2);
}

/** The ends of the route that something covers, from the view written in the address. */
const hidden = (page: Page) => page.evaluate((ends) => {
  const [lat, lon, zoom] = new URLSearchParams(location.search).get('c')!.split(',').map(Number);
  const map = document.querySelector('#app > .map')!.getBoundingClientRect();
  const world = 512 * 2 ** zoom;
  const y = (la: number) => (0.5 - Math.asinh(Math.tan((la * Math.PI) / 180)) / (2 * Math.PI)) * world;
  const covers = ['.tool', '.toolbar', '.bottom', '.top-left', '.point-panel'].flatMap((s) => [...document.querySelectorAll(s)].map((e) => [s, e.getBoundingClientRect()] as const));
  return ends.flatMap(([la, lo]) => {
    const px = map.left + map.width / 2 + ((lo - lon) / 360) * world;
    const py = map.top + map.height / 2 + y(la) - y(lat);
    if (px < 0 || py < 0 || px > innerWidth || py > innerHeight) return [`off the screen ${Math.round(px)},${Math.round(py)}`];
    return covers.filter(([, b]) => b.width && px > b.left - 8 && px < b.right + 8 && py > b.top - 8 && py < b.bottom + 8).map(([s]) => `${s} at ${Math.round(px)},${Math.round(py)}`);
  });
}, ENDS);

for (const [width, height] of [[1400, 900], [800, 800]] as const) {
  test(`the whole route is in sight at ${width} by ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await lay(page);
    await expect.poll(() => hidden(page), { timeout: 6000 }).toEqual([]);
  });
}

test('it stays in sight when the tools move over the map afterwards', async ({ page }) => {
  await lay(page);
  await page.waitForTimeout(1200);
  await page.setViewportSize({ width: 900, height: 800 });
  await expect.poll(() => hidden(page), { timeout: 6000 }).toEqual([]);
});

test('a reload with a place open on the right keeps the route between the two panels', async ({ page }) => {
  await lay(page);
  await expect.poll(() => new URL(page.url()).search).toContain('trajet=');
  const url = new URL(page.url());
  url.searchParams.set('pt', '47.9,-4.6,forecast');
  await page.goto(url.href);
  await expect(page.locator('.point-panel')).toBeVisible();
  await expect.poll(() => hidden(page), { timeout: 6000 }).toEqual([]);
});

test('a map the sailor has moved is left where he put it', async ({ page }) => {
  await lay(page);
  await page.waitForTimeout(1200);
  const framed = new URL(page.url()).searchParams.get('c');
  await page.mouse.move(900, 400);
  await page.mouse.down();
  await page.mouse.move(600, 400, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => new URL(page.url()).searchParams.get('c')).not.toBe(framed);
  await page.waitForTimeout(800);
  const before = new URL(page.url()).searchParams.get('c');
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.waitForTimeout(1200);
  expect(new URL(page.url()).searchParams.get('c')).toBe(before);
});
