import type { Locator } from '@playwright/test';
import { expect, test, type Page } from './fixtures';

// The edges of the screens used at sea: rows of buttons, the key of the chart, the credits of the map,
// the anchor alarm over another screen. Boxes measured on screen, by day and by night, text at 100 and 200 %.

const START = { latitude: 47.6, longitude: -4.3, accuracy: 8 };
const ROUTE = '47.6,-4.3,Penmarch;47.4,-4.3,Large';
const CHART = './?couche=chart&c=47.565,-3.01,13';

test.use({ serviceWorkers: 'block', geolocation: START, permissions: ['geolocation'] });

/** Under 900 px, a phone: a finger, so the layout of the phones lying down too. */
const at = (sizes: Size[], tests: (size: Size) => void) => {
  for (const size of sizes)
    test.describe(() => {
      if (size[0] < 900) test.use({ hasTouch: true });
      tests(size);
    });
};
type Size = readonly [width: number, height: number, large?: boolean];
const named = ([w, h, large]: Size) => `${w}x${h}${large ? ', text 200 %' : ''}`;
/** As a sailor has it: set in the browser, so before the page. */
const largeText = (page: Page) => page.addInitScript(() => {
  const set = () => document.documentElement?.style.setProperty('font-size', '200%', 'important');
  set();
  new MutationObserver(set).observe(document, { childList: true });
});
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const box = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height, width: b.width, height: b.height };
};
type Box = Awaited<ReturnType<typeof box>>;
/** Space between two boxes, px; negative when they overlap. */
const gap = (a: Box, b: Box) => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
/** The middle of a control is its own: nothing lies over it, and it is on the screen. */
const free = (l: Locator) => l.evaluate((e) => {
  const r = e.getBoundingClientRect();
  return r.left >= -0.5 && r.right <= innerWidth + 0.5 && r.top >= -0.5 && r.bottom <= innerHeight + 0.5 && e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
});

async function map(page: Page, size: Size, url = './?c=47.6,-4.3,11') {
  await page.setViewportSize({ width: size[0], height: size[1] });
  if (size[2]) await largeText(page);
  await page.goto(url);
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
}
async function sail(page: Page, size: Size) {
  await map(page, size, `./?c=47.5,-4.3,10&trajet=${encodeURIComponent(ROUTE)}`);
  await expect(page.locator('.plan:not(.departures)')).toBeVisible();
  await page.getByTestId('route-navigate').evaluate((e: HTMLElement) => e.click());
  await expect(page.getByTestId('nav-dist')).toContainText('NM');
  await page.waitForTimeout(400);
}

/* ---------------------------------------------------------------- the buttons of the navigation */

at([[320, 568, true], [390, 844, true], [390, 844], [844, 390], [1400, 900], [1400, 900, true]], (size) => {
  test(`navigation, ${named(size)}: every line of buttons is full, none is left alone at its start`, async ({ page }) => {
    await sail(page, size);
    await shot(page, `nav-${named(size)}`);
    const lines = await page.locator('.nav-hud__head .nav-hud__row').evaluate((row) => {
      const byTop = new Map<number, number>();
      for (const b of row.children) {
        const r = b.getBoundingClientRect();
        byTop.set(Math.round(r.top), Math.max(byTop.get(Math.round(r.top)) ?? 0, r.right));
      }
      const r = row.getBoundingClientRect();
      return [...byTop.values()].map((right) => (right - r.left) / r.width);
    });
    expect(lines.length).toBeLessThanOrEqual(size[2] ? 2 : 1);
    for (const l of lines) expect(l).toBeGreaterThan(0.97);
  });
});

/* ---------------------------------------------------------------- the panel of a tool */

