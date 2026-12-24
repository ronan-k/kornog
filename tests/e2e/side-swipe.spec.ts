import { expect, test } from './fixtures';

/**
 * A box that scrolls sideways keeps what is inside it, the words for screen readers included. Safari
 * lets them widen the sheet around the box: a finger that slid sideways took the whole place away.
 */
for (const [width, height] of [[390, 844], [1400, 900]] as const)
  test(`an open place does not slide sideways, ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('./?pt=48.38,-4.49');
    await expect(page.locator('.day-strip li').first()).toBeAttached();
    for (const tab of await page.locator('.point-panel [role="tab"]').all()) {
      await tab.click();
      await page.waitForTimeout(700);
      const name = await tab.textContent();
      const { extra, leaks } = await page.evaluate(() => {
        const body = document.querySelector<HTMLElement>('.point-panel__body')!;
        const leaks = new Set<string>();
        for (const el of body.querySelectorAll<HTMLElement>('*')) {
          // Not drawn, as in a tab that is not open: no offset parent
          if (!el.offsetParent || getComputedStyle(el).position !== 'absolute') continue;
          for (let up = el.parentElement; up && up !== body && up !== el.offsetParent; up = up.parentElement)
            if (/auto|scroll/.test(getComputedStyle(up).overflowX)) leaks.add(`${up.className} > ${el.className}`);
        }
        return { extra: body.scrollWidth - body.clientWidth, leaks: [...leaks] };
      });
      expect.soft({ name, leaks }, 'what leaves a box that scrolls').toEqual({ name, leaks: [] });
      expect.soft(extra, `${name}: wider than its sheet`).toBeLessThanOrEqual(0);
    }
  });
