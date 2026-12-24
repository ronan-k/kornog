import { expect, test } from './fixtures';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const list = JSON.stringify([
  { id: 'a', name: '47°32,70′ N, 2°59,10′ O', lat: 47.545, lon: -2.985, addedAt: '2026-12-01T10:00:00.000Z' },
  { id: 'b', name: 'Brest', lat: 48.38, lon: -4.49, addedAt: '2026-12-01T10:00:00.000Z' }
]);

test('a favourite without a name tells its position once, and takes a name', async ({ page }) => {
  await page.addInitScript((v) => {
    if (!localStorage.getItem('kornog-e2e-seeded')) {
      localStorage.setItem('kornog-e2e-seeded', '1');
      localStorage.setItem('kornog.favourites.v1', v);
    }
  }, list);
  await page.goto('./');
  await page.getByRole('button', { name: /^Outils/ }).first().tap();
  await page.locator('button[aria-label="Favoris"]:visible').last().tap();
  const rows = page.locator('.favs__item:visible');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('47°32,70′ N');
  expect((await rows.first().innerText()).match(/47°32,70/g)).toHaveLength(1);
  // One that has a name asks for nothing
  await expect(rows.nth(1).getByRole('button', { name: /Nommer/ })).toHaveCount(0);
  await rows.first().getByRole('button', { name: /Nommer/ }).tap();
  const field = page.getByRole('textbox', { name: 'Nom du lieu' });
  await expect(field).toBeFocused();
  await field.fill('Mouillage de Méaban');
  await field.press('Enter');
  await expect(page.locator('.favs__item:visible').first()).toContainText('Mouillage de Méaban');
  // Taking one away leaves the others on screen
  await page.locator('.favs__item:visible').nth(1).getByRole('button', { name: 'Retirer Brest des favoris' }).tap();
  await expect(page.locator('.favs__item:visible')).toHaveCount(1);
  await page.reload();
  await page.getByRole('button', { name: /^Outils/ }).first().tap();
  await page.locator('button[aria-label="Favoris"]:visible').last().tap();
  await expect(page.locator('.favs__item:visible').first()).toContainText('Mouillage de Méaban');
});

test('sharing the view: a refusal is said, a share sheet closed is not', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { refusal: string }).refusal = 'AbortError';
    navigator.share = () => Promise.reject(new DOMException('no', (window as unknown as { refusal: string }).refusal));
  });
  await page.goto('./');
  const share = async () => {
    await page.getByRole('button', { name: /^Outils/ }).first().tap();
    await page.locator('button[aria-label="Partager cette vue"]:visible').last().tap();
  };
  await share();
  await page.waitForTimeout(400);
  await expect(page.locator('.notice').filter({ hasText: 'lien' })).toHaveCount(0);
  await page.evaluate(() => ((window as unknown as { refusal: string }).refusal = 'NotAllowedError'));
  await share().catch(() => page.locator('button[aria-label="Partager cette vue"]:visible').last().tap());
  await expect(page.locator('.notice').filter({ hasText: 'Le lien n’a pas pu être copié' })).toBeVisible();
});