at([[1400, 900], [1000, 700]], (size) => {
  for (const under of [false, true])
    test(`« Terminer » is whole on the screen, ${named(size)}${under ? ', under way' : ''}`, async ({ page }) => {
      if (under) {
        await sail(page, size);
        await page.locator('.toolbar [data-tool="route"]').click();
      } else {
        await map(page, size, `./?c=47.5,-4.3,10&trajet=${encodeURIComponent(ROUTE)}`);
        await expect(page.locator('.plan:not(.departures)')).toBeVisible();
      }
      await page.waitForTimeout(300);
      await shot(page, `done-${named(size)}-${under}`);
      const done = page.locator('.tool-host').getByRole('button', { name: 'Terminer' });
      const [b, host] = [await box(done), await box(page.locator('.tool-host'))];
      expect(b.bottom).toBeLessThanOrEqual(host.bottom);
      expect(await free(done)).toBe(true);
      // Its list still scrolls to the end
      expect(await page.locator('.tool-host').evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(1);
    });
});

/* ---------------------------------------------------------------- the key of the chart */

at([[320, 568], [320, 568, true], [390, 844], [390, 844, true], [844, 390]], (size) => {
  test(`the key of the depths starts small on a phone and opens whole, ${named(size)}`, async ({ page }) => {
    await map(page, size, CHART);
    const key = page.locator('.chart-key');
    const toggle = page.getByTestId('chart-key-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await shot(page, `key-small-${named(size)}`);
    const small = await box(key);
    expect((small.width * small.height) / (size[0] * size[1])).toBeLessThan(size[2] ? 0.3 : 0.2);
    // What it is not is said at once, and once
    await expect(key.getByText('pas une carte marine officielle')).toBeVisible();
    await expect(page.getByText('pas une carte marine officielle').filter({ visible: true })).toHaveCount(1);
    await expect(key.getByText('Peut indiquer de l’eau là où ça découvre')).toBeHidden();
    const t = await box(toggle);
    const wind = async () => (await box(key.locator('.chart-key__wind'))).right;
    expect(await wind()).toBeLessThanOrEqual(small.right - 4);
    expect(Math.min(t.width, t.height)).toBeGreaterThanOrEqual(44);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await shot(page, `key-open-${named(size)}`);
    await expect(key.getByText('Peut indiquer de l’eau là où ça découvre')).toBeVisible();
    await expect(key.locator('.chart-key__note')).toBeVisible();
    await expect(key.getByText('pas une carte marine officielle')).toHaveCount(1);
    const open = await box(key);
    expect(open.right).toBeLessThanOrEqual(size[0]);
    expect(open.top).toBeGreaterThanOrEqual(0);
    expect(await wind()).toBeLessThanOrEqual(open.right - 4);
    // No word of the scale over its neighbour, none out of the key
    const words = await key.locator('.chart-key__scale li > span:last-child').evaluateAll((all) => all.map((e) => { const d = document.createRange(); d.selectNodeContents(e); const r = d.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; }));
    words.forEach((w, i) => {
      expect(w.right).toBeLessThanOrEqual(open.right);
      if (i) expect(gap(words[i - 1], w)).toBeGreaterThanOrEqual(0);
    });
    // What does not fit scrolls inside it
    await key.getByText('Marée non comprise').scrollIntoViewIfNeeded();
    await expect(key.getByText('Marée non comprise')).toBeInViewport();
  });
});

test('the key of the depths is open on a computer, and folds', async ({ page }) => {
  await map(page, [1400, 900], CHART);
  const toggle = page.getByTestId('chart-key-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.press('Enter');
  await expect(page.locator('.chart-key__scale')).toBeHidden();
  await expect(page.locator('.chart-key').getByText('pas une carte marine officielle')).toBeVisible();
});


at([[320, 568, true], [320, 640, true], [390, 844, true]], (size) => {
  test(`navigation reduced, ${named(size)}: the bar under the map stays whole and in reach`, async ({ page }) => {
    await sail(page, size);
    const bar = page.locator('.bottom__actions');
    for (const name of ['Couches', 'Outils']) expect(await free(bar.getByRole('button', { name, exact: true })), name).toBe(true);
    const [a, b] = [await box(bar.getByRole('button', { name: 'Couches' })), await box(bar.getByRole('button', { name: 'Outils' }))];
    expect(a.top).toBe(b.top);
    // The way to the depths too
    expect(await free(page.getByTestId('chart-key-toggle'))).toBe(true);
  });
});

/* ---------------------------------------------------------------- the credits of the map */

at([[1400, 900], [1000, 700]], (size) => {
  test(`the key of the depths and an open place do not cross, ${named(size)}`, async ({ page }) => {
    await map(page, size, `${CHART}&pt=47.5,-3,forecast,Large`);
    await expect(page.locator('.point-panel')).toBeVisible();
    await page.waitForTimeout(500);
    await shot(page, `key-place-${named(size)}`);
    expect(gap(await box(page.locator('.chart-key')), await box(page.locator('.point-panel')))).toBeGreaterThanOrEqual(0);
  });
});

test('under way in a small window, the wind of the chart keeps its bar on the screen', async ({ page }) => {
  await sail(page, [1000, 700]);
  await page.locator('.chart-key input').evaluate((e: HTMLElement) => e.click());
  await expect(page.locator('.timeline')).toBeVisible();
  await page.waitForTimeout(400);
  await shot(page, 'nav-wind-1000');
  for (const l of ['.chart-key', '.timeline', '.model-chip']) expect((await box(page.locator(l))).right, l).toBeLessThanOrEqual(1000);
  for (const l of ['.chart-key', '.timeline', '.toolbar']) expect(gap(await box(page.locator('.maplibregl-ctrl-attrib')), await box(page.locator(l))), l).toBeGreaterThanOrEqual(0);
});

const credits = (page: Page) => box(page.locator('.maplibregl-ctrl-attrib'));
at([[1400, 900], [1000, 700], [1400, 900, true]], (size) => {
  test(`the credits of the map are whole beside the navigation, ${named(size)}`, async ({ page }) => {
    await sail(page, size);
    await page.waitForTimeout(600);
    const clear = async (what: string) => {
      const c = await credits(page);
      for (const l of ['.nav-hud', '.rail', '.chart-key', '.toolbar']) expect(gap(c, await box(page.locator(l))), `${what} ${l}`).toBeGreaterThanOrEqual(0);
      expect(c.right, what).toBeLessThanOrEqual(size[0]);
      expect(c.width, what).toBeGreaterThan(180);
    };
    await shot(page, `credits-nav-${named(size)}`);
    await clear('chart');
    if (size[2]) return;
    await page.locator('.toolbar [data-tool="route"]').click();
    await page.waitForTimeout(400);
    await shot(page, `credits-nav-tool-${named(size)}`);
    expect(gap(await credits(page), await box(page.locator('.tool-host')))).toBeGreaterThanOrEqual(0);
    await clear('tool');
  });
});
at([[1400, 900], [1000, 700]], (size) => {
  test(`the credits of the map are whole beside « Ma position » and its logbook, ${named(size)}`, async ({ page }) => {
    await map(page, size);
    await page.locator('.toolbar [data-testid="live-position"]').click();
    await expect(page.getByTestId('live-sog')).toBeVisible();
    await page.locator('summary', { hasText: 'Journal de bord' }).click();
    await page.waitForTimeout(400);
    await shot(page, `credits-live-${named(size)}`);
    const c = await credits(page);
    expect(gap(c, await box(page.locator('.live')))).toBeGreaterThanOrEqual(0);
    expect(gap(c, await box(page.locator('.timeline')))).toBeGreaterThanOrEqual(0);
  });
  test(`the credits of the map are whole beside an open place, ${named(size)}`, async ({ page }) => {
    await map(page, size, './?c=47.565,-3.01,11&pt=47.5,-3,forecast,Large');
    await expect(page.locator('.point-panel')).toBeVisible();
    await page.waitForTimeout(600);
    await shot(page, `credits-place-${named(size)}`);
    expect(gap(await credits(page), await box(page.locator('.point-panel')))).toBeGreaterThanOrEqual(0);
  });
});

/* ---------------------------------------------------------------- the anchor alarm over another screen */

/** Share of the pixels of an element that would dazzle at night: anything else than red. */
async function dazzle(page: Page, l: Locator): Promise<number> {
  const png = await l.screenshot({ animations: 'disabled' });
  return page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const c = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    c.drawImage(image, 0, 0);
    const d = c.getImageData(0, 0, image.width, image.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 150 || d[i + 2] > 150) n++;
    return n / (d.length / 4);
  }, png.toString('base64'));
}

at([[390, 844], [320, 568], [844, 390], [1400, 900]], (size) => {
  for (const where of ['navigation', 'race', 'cockpit'] as const)
    test(`the anchor alarm over the ${where}, ${named(size)}: read, red at night, and silenced`, async ({ page, context }) => {
      await page.addInitScript((a) => localStorage.setItem('kornog.anchor', JSON.stringify(a)), { lat: 47.6, lon: -4.3, radiusM: 50, setAt: Date.now() });
      const night = where === 'race' ? page.getByTestId('race-night') : page.getByTestId(where === 'cockpit' ? 'cockpit' : 'nav-hud').getByRole('button', { name: 'Mode nuit', includeHidden: true });
      if (where === 'navigation') await sail(page, size);
      else {
        await map(page, size);
        await page.getByTestId('live-position').first().evaluate((e: HTMLElement) => e.click());
        await page.waitForTimeout(500);
        if (where === 'race') await page.getByTestId('race-open').first().evaluate((e: HTMLElement) => e.click());
        else await page.keyboard.press('c');
      }
      await context.setGeolocation({ ...START, latitude: 47.598 });
      await page.waitForTimeout(1500);
      await context.setGeolocation({ ...START, latitude: 47.5979 });
      const alarm = page.getByTestId('anchor-alarm');
      const silence = alarm.getByRole('button', { name: 'Couper l’alarme' });
      await expect(alarm).toBeVisible();
      await expect(alarm).toContainText('Chasse');
      await shot(page, `alarm-${where}-${size[0]}`);
      // The sign beside its words, the whole no higher than it must be
      const [sign, words] = [await box(alarm.locator('svg').first()), await box(alarm.locator('span').first())];
      expect(sign.right).toBeLessThanOrEqual(words.left);
      expect((await box(alarm)).height).toBeLessThan(size[0] === 320 ? 125 : 90);
      expect(await free(silence)).toBe(true);
      // The speed and the course beside the anchor: « 14,4 nd » on one line
      if (where === 'navigation')
        for (const v of await page.locator('.live__value:visible').all()) expect(await v.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().height / parseFloat(getComputedStyle(e).fontSize); })).toBeLessThan(1.9);
      expect((await box(silence)).height).toBeGreaterThanOrEqual(44);

      await night.evaluate((e: HTMLElement) => e.click());
      await page.waitForTimeout(400);
      await shot(page, `alarm-${where}-${size[0]}-night`);
      expect(await dazzle(page, alarm)).toBeLessThan(0.002);
      await silence.click();
      await expect(alarm).toBeHidden();
    });
});

