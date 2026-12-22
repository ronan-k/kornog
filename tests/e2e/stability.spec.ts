import { expect, test, type Page } from '@playwright/test';

// The one-off isolation reload of a first visit would land in the middle of these checks
test.use({ serviceWorkers: 'block' });

/** Share of clearly coloured pixels on the map: the weather field is vivid, the bare basemap is pale. */
async function vividShare(page: Page): Promise<number> {
  const shot = await page.locator('#map').screenshot();
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = 100;
    c.height = 100;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0, 100, 100);
    const d = g.getImageData(0, 0, 100, 100).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 90) n++;
    return n / 10_000;
  }, shot.toString('base64'));
}

test('the weather comes back after the phone took the graphics context away', async ({ page }) => {
  await page.goto('/');
  await expect.poll(() => vividShare(page), { timeout: 30_000 }).toBeGreaterThan(0.3);
  await page.evaluate(async () => {
    const ext = (document.querySelector('.maplibregl-canvas') as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    ext.loseContext();
    await new Promise((r) => setTimeout(r, 800));
    ext.restoreContext();
  });
  await page.waitForTimeout(1000);
  await expect.poll(() => vividShare(page), { timeout: 20_000 }).toBeGreaterThan(0.3);
});

test('after the page was killed on screen, Kornog starts light, says why, and can go back', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('armed')) return;
    sessionStorage.setItem('armed', '1');
    localStorage.setItem('kornog.running.v1', String(Date.now() - 2000));
  });
  await page.goto('/');
  const notice = page.locator('.notice[data-id="light-mode"]');
  await expect(notice).toContainText('mode allégé', { timeout: 20_000 });
  await notice.getByRole('button', { name: 'Mode complet' }).click();
  await page.waitForLoadState('load');
  await expect(page.locator('.timeline')).toBeVisible({ timeout: 20_000 });
  await expect(notice).toHaveCount(0);
});

test('« Ma position » finds the boat, and asks again after a failure', async ({ page, context }) => {
  await page.addInitScript(() => {
    let calls = 0;
    const g = navigator.geolocation;
    g.watchPosition = ((ok: PositionCallback, ko: PositionErrorCallback) => {
      calls++;
      if (calls <= 2) setTimeout(() => ko({ code: 2, message: '' } as GeolocationPositionError), 50);
      else setTimeout(() => ok({ timestamp: Date.now(), coords: { latitude: 48.3, longitude: -4.6, accuracy: 12, speed: 3, heading: 90 } } as GeolocationPosition), 50);
      return calls;
    }) as typeof g.watchPosition;
  });
  await context.grantPermissions(['geolocation']);
  await page.goto('/');
  const button = page.getByTestId('live-position');
  await button.click();
  await expect(page.locator('.live__error')).toBeVisible();
  await button.click();
  await expect(page.locator('.live__status')).toHaveText('Position active');
  await expect(page.locator('.boat')).toBeVisible();
});
