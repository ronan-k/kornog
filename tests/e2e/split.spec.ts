import { expect, test, type Page } from './fixtures';

const COMPARE = './?couche=wind&modele=ecmwf_ifs&c=46.5,-4.0,6&cmp=arome_hd';

/** Share of the pixels of a strip of the screen that differ clearly between two shots. */
async function changed(page: Page, a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(
    async ([x, y]) => {
      const read = async (data: string) => {
        const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const c = new OffscreenCanvas(img.width, img.height).getContext('2d')!;
        c.drawImage(img, 0, 0);
        return c.getImageData(0, 0, img.width, img.height).data;
      };
      const [p, q] = [await read(x), await read(y)];
      let n = 0;
      for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 45) n++;
      return n / (p.length / 4);
    },
    [a.toString('base64'), b.toString('base64')]
  );
}

test('split view: the model of each half is whole under the tools', async ({ page }) => {
  await page.goto(COMPARE);
  const chips = page.locator('.split__side .model-chip');
  await expect(chips).toHaveCount(2);
  // What is on top at the corners and the middle of each selector is the selector itself
  for (const chip of await chips.all()) {
    await expect.poll(() => chip.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return [[r.left + 6, r.top + 3], [r.right - 6, r.top + 3], [r.left + r.width / 2, r.top + r.height / 2], [r.right - 6, r.bottom - 3]].every(([x, y]) => e.contains(document.elementFromPoint(x, y)));
    })).toBe(true);
  }
});

// Seen from far, where a fine grid never looks like a coarse one, even on a day when both models agree
test('split view: the right half really shows the second model', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(COMPARE);
  const right = page.locator('.split__map');
  await expect(right.locator('canvas')).toBeVisible();
  const size = (await right.boundingBox())!;
  expect(size.height).toBeGreaterThan(800);
  await expect(page.locator('.split__status')).not.toHaveText(/chargement|^$/, { timeout: 60_000 });
  await page.waitForTimeout(3000);
  // Same strip of map, first covered by the right model, then uncovered by moving the divider over
  const clip = { x: 760, y: 250, width: 300, height: 380 };
  const second = await page.screenshot({ clip });
  const divider = page.locator('.split__divider');
  await divider.focus();
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(2500);
  const first = await page.screenshot({ clip });
  expect(await changed(page, first, second)).toBeGreaterThan(0.1);
});

test('split view: no retry button while nothing failed', async ({ page }) => {
  await page.goto(COMPARE);
  await expect(page.locator('.split__status')).not.toHaveText(/chargement|^$/, { timeout: 60_000 });
  await expect(page.locator('.split__bar').getByText('Réessayer')).toBeHidden();
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test('split view: both selectors and the close button are on screen and free', async ({ page }) => {
    await page.goto(COMPARE);
    for (const target of ['.split__side--a .model-chip', '.split__side--b .model-chip', '.split__bar .btn--icon']) {
      const el = page.locator(target);
      await expect(el).toBeVisible();
      // Polled: the first frames still move things into place
      const free = () => el.evaluate((e) => {
        const r = e.getBoundingClientRect();
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return r.left >= 0 && r.right <= innerWidth && r.width >= 44 && r.height >= 44 && e.contains(top);
      });
      await expect.poll(free, { message: target, timeout: 10_000 }).toBe(true);
    }
    await page.locator('.split__bar .btn--icon').click();
    await expect(page.locator('.split')).toBeHidden();
  });
});

for (const [width, height] of [[768, 1024], [820, 1180], [1024, 768], [1180, 820], [1280, 800]] as const)
  test(`split view ${width}x${height}: each model is chosen over its own map, and nothing covers it`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(COMPARE);
    const chips = page.locator('.split__side .model-chip');
    await expect(chips).toHaveCount(2);
    const half = width / 2;
    await expect.poll(async () => (await chips.first().boundingBox())!.x + (await chips.first().boundingBox())!.width).toBeLessThanOrEqual(half);
    expect((await chips.last().boundingBox())!.x).toBeGreaterThanOrEqual(half);
    for (const chip of await chips.all()) {
      await expect.poll(() => chip.evaluate((e) => {
        const r = e.getBoundingClientRect();
        return [[r.left + 6, r.top + 6], [r.right - 6, r.top + 6], [r.left + 6, r.bottom - 6], [r.right - 6, r.bottom - 6]].every(([x, y]) => e.contains(document.elementFromPoint(x, y)));
      })).toBe(true);
    }
  });

test.describe('first opening', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('a comparison opened from a link is not covered by the question about the port', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(COMPARE);
    await expect(page.locator('.split__side .model-chip')).toHaveCount(2);
    await page.waitForTimeout(500);
    await expect(page.locator('.home-question')).toBeHidden();
  });
});