for (const where of ['navigation', 'race', 'cockpit'] as const)
  test(`a warning of the app over the ${where} is red at night`, async ({ page }) => {
    if (where === 'navigation') await sail(page, [390, 844]);
    else await map(page, [390, 844]);
    if (where === 'race') await page.getByTestId('race-open').first().evaluate((e: HTMLElement) => e.click());
    if (where === 'cockpit') await page.keyboard.press('c');
    const night = where === 'race' ? page.getByTestId('race-night') : page.getByTestId(where === 'cockpit' ? 'cockpit' : 'nav-hud').getByRole('button', { name: 'Mode nuit', includeHidden: true });
    await night.evaluate((e: HTMLElement) => e.click());
    await page.locator('.notices').evaluate((el) => el.insertAdjacentHTML('beforeend', '<div class="notice notice--warning" id="probe"><span>Vent : prévision indisponible</span></div>'));
    await page.waitForTimeout(500);
    await shot(page, `warning-${where}-night`);
    expect(await dazzle(page, page.locator('#probe'))).toBeLessThan(0.002);
  });

/* ---------------------------------------------------------------- the cockpit in large text */

at([[320, 568, true], [390, 844, true], [844, 390, true], [320, 568]], (size) => {
  test(`the cockpit keeps its way out and its figures whole, ${named(size)}`, async ({ page }) => {
    await map(page, size);
    await page.waitForTimeout(500);
    await page.keyboard.press('c');
    const cockpit = page.getByTestId('cockpit');
    await expect(cockpit.locator('.cockpit__tile--gust .cockpit__fit')).toBeVisible();
    await page.waitForTimeout(600);
    await shot(page, `cockpit-${named(size)}`);
    for (const name of ['Quitter', 'Mode nuit']) expect(await free(cockpit.getByRole('button', { name })), name).toBe(true);
    // Nothing sticks out of the screen, nor out of its own frame
    const out = await cockpit.evaluate((e) => [e, ...e.querySelectorAll('.cockpit__source, .cockpit__tile, .cockpit__btn, .cockpit__strip')].filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => `${x.className} ${x.textContent!.slice(0, 40)} +${x.scrollWidth - x.clientWidth}`));
    expect(out).toEqual([]);
    // A figure on two lines reads as two figures
    const broken = await cockpit.locator('.cockpit__fit').evaluateAll((all) => all.filter((e) => { const r = document.createRange(); r.selectNodeContents(e); const s = parseFloat(getComputedStyle(e).fontSize); return r.getBoundingClientRect().height > 1.9 * s; }).map((e) => e.textContent));
    expect(broken).toEqual([]);
  });
});

