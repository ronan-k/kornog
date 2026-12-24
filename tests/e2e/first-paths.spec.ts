import { expect, test, type Page } from './fixtures';

// The main paths of a first visit on a phone: what decides is in sight, and nothing covers the way out.
// The night of 24 December 2026 at 1 a.m.: the ebb of the Goulet de Brest is against a boat going out.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', geolocation: { latitude: 48.36, longitude: -4.52, accuracy: 8 }, permissions: ['geolocation'] });

const onTop = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => {
  const b = el.getBoundingClientRect();
  return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
});

test('a place: the wind, whether one can go out, the days and « Y aller », without a scroll', async ({ page }) => {
  await page.clock.setFixedTime(Date.UTC(2026, 11, 24, 0, 30));
  await page.goto('./?pt=48.27,-4.6');
  const panel = page.locator('.point-panel');
  await expect(panel.locator('.days-ahead__day').first()).toBeVisible();
  for (const part of ['.today__tile', '.today__outing', '.days-ahead__wind']) await expect.poll(() => onTop(page, `.point-panel ${part}`)).toBe(true);
  await expect(panel.getByRole('button', { name: 'Itinéraire vers ce lieu' })).toHaveText('Y aller');
});

test('a contrary stream is told once in the plan, and never over « Arrêter »', async ({ page }) => {
  await page.clock.setFixedTime(Date.UTC(2026, 11, 24, 0, 30));
  await page.goto(`./?c=48.22,-4.5,10&trajet=${encodeURIComponent('48.33,-4.45,Rade;48.13,-4.4,Douarnenez@2026-12-24T00:30Z')}`);
  const plan = page.locator('.route__shown .plan:not(.departures)');
  await expect(plan).toBeVisible();
  await expect(plan.locator('.plan__warning--danger', { hasText: 'Goulet de Brest de' })).toHaveCount(1);
  await expect(plan.locator('.arrival-doubt')).toHaveCount(0);
  await page.getByTestId('route-navigate').click();
  const stop = page.locator('.nav-hud').getByRole('button', { name: /Arrêter/ }).first();
  await expect(stop).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await stop.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
  })).toBe(true);
});
