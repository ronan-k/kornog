import { expect, test } from './fixtures';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test('a window opened with the finger shows no focus ring; the keyboard brings it back', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Outils', exact: true }).tap();
  await page.getByRole('button', { name: 'Mouillage : chaîne et alarme' }).tap();
  const close = page.locator('dialog[open]').getByRole('button', { name: 'Fermer' });
  await expect(close).toBeVisible();
  // Safari on iPhone shows the ring here; Chromium has to be asked for it
  await close.evaluate((b) => {
    (b as HTMLElement).blur();
    (b as HTMLElement).focus({ focusVisible: true } as FocusOptions);
  });
  expect(await close.evaluate((b) => b.matches(':focus-visible'))).toBe(true);
  const ring = () => close.evaluate((b) => getComputedStyle(b).outlineStyle + ' ' + getComputedStyle(b).boxShadow);
  expect(await ring()).toBe('none none');
  await page.keyboard.press('Shift');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(close).toBeFocused();
  expect(await ring()).not.toBe('none none');
});