/* ---------------------------------------------------------------- the arrival in the reduced navigation */

test('navigation reduced: no hour of arrival is given when a stream makes it unreliable, and the full view says why', async ({ page }) => {
  // Neap tides of 17 December 2026: the Raz de Sein is reached against the stream
  const now = Date.UTC(2026, 11, 17, 5, 30);
  await page.clock.setFixedTime(now);
  await page.context().setGeolocation({ latitude: 48.13, longitude: -4.75, accuracy: 8 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`./?c=48,-4.7,9&trajet=${encodeURIComponent('48.13,-4.75,Nord;48.05,-4.785,Raz;47.9,-4.8,Sud')}`);
  await expect(page.getByTestId('route-gates')).toContainText('arrivée non fiable');
  await page.getByTestId('route-navigate').evaluate((e: HTMLElement) => e.click());
  const hud = page.getByTestId('nav-hud');
  await expect(page.getByTestId('nav-dist')).toContainText('NM');
  await shot(page, 'arrival-reduced');
  await expect(hud.getByText('Arrivée', { exact: true })).toBeHidden();
  // An hour near « arrivée » only with the doubt beside it
  for (const line of (await hud.innerText()).split('\n').filter((l) => /arrivée.*\d\d:\d\d/i.test(l))) expect(line).toContain('non fiable');
  await hud.locator('[aria-expanded="false"]').first().evaluate((e: HTMLElement) => e.click());
  await expect(hud.getByText('Arrivée', { exact: true })).toBeVisible();
  await expect(hud.getByText(/Arrivée non fiable/)).toBeVisible();
  await shot(page, 'arrival-full');
});

/* ---------------------------------------------------------------- the messages and « Ma position » in large text */

at([[320, 568, true], [390, 844, true], [320, 568]], (size) => {
  test(`a message with something to do and « Ma position » stay whole, ${named(size)}`, async ({ page }) => {
    await sail(page, size);
    // The page closed under way: the route is offered again
    await page.goto('./?c=47.6,-4.3,11');
    const notice = page.locator('.notice').filter({ hasText: 'Navigation interrompue' });
    await expect(notice).toBeVisible();
    await page.waitForTimeout(400);
    await shot(page, `message-${named(size)}`);
    const b = await box(notice);
    for (const l of ['.notice__text', '.notice__action', '.notice__close']) {
      const x = await box(notice.locator(l));
      expect(x.left, l).toBeGreaterThanOrEqual(b.left);
      expect(x.right, l).toBeLessThanOrEqual(b.right);
    }
    // Words enough on a line to be read at a glance
    expect((await box(notice.locator('.notice__text'))).width).toBeGreaterThan(b.width * 0.45);
    for (const n of await page.locator('.notice__close').all()) await n.evaluate((e: HTMLElement) => e.click());

    await page.getByTestId('live-position').first().evaluate((e: HTMLElement) => e.click());
    const live = page.locator('.live');
    await expect(live.getByTestId('live-sog')).toBeVisible();
    await page.waitForTimeout(400);
    await shot(page, `live-${named(size)}`);
    const l = await box(live);
    for (const icon of await live.locator('.live__icon:visible').all()) expect((await box(icon)).right).toBeLessThanOrEqual(l.right);
  });
});
