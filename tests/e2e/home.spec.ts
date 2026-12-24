import { expect, test, type Page } from './fixtures';

// First opening, home port, favourites compared, last view and the tools with words. Open-Meteo is mocked.

const HOURS = 16 * 24;

/** One forecast per place asked for; the wind grows with the latitude. */
async function mock(page: Page): Promise<URL[]> {
  const calls: URL[] = [];
  const answer = (url: URL, value: (name: string, i: number, lat: number) => number) => {
    const t0 = Math.floor(Date.now() / 86_400_000) * 86400;
    const names = (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean);
    const all = (url.searchParams.get('latitude') ?? '').split(',').map(Number).map((lat) => ({
      latitude: lat,
      utc_offset_seconds: 3600,
      timezone: 'Europe/Paris',
      hourly: Object.fromEntries([['time', Array.from({ length: HOURS }, (_, i) => t0 + i * 3600)], ...names.map((n) => [n, Array.from({ length: HOURS }, (_, i) => value(n, i, lat))])])
    }));
    return JSON.stringify(all.length > 1 ? all : all[0]);
  };
  await page.route(/api\.open-meteo\.com\/v1\/forecast/, (route) => {
    const url = new URL(route.request().url());
    calls.push(url);
    return route.fulfill({ contentType: 'application/json', body: answer(url, (n, i, lat) => {
      const wind = lat > 48.35 ? 6 + (i % 3) : lat > 48.2 ? 5 : 13;
      return /direction/.test(n) ? 240 : /gust/.test(n) ? wind * 1.4 : /wind/.test(n) ? wind : /pressure/.test(n) ? 1015 : /cloud|humidity/.test(n) ? 60 : /is_day/.test(n) ? Number(i % 24 > 6 && i % 24 < 20) : /temperature/.test(n) ? 14 : 0;
    }) });
  });
  await page.route(/marine-api\.open-meteo\.com\/v1\/marine/, (route) => {
    const url = new URL(route.request().url());
    calls.push(url);
    return route.fulfill({ contentType: 'application/json', body: answer(url, (n, i) => (/direction/.test(n) ? 270 : /period/.test(n) ? 9 : /sea_level/.test(n) ? Math.sin(i / 2) : 1.2)) });
  });
  await page.route(/geocoding-api\.open-meteo\.com/, (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ results: [{ id: 1, name: 'Brest', latitude: 48.39, longitude: -4.49, country: 'France', admin1: 'Bretagne', population: 140000 }] }) }));
  return calls;
}
const HOME = { name: 'Brest', lat: 48.39, lon: -4.49, region: 'Bretagne, France' };
const FAVS = [{ id: 'a', name: 'Camaret', lat: 48.28, lon: -4.6 }, { id: 'b', name: 'Audierne', lat: 48.01, lon: -4.54 }].map((f) => ({ ...f, addedAt: '2026-01-01T00:00:00.000Z' }));
/** Only where nothing is stored yet, so a reload keeps what the app wrote. */
const seed = (page: Page, values: Record<string, unknown>) => page.addInitScript((v) => {
  for (const [k, x] of Object.entries(v)) if (localStorage.getItem(k) === null) localStorage.setItem(k, JSON.stringify(x));
}, values);
const known = (page: Page) => seed(page, { 'kornog.home.v1': HOME, 'kornog.favourites.v1': FAVS });
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } as const;
/** The element itself is what a finger would meet at its centre. */
const onTop = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => {
  const b = el.getBoundingClientRect();
  return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
});

