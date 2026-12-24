import { expect, test } from './fixtures';

/** Safari on iPhone enlarges the whole page when a field under 16 px is touched, and its edges leave the screen. */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const TOOLS = ['Itinéraire', 'Mouillage', 'Régate', 'Zones hors ligne', 'Favoris', 'Réglages'];

const small = () =>
  [...document.querySelectorAll<HTMLElement>('input, select, textarea')]
    .filter((e) => !['checkbox', 'radio', 'range', 'file', 'button', 'submit'].includes((e as HTMLInputElement).type) && parseFloat(getComputedStyle(e).fontSize) < 16)
    .map((e) => `${e.tagName.toLowerCase()}.${e.className} ${getComputedStyle(e).fontSize}`);

for (const tool of TOOLS)
  test(`no field of « ${tool} » makes the iPhone enlarge the page`, async ({ page }) => {
    await page.goto('./?c=47.55,-3.05,10');
    await page.getByRole('button', { name: 'Outils', exact: true }).tap();
    await page.locator('.toolbar').getByRole('button', { name: new RegExp(`^${tool}`) }).first().tap();
    await page.waitForTimeout(600);
    expect(await page.locator('input, select, textarea').count()).toBeGreaterThan(0);
    expect(await page.evaluate(small)).toEqual([]);
  });

test('no field of an open place makes the iPhone enlarge the page', async ({ page }) => {
  await page.goto('./?pt=47.34,-2.87');
  await expect(page.locator('.point-panel')).toBeVisible();
  for (const tab of await page.locator('.point-panel [role="tab"]').all()) {
    await tab.click();
    await page.waitForTimeout(400);
    expect(await page.evaluate(small)).toEqual([]);
  }
});
