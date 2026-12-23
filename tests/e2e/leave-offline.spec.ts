import { expect, test, type Page } from '@playwright/test';
import { mockBasemap, mockForecast } from './mock-basemap';

// A route kept in one tap, then sailed with the network cut: chart, plan, figures and forecast are
// those kept, with their date.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, geolocation: { latitude: 48.3, longitude: -4.8, accuracy: 8 }, permissions: ['geolocation'] });
test.describe.configure({ timeout: 90_000 });

const TRIP = '48.3,-4.75;48.05,-4.95';
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

for (const { lang, width, dark } of [{ lang: 'fr', width: 390, dark: false }, { lang: 'en', width: 320, dark: true }]) {
  const say = (fr: string | RegExp, en: string | RegExp) => (lang === 'fr' ? fr : en);
  test.describe(lang, () => {
    test.use({ locale: lang === 'fr' ? 'fr-FR' : 'en-GB' });
    test(`${width} px: one tap keeps the route, then everything opens without network`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      if (dark) await page.emulateMedia({ colorScheme: 'dark' });
      await mockForecast(context);
      const basemap = await mockBasemap(context);
      const url = `./?c=48.2,-4.85,10&trajet=${TRIP}`;
      await page.goto(url);
      await page.evaluate(() => navigator.serviceWorker.ready);
      const line = page.getByTestId('route-ready');
      await expect(line).toContainText(say('Sans réseau, il manquera la carte autour de la route', 'Without network, you will miss the chart around the route'), { timeout: 20_000 });
      await line.scrollIntoViewIfNeeded();
      await shot(page, `leave-todo-${lang}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      const before = basemap.asked.tiles.length;
      await line.getByRole('button').click();
      await expect(line).toContainText(say('Prêt à partir sans réseau', 'Ready to leave without network'), { timeout: 40_000 });
      expect(basemap.asked.tiles.length - before).toBeLessThanOrEqual(1000);
      await line.scrollIntoViewIfNeeded();
      await shot(page, `leave-ready-${lang}`);

      // Warm, then the network goes and the page is opened again at sea
      await page.reload();
      await expect(line).toContainText(say('Prêt à partir', 'Ready to leave'), { timeout: 20_000 });
      await context.unrouteAll({ behavior: 'ignoreErrors' });
      await context.setOffline(true);
      // Only what was kept for the route is left: the last answers read are gone
      await page.evaluate(() => new Promise<void>((done) => {
        const open = indexedDB.open('kornog-cache');
        open.onsuccess = () => {
          const t = open.result.transaction('responses', 'readwrite');
          t.objectStore('responses').clear();
          t.oncomplete = () => (open.result.close(), done());
        };
      }));
      await page.reload();
      await expect(line).toContainText(say('Hors ligne', 'Offline'), { timeout: 30_000 });
      await expect(line).toContainText(say(/Prévision du \d/, /Forecast of /));
      await expect(line.getByRole('button')).toHaveCount(0);
      await expect(page.locator('.tab-stale').first()).toContainText(say('Prévision hors ligne du', 'Offline forecast of'));
      await line.scrollIntoViewIfNeeded();
      await shot(page, `leave-offline-${lang}`);

      // The coast was checked again on the tiles kept
      await expect(page.getByText(say(/trait de côte du fond de carte évité/, /coastline of the base map avoided/)).first()).toBeAttached();
      await page.getByTestId('route-navigate').click();
      await expect(page.getByTestId('nav-hud')).toBeVisible();
      await expect(page.getByTestId('nav-bearing')).toHaveText(/^\d{3}°$/);
      // Past the delay after which a coast that has not come is said to be missing
      await page.waitForTimeout(4000);
      await expect(page.locator('.chart-key__coast')).toBeHidden();
      await shot(page, `leave-under-way-${lang}`);
    });
  });
}