test.describe('first opening', () => {
  test.use({ ...PHONE, storageState: { cookies: [], origins: [] } });

  test('asks where you sail from, then opens on that port', async ({ page }) => {
    await mock(page);
    await page.goto('./');
    const q = page.getByRole('region', { name: 'D’où naviguez-vous ?' });
    await expect(q).toBeVisible();
    await q.getByRole('combobox').fill('Brest');
    await q.getByRole('option', { name: /Bretagne/ }).tap();
    await expect(q).toBeHidden();
    const card = page.locator('.home');
    await expect(card.locator('h2')).toHaveText('Brest');
    await expect(card.locator('.today__speed')).toContainText('nd');
    await page.goto('./');
    await expect(card.locator('.today__speed')).toContainText('nd');
    await expect(q).toBeHidden();
  });

  test('the question goes for good when something else is done', async ({ page }) => {
    await mock(page);
    await page.goto('./?c=47.5,-3,8');
    const q = page.locator('.home-question');
    await expect(q).toBeVisible();
    await page.getByRole('button', { name: 'Outils', exact: true }).tap();
    await expect(q).toBeHidden();
    await page.goto('./');
    await expect(page.locator('.search input').first()).toBeVisible();
    await expect(q).toBeHidden();
  });
});

test.describe('a friend who came by the link of a route', () => {
  test.use({ ...PHONE, storageState: { cookies: [], origins: [] } });

  test('is not asked over the route, but at the next visit without one, and once', async ({ page }) => {
    await page.goto('./?couche=wind&c=48.15,-4.57,9&trajet=48.275,-4.5961,Camaret-sur-Mer;48.0166,-4.5397,Audierne');
    const q = page.locator('.home-question');
    const close = page.getByRole('button', { name: 'Fermer l’outil' });
    await expect(close).toBeVisible();
    await expect(q).toBeHidden();
    await close.tap();
    await expect.poll(() => page.url()).not.toContain('trajet');
    await expect(q).toBeHidden();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('kornog.view.v1') ?? '')).not.toContain('trajet');
    await page.goto('./');
    await expect(q).toBeVisible();
    await q.getByRole('button', { name: 'Plus tard' }).tap();
    await page.goto('./');
    await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
    await expect(q).toBeHidden();
  });
});

for (const [name, use] of [['phone', PHONE], ['desktop', { viewport: { width: 1400, height: 900 } }]] as const)
  test.describe(name, () => {
    test.use(use);

    test('opens on the home port: the answer, the tools and the timeline all in reach', async ({ page }) => {
      const calls = await mock(page);
      await known(page);
      await page.goto('./');
      const card = page.locator('.home');
      await expect(card.locator('.today__facts')).toContainText('1,2 m');
      await expect(card.locator('.today__outing')).toBeVisible();
      await expect(card.locator('.today__events')).toContainText('Pleine mer');
      // Two requests for the three places
      expect(calls.filter((u) => u.searchParams.get('latitude')!.includes(',')).length).toBe(2);
      await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
      await expect(page.locator('.timeline__ruler')).toBeVisible();
      await expect.poll(() => onTop(page, '.timeline__ruler')).toBe(true);
      await expect.poll(() => onTop(page, '.search input')).toBe(true);
      await expect.poll(() => onTop(page, name === 'phone' ? '.tools-btn' : '.toolbar [data-tool="route"]')).toBe(true);
      await expect.poll(() => onTop(page, '.home__open')).toBe(true);
      await expect(page.locator('.spot .spot__name')).toHaveText([/Brest|Camaret/, /Brest|Camaret/, 'Audierne']);
      await card.getByRole('button', { name: 'Tout voir' }).click();
      await expect(page.locator('.point-panel__title')).toHaveText('Brest');
      await expect(card).toBeHidden();
      await page.getByRole('button', { name: 'Fermer la prévision' }).click();
      await expect(card).toBeVisible();
    });
  });

test('now and in three hours: wind, gusts and direction without a tap or a scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await known(page);
  await page.goto('./');
  const later = page.locator('.home .today__later');
  await expect(later).toHaveText(/^À \d+\sh\s: \d+\snd, rafales \d+, d’OSO$/);
  const [card, line] = [await page.locator('.home').boundingBox(), await later.boundingBox()];
  expect(line!.y + line!.height).toBeLessThan(card!.y + card!.height);
  // One line, not two
  expect(line!.height).toBeLessThan(24);
});

