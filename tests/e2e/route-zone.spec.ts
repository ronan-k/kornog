import type { Browser } from '@playwright/test';
import { expect, test, type Page } from './fixtures';

// The same French route on a device set to Paris and on one set to Martinique, five hours behind: the
// planner, the sheet and the text for someone ashore must read the same, word for word. Clock set, the
// weather comes from open-meteo.ts, which names the zone of each place as the real service does.
const NOW = Date.UTC(2026, 11, 23, 14, 10);
const RAZ = '48.29,-4.6,Camaret;48.13,-4.75;48.05,-4.785;47.9,-4.8;47.87,-3.92,Concarneau@2026-12-24T07:00Z';
const RE = '46.1591,-1.1517,La Rochelle;46.2033,-1.3672,Saint-Martin@2026-12-26T09:00Z';
const CHANNEL = '48.73,-3.96,Roscoff;50.33,-4.14,Plymouth@2026-12-24T07:00Z';

test.use({ serviceWorkers: 'block' });

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
async function open(browser: Browser, timezoneId: string, route: string, size = { width: 1400, height: 900 }, more: object = {}): Promise<Page> {
  const context = await browser.newContext({ timezoneId, viewport: size, serviceWorkers: 'block', ...more });
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  await page.goto(`./?c=48.1,-4.4,8&trajet=${encodeURIComponent(route)}`);
  await expect(page.locator('.route__shown .plan:not(.departures)')).toBeVisible();
  return page;
}

/** Everything written with an hour in it, the note about the clock aside. */
async function read(page: Page) {
  const zone = page.getByTestId('route-zone');
  const note = (await zone.isVisible()) ? await zone.innerText() : null;
  await page.getByTestId('route-departures').click();
  await expect(page.locator('.plan.departures')).toBeVisible();
  await expect(page.getByTestId('route-gates-hours')).toBeVisible();
  await expect(page.locator('[data-key="wind"] dd').first()).toContainText('run');
  const panel = page.locator('.tool', { has: page.locator('.route__shown') }).first();
  const words = await panel.evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelector('[data-testid="route-zone"]')?.remove();
    return [...copy.querySelectorAll('*')].flatMap((x) => [...x.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent!.trim())).filter(Boolean);
  });
  const field = await page.locator('.route__setup input[type="datetime-local"]').first().inputValue();
  const share = page.locator('.route-actions > .btn', { hasText: 'Partager' });
  await share.click();
  await page.locator('.route-share .btn', { hasText: 'Fiche de bord' }).click();
  const sheet = page.getByRole('dialog').locator('.board');
  await expect(sheet.locator('.board__model').last()).toContainText('run');
  const board = await sheet.innerText();
  await shot(page, `zone-board-${note ? 'away' : 'home'}`);
  await page.keyboard.press('Escape');
  return { note, words, field, board };
}

test('a French route reads the same from Martinique as from Paris', async ({ browser }) => {
  const home = await read(await open(browser, 'Europe/Paris', RAZ));
  const away = await read(await open(browser, 'America/Martinique', RAZ));
  expect(home.note).toBeNull();
  expect(away.note).toMatch(/^Heures de la route : heure d’Europe centrale, 5.h de plus que sur cet appareil/);
  expect(home.field).toBe('2026-12-24T08:00');
  expect(home.words.filter((w) => /\d\d:\d\d/.test(w)).length).toBeGreaterThan(20);
  expect(away.words).toEqual(home.words);
  expect(away.field).toBe(home.field);
  // The sheet adds the zone, and nothing else changes
  expect(away.board.split('\n').filter((l) => !home.board.includes(l))).toEqual([expect.stringMatching(/^Heures données en heure d’Europe centrale \(UTC\+1\)$/)]);
});

test('the text for someone ashore gives the hours of the route, and its zone when the sailor lives by another', async ({ browser }) => {
  const told = [];
  for (const zone of ['Europe/Paris', 'America/Martinique']) {
    const page = await open(browser, zone, RE);
    // The second route, once found, closes the menu again: opened after it
    await expect(page.locator('.route__setup ~ * button', { hasText: 'Au plus rapide' })).toContainText(/arr\./);
    await page.locator('.route-actions > .btn', { hasText: 'Partager' }).click();
    await page.locator('.route-share .btn', { hasText: 'Prévenir' }).click();
    const alarm = await page.getByRole('dialog').locator('input[type="datetime-local"]').inputValue();
    told.push({ alarm, lines: (await page.getByTestId('shore-text').innerText()).split('\n') });
    await shot(page, `zone-shore-${zone.split('/')[1]}`);
  }
  const [home, away] = told;
  expect(home.lines).toContain('Départ : samedi 26 décembre à 10:00');
  expect(away.alarm).toBe(home.alarm);
  expect(away.lines.filter((l) => l !== 'Heures données en UTC+1')).toEqual(home.lines);
  expect(away.lines).toContain('Heures données en UTC+1');
  expect(home.lines).not.toContain('Heures données en UTC+1');
});

test('across the Channel: the hours of Roscoff, with the local hour in Plymouth', async ({ browser }) => {
  const page = await open(browser, 'Europe/Paris', CHANNEL);
  await expect(page.locator('.route__shown .plan__stats').first()).toContainText(/\d\d:\d\d heure locale/);
  await expect(page.getByTestId('route-zone')).toBeHidden();
  await shot(page, 'zone-channel');
});

test('an hour chosen on the field is the one of the place, and the link keeps the instant', async ({ browser }) => {
  const page = await open(browser, 'America/Martinique', RAZ);
  const field = page.locator('.route__setup input[type="datetime-local"]').first();
  await field.fill('2026-12-25T09:30');
  await field.blur();
  await expect(page.locator('.route__shown .plan__stats').first()).toContainText('ven. 25 09:30');
  await expect(field).toHaveValue('2026-12-25T09:30');
  await expect.poll(() => decodeURIComponent(page.url())).toContain('@2026-12-25T08:30Z');
});

for (const [name, size, more] of [['390-dark', { width: 390, height: 844 }, { colorScheme: 'dark', hasTouch: true }], ['320-en', { width: 320, height: 700 }, { locale: 'en-GB', hasTouch: true }]] as const) {
  test(`the clock of the route is said on a phone: ${name}`, async ({ browser }) => {
    const page = await open(browser, 'America/Martinique', RAZ, size, more);
    const note = page.getByTestId('route-zone');
    await expect(note).toBeVisible();
    await expect(note).toContainText(name === '320-en' ? /Central European Time, 5.h ahead of this device/ : /5.h de plus que sur cet appareil/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    await shot(page, `zone-${name}`);
  });
}