test('the next days stand on the card, and a tap shows the day', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await known(page);
  await page.goto('./');
  const days = page.locator('.home .days-ahead__day');
  await expect(days).toHaveCount(6);
  // Seen without a scroll: the last row of the days ends above the edge of the card
  const [card, last] = [await page.locator('.home').boundingBox(), await days.last().boundingBox()];
  expect(last!.y + last!.height).toBeLessThan(card!.y + card!.height);
  expect(last!.height).toBeGreaterThanOrEqual(44);
  const name = (await days.nth(2).locator('.days-ahead__name').textContent())!;
  await days.nth(2).click();
  await expect(page.locator('.point-panel__title')).toHaveText('Brest');
  await expect(page.locator('.point-panel .today__when')).toContainText(name, { ignoreCase: true });
  await expect(page.locator('.point-panel .days-ahead__day[aria-pressed="true"] .days-ahead__name')).toHaveText(name);
});

test('a chosen half-day opens the spot at that time', async ({ page }) => {
  await mock(page);
  await known(page);
  await page.goto('./');
  const card = page.locator('.home');
  await card.locator('.segmented__opt', { hasText: 'Demain' }).click();
  await card.locator('.segmented__opt', { hasText: 'Après-midi' }).click();
  await card.getByRole('button', { name: /^Audierne\./ }).click();
  await expect(page.locator('.point-panel__title')).toHaveText('Audierne');
  await expect(page.locator('.point-panel .today__when')).toHaveText('Demain, 13 h');
});

test('the last view comes back, and a link always wins', async ({ page }) => {
  await mock(page);
  await page.goto('./?couche=waves&c=47.2,-3.4,8');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.mouse.move(700, 450);
  await page.mouse.wheel(0, -200);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('kornog.view.v1'))).toContain('waves');
  await page.goto('./');
  await expect.poll(() => page.url()).toContain('couche=waves');
  await page.goto('./?c=43.3,5.3,8');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  expect(page.url()).not.toContain('waves');
});

test('a shared link never opens under the home card, the logo brings it back', async ({ page }) => {
  await mock(page);
  await known(page);
  await page.goto('./?c=43.3,5.3,8');
  await expect(page.locator('.toolbar')).toBeVisible();
  await expect(page.locator('.home')).toBeHidden();
  await page.locator('a.brand').click();
  await expect(page.locator('.home h2')).toHaveText('Brest');
});

test('a tool takes the place of the card', async ({ page }) => {
  await mock(page);
  await known(page);
  await page.goto('./');
  await expect(page.locator('.home')).toBeVisible();
  await page.locator('.toolbar [data-tool="route"]').click();
  await expect(page.locator('.tool__title')).toBeVisible();
  await expect(page.locator('.home')).toBeHidden();
});

test('« Mon port » in a place panel moves the home', async ({ page }) => {
  await mock(page);
  await page.goto('./?pt=48.3831,-4.4951');
  await expect(page.locator('.point-panel__title')).toHaveText('Près de Brest');
  await page.getByRole('button', { name: 'Mon port', exact: true }).click();
  await expect(page.locator('.notice')).toContainText('Près de Brest est votre port');
  await page.goto('./');
  await expect(page.locator('.home h2')).toHaveText('Près de Brest');
});

test('the tools say what they are; the others are under « Plus », keyboard included', async ({ page }) => {
  await mock(page);
  await page.goto('./?c=47.5,-3,8');
  const tools = page.locator('.toolbar');
  await expect(tools).toBeVisible();
  const words = await tools.locator(':scope > button:visible').evaluateAll((bs) => bs.map((b) => [b.dataset.label, b.getAttribute('aria-label')]));
  expect(words.map((w) => w[0])).toEqual(['Favoris', 'Ma position', 'Itinéraire', 'Mouillage', 'Régate', 'Plus']);
  // The word seen is the word a voice command says
  for (const [word, name] of words) expect(name!.toLowerCase()).toContain(word!.toLowerCase());
  const more = page.getByRole('button', { name: 'Plus d’outils' });
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(tools.locator('.toolbar__more button:visible')).toHaveCount(6);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Zones hors ligne' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await expect(page.locator('.toolbar__more')).toBeHidden();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Réglages', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Réglages' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
});

test.describe('place sheet on a phone', () => {
  test.use(PHONE);
  for (const snap of ['half', 'full'])
    test(`bringing its last link into view never pushes the header off (${snap})`, async ({ page }) => {
      await mock(page);
      await page.goto('./?pt=48.3831,-4.4951');
      const sheet = page.locator('.point-panel');
      await expect(sheet.locator('.today__speed')).toBeVisible();
      await expect(sheet.locator('.day-strip-host')).not.toBeEmpty();
      if (snap === 'full') await sheet.locator('.sheet__handle').click();
      await expect(sheet).toHaveAttribute('data-snap', snap);
      await page.waitForTimeout(600);
      for (const how of ['focus', 'end', 'start'])
        expect(await sheet.evaluate((el, h) => {
          const last = [...el.querySelectorAll<HTMLElement>('.point-panel__body a, .point-panel__body button')].filter((x) => x.offsetParent).at(-1)!;
          if (h === 'focus') last.focus();
          else last.scrollIntoView({ block: h as ScrollLogicalPosition });
          return el.scrollTop;
        }, how), how).toBe(0);
      expect(await onTop(page, '.point-panel__title')).toBe(true);
      expect(await onTop(page, '.point-panel__close')).toBe(true);
    });
});

test.describe('text at 200 %', () => {
  test.use(PHONE);
  test('the card keeps the name on its line and everything inside', async ({ page }) => {
    await mock(page);
    await known(page);
    await page.goto('./');
    await expect(page.locator('.home .today__speed')).toBeVisible();
    await page.addStyleTag({ content: 'html{font-size:200%}' });
    const title = page.locator('.home__title span');
    await expect.poll(() => title.evaluate((e) => e.getBoundingClientRect().height)).toBeLessThan(60);
    const { body, card } = await page.locator('.home').evaluate((el) => ({ card: el.getBoundingClientRect().bottom, body: el.querySelector('.home__body')!.getBoundingClientRect() }));
    expect(await page.locator('.home__body').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
    expect(body.height).toBeGreaterThan(80);
    expect(body.bottom).toBeLessThanOrEqual(card + 1);
    await expect(page.getByRole('button', { name: 'Tout voir' })).toBeVisible();
  });

  for (const viewport of [PHONE.viewport, { width: 360, height: 740 }, { width: 320, height: 640 }, { width: 320, height: 568 }])
    test(`wind and gusts are both read at ${viewport.width} by ${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      // The name of a real port is longer than its line
      await seed(page, { 'kornog.home.v1': { ...HOME, name: 'La Trinité-sur-Mer' } });
      await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => (document.documentElement.style.fontSize = '200%')));
      await mock(page);
      await page.goto('./');
      // The bar under the card takes its full height with the hour: judged before, the card has more room
      await expect(page.locator('.timeline__time')).not.toHaveText('—');
      await expect(page.locator('.timeline__ruler')).toBeVisible();
      await page.waitForTimeout(600);
      for (const part of ['.today__speed strong', '.today__gust'])
        await expect
          .poll(() => page.locator(`.home ${part}`).evaluate((el) => {
            const [b, body] = [el.getBoundingClientRect(), el.closest('.home__body')!.getBoundingClientRect()];
            const seen = (x: number, y: number) => el.contains(document.elementFromPoint(x, y));
            return b.top >= body.top && b.bottom <= body.bottom && b.right <= body.right && seen(b.left + 2, b.top + 3) && seen(b.right - 2, b.bottom - 3);
          }), part)
          .toBe(true);
      // The way to close the card stays in reach
      expect(await onTop(page, '.home__close')).toBe(true);
    });
});
