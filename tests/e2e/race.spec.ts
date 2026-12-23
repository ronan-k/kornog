import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './fixtures';

/** A phone on deck, with a GPS and a clock driven by the test. */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });

const O = { lat: 47.53, lon: -3.02 };
const M_PER_DEG = 111_195;
const at = (x: number, y: number) => ({ lat: O.lat + y / M_PER_DEG, lon: O.lon + x / (M_PER_DEG * Math.cos((O.lat * Math.PI) / 180)) });

type Second = [lat: number, lon: number, kn: number, cog: number | null];
interface Rig {
  __run: (path: Second[]) => void;
  __watches: () => number;
  __sleep: (s: number) => void;
}

async function rig(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const real = Date.now.bind(Date);
    let off = Number(sessionStorage.getItem('off') ?? 0);
    Date.now = () => real() + off;
    const watches = new Map<number, (p: unknown) => void>();
    let id = 0;
    let last: unknown = null;
    Object.defineProperty(navigator, 'geolocation', {
      value: {
        watchPosition: (ok: (p: unknown) => void) => {
          watches.set(++id, ok);
          if (last) setTimeout(() => ok(last));
          return id;
        },
        clearWatch: (i: number) => watches.delete(i),
        getCurrentPosition: (ok: (p: unknown) => void) => last && ok(last)
      }
    });
    Object.assign(window, {
      __watches: () => watches.size,
      // The page frozen by the phone: the clock goes on, no tick and no fix
      __sleep: (s: number) => {
        off += s * 1000;
        document.dispatchEvent(new Event('visibilitychange'));
      },
      // One scripted second per point: the clock, the app's own tick, then the GPS
      __run: (path: [number, number, number, number | null][]) => {
        for (const [latitude, longitude, kn, heading] of path) {
          off += 1000;
          document.dispatchEvent(new Event('visibilitychange'));
          last = { timestamp: Date.now(), coords: { latitude, longitude, accuracy: 4, speed: kn * 0.514444, heading } };
          for (const f of watches.values()) f(last);
        }
        sessionStorage.setItem('off', String(off));
      }
    });
  });
  // A steady northerly from every model: the course side of the line must not follow the weather of the day
  await page.route(/open-meteo\.com\/v1\/forecast/, (route) => {
    const q = new URL(route.request().url()).searchParams;
    const vars = (q.get('hourly') ?? '').split(',').filter(Boolean);
    const models = (q.get('models') ?? '').split(',').filter(Boolean);
    const t0 = Math.floor(Date.now() / 86_400_000) * 86_400 - 86_400;
    const time = Array.from({ length: 9 * 24 }, (_, i) => t0 + i * 3600);
    const value = (v: string) => (/direction/.test(v) ? 0 : /gusts/.test(v) ? 14 : /wind_speed/.test(v) ? 10 : 9);
    const names = models.length > 1 ? vars.flatMap((v) => models.map((m) => [v, `${v}_${m}`])) : vars.map((v) => [v, v]);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ latitude: 47.53, longitude: -3.02, utc_offset_seconds: 0, hourly: Object.fromEntries([['time', time], ...names.map(([v, k]) => [k, time.map(() => value(v))])]) }) });
  });
  await page.goto('/?lat=47.53&lon=-3.02&z=13');
}

/** Sails straight from one place to another. */
async function sail(page: Page, from: [number, number], to: [number, number], kn: number): Promise<void> {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const cog = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  const steps = Math.max(1, Math.round(Math.hypot(dx, dy) / (kn * 0.514444)));
  const path = Array.from({ length: steps }, (_, i): Second => {
    const p = at(from[0] + (dx * (i + 1)) / steps, from[1] + (dy * (i + 1)) / steps);
    return [p.lat, p.lon, kn, cog];
  });
  await page.evaluate((x) => (window as unknown as Rig).__run(x), path);
}
async function wait(page: Page, where: [number, number], s: number): Promise<void> {
  const p = at(...where);
  await page.evaluate((x) => (window as unknown as Rig).__run(x), Array.from({ length: s }, (): Second => [p.lat, p.lon, 0, null]));
}

async function open(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Outils', exact: true }).click();
  await page.getByTestId('race-open').click();
  await expect(page.getByTestId('race')).toBeVisible();
}
const hold = async (page: Page, id: string) => {
  await page.getByTestId(id).hover();
  await page.mouse.down();
  await page.waitForTimeout(900);
  await page.mouse.up();
};
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('kornog.race.v1') ?? '{}'));
const clock = async (page: Page) => (await page.getByTestId('race-clock').textContent())!.split(':').reduce((a, b) => a * 60 + Number(b), 0);

async function pingLine(page: Page): Promise<void> {
  await wait(page, [-60, 0], 2);
  await page.getByTestId('race-ping-pin').click();
  await wait(page, [60, 0], 2);
  await page.getByTestId('race-ping-committee').click();
}

test('start: line pinged from the boat, clock kept through a reload, over at the gun', async ({ page }) => {
  await rig(page);
  await open(page);
  expect(await page.evaluate(() => (window as unknown as Rig).__watches())).toBe(1);
  await pingLine(page);
  await expect(page.getByTestId('race-length')).toHaveText('120');
  await page.getByTestId('race-go').click();
  await wait(page, [0, -80], 72);
  await expect(page.getByTestId('race-next')).toContainText('Une minute');
  // 3:48 left: one touch brings it to the nearest minute
  await page.getByTestId('race-sync').click();
  expect(Math.abs((await clock(page)) - 240)).toBeLessThanOrEqual(2);

  await page.reload();
  await page.getByRole('button', { name: 'Reprendre' }).click();
  expect(await clock(page)).toBeGreaterThan(215);
  expect(await clock(page)).toBeLessThanOrEqual(240);

  await wait(page, [0, -80], (await clock(page)) - 24);
  await sail(page, [0, -60], [0, 20], 6);
  await expect(page.getByTestId('race-ocs')).toBeVisible();
  await expect(page.getByTestId('race-ocs')).toContainText('Au-dessus');
  await sail(page, [0, 20], [0, -30], 4);
  await expect(page.getByTestId('race-ocs')).toBeHidden();
});

/** The countdown close to the gun, the boat still until then. */
async function toTheGun(page: Page, where: [number, number], left = 5): Promise<void> {
  await rig(page);
  await open(page);
  await pingLine(page);
  await page.getByTestId('race-go').click();
  await wait(page, where, (await clock(page)) - left);
}

test('the phone asleep at the gun: the position is told as unknown, then settled behind the line', async ({ page }) => {
  await toTheGun(page, [0, -40], 15);
  await page.evaluate(() => (window as unknown as Rig).__sleep(25));
  await sail(page, [0, 40], [0, 60], 5);
  const gun = page.getByTestId('race-gun');
  await expect(gun).toContainText('Côté parcours, position au coup de canon inconnue');
  await expect(gun).toContainText('pavillon X');
  await expect(page.getByTestId('race-ocs')).toBeHidden();
  for (const night of [false, true]) {
    if (night) await page.getByTestId('race-night').click();
    const { violations } = await new AxeBuilder({ page }).include('.race').analyze();
    expect(violations.map((v) => v.id)).toEqual([]);
  }
  await page.setViewportSize({ width: 320, height: 640 });
  const button = await page.getByTestId('race-gun-ok').boundingBox();
  expect(button!.x + button!.width).toBeLessThanOrEqual(320);
  expect(Math.min(button!.height, button!.width)).toBeGreaterThanOrEqual(44);
  await sail(page, [0, 60], [0, -30], 5);
  await expect(gun).toBeHidden();
});

test('on the line at the gun: the doubt follows the start, and stays in the review', async ({ page }) => {
  await toTheGun(page, [0, -4]);
  await wait(page, [0, -4], 7);
  await sail(page, [0, -4], [0, 60], 5);
  await expect(page.getByTestId('race-gun')).toContainText('peut-être au-dessus');
  await page.getByTestId('race-gun-ok').click();
  await expect(page.getByTestId('race-gun')).toBeHidden();
  await page.getByTestId('race-tab-start').click();
  await hold(page, 'race-finish');
  await page.getByTestId('race-tab-review').click();
  await expect(page.getByTestId('race-review-gun')).toContainText('Seul le comité le sait');
});

test('course placed on the map comes back after a theme change and a lost map context', async ({ page }) => {
  await rig(page);
  await open(page);
  await wait(page, [0, 0], 2);
  await page.getByTestId('race-tab-course').click();
  await page.getByTestId('race-add-mark').click();
  await expect(page.getByTestId('race-pick')).toBeVisible();
  await page.touchscreen.tap(195, 300);
  await expect(page.getByTestId('race-pick')).toBeHidden();
  await page.getByTestId('race-add-mark').click();
  await page.touchscreen.tap(260, 200);
  await expect(page.locator('.race-mark')).toHaveCount(2);
  expect((await stored(page)).course.marks.every((m: { at: unknown }) => m.at)).toBe(true);
  await page.getByTestId('race-save-course').click();
  await expect(page.locator('.race-saved__name')).toHaveCount(1);

  // The leg is looked for by its own colour half-way between the marks: what the map shows around does not count
  const lineDrawn = async () => {
    const clip = await page.evaluate(() => {
      const [a, b] = [...document.querySelectorAll('.race-mark')].map((m) => m.getBoundingClientRect());
      return { x: (a.x + b.x) / 2 + a.width / 2 - 8, y: (a.y + b.y) / 2 + a.height / 2 - 8, width: 16, height: 16 };
    });
    const png = (await page.screenshot({ clip })).toString('base64');
    return page.evaluate(async (data) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }));
      const ctx = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      const { data: px } = ctx.getImageData(0, 0, image.width, image.height);
      ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--color-text').trim();
      ctx.fillRect(0, 0, 1, 1);
      const ink = ctx.getImageData(0, 0, 1, 1).data;
      let seen = 0;
      for (let i = 0; i < px.length; i += 4) if (Math.hypot(px[i] - ink[0], px[i + 1] - ink[1], px[i + 2] - ink[2]) < 40) seen++;
      return seen >= 4;
    }, png);
  };
  await expect.poll(lineDrawn).toBe(true);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.waitForTimeout(3000);
  await expect.poll(lineDrawn).toBe(true);
  await page.evaluate(() => {
    const gl = document.querySelector<HTMLCanvasElement>('#map .maplibregl-canvas')!.getContext('webgl2')!;
    const lose = gl.getExtension('WEBGL_lose_context')!;
    lose.loseContext();
    setTimeout(() => lose.restoreContext(), 500);
  });
  await page.waitForTimeout(4000);
  await expect.poll(lineDrawn).toBe(true);
});

test('wind from both tacks across north, then the race to its analysis', async ({ page }) => {
  await rig(page);
  await open(page);
  await pingLine(page);
  await page.getByTestId('race-tab-wind').click();
  await page.getByTestId('race-measure-fold').locator('summary').click();
  // 330 on starboard and 060 on port: wind from 015
  const set = async (id: string, value: number) => {
    const row = page.getByTestId(id).locator('..');
    const read = async () => parseInt((await page.getByTestId(id).textContent())!, 10);
    await row.getByRole('button').nth(2).click();
    for (let i = 0; i < 200 && (await read()) !== value; i++) {
      const d = ((value - (await read()) + 540) % 360) - 180;
      await row.getByRole('button').nth(Math.abs(d) >= 10 ? (d > 0 ? 3 : 0) : d > 0 ? 2 : 1).click();
    }
  };
  await set('race-cap-a', 330);
  await set('race-cap-b', 60);
  await page.getByTestId('race-compute-wind').click();
  await expect(page.getByTestId('race-tacks-result')).toContainText('015°');
  await expect(page.getByTestId('race-wind-now')).toContainText('015°');
  await set('race-twd', 0);
  await set('race-tws', 12);

  await page.getByTestId('race-tab-course').click();
  await page.getByTestId('race-template-banane').click();
  await expect(page.getByTestId('race-marks')).toContainText('près');
  await page.getByTestId('race-tab-start').click();
  await page.getByTestId('race-go').click();
  await wait(page, [0, -40], (await clock(page)) - 10);
  await sail(page, [0, -40], [0, -4], 3);
  await sail(page, [0, -4], [300, 296], 5.6);
  await page.getByTestId('race-tab-leg').click();
  await expect(page.getByTestId('race-vmg')).toHaveText(/^[34],\d$/);
  await expect(page.getByTestId('race-twa')).toHaveText(/^\d\d$/);
  await expect(page.getByTestId('race-layline')).toHaveText(/^\d+:\d\d$/);
  await sail(page, [300, 296], [0, 596], 5.6);
  await hold(page, 'race-map-mode');
  await page.getByTestId('race-tab-start').click();
  await hold(page, 'race-finish');
  await page.getByTestId('race-tab-review').click();
  await expect(page.getByTestId('race-summary')).toContainText('de moyenne');
  await expect(page.getByTestId('race-maneuvers')).toContainText('Virement vers tribord amure');
  await expect(page.getByTestId('race-points')).toContainText('Près');
  const download = page.waitForEvent('download');
  await page.getByTestId('race-export').click();
  const file = await (await download).path();
  // Its own track as the rival: level all along
  await page.getByTestId('race-compare').click();
  await page.getByTestId('race-gpx-input').setInputFiles({ name: 'autre.gpx', mimeType: 'application/gpx+xml', buffer: (await import('node:fs')).readFileSync(file) });
  await expect(page.getByTestId('race-replay-gap')).toHaveText(/^0\sm$/);
  // Then a third boat: each has its row, and the cursor stays in sight on the whole map
  await page.getByTestId('race-compare').click();
  await page.getByTestId('race-gpx-input').setInputFiles(file);
  await expect(page.getByTestId('race-fleet').getByRole('listitem')).toHaveCount(2);
  await expect(page.getByTestId('race-standings').getByRole('row')).toHaveCount(4);
  expect((await new AxeBuilder({ page }).include('[data-testid="race"]').analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.querySelector('.race-body')!.scrollWidth - document.querySelector('.race-body')!.clientWidth)).toBeLessThanOrEqual(0);
  while ((await page.getByTestId('race').getAttribute('data-map')) !== 'full') await page.getByTestId('race-map-mode').click();
  await expect(page.getByTestId('race-slider')).toBeInViewport();
});

test('every control is big enough for a wet thumb, nothing scrolls sideways, and closing gives the map back', async ({ page }) => {
  await rig(page);
  await open(page);
  await pingLine(page);
  for (const [width, height] of [[390, 844], [844, 390], [320, 568]]) {
    await page.setViewportSize({ width, height });
    for (const tab of ['start', 'course', 'leg', 'wind', 'review']) {
      await page.getByTestId(`race-tab-${tab}`).click();
      const { small, wide } = await page.evaluate(() => {
        const body = document.querySelector('.race-body')!;
        const shown = [...document.querySelectorAll<HTMLElement>('.race button, .race select')].filter((b) => b.offsetParent && !b.closest('[hidden]'));
        return { small: shown.filter((b) => b.offsetHeight < 44 || b.offsetWidth < 44).map((b) => b.textContent), wide: body.scrollWidth - body.clientWidth };
      });
      expect(small, `${tab} ${width}`).toEqual([]);
      expect(wide, `${tab} ${width}`).toBeLessThanOrEqual(0);
      // Man overboard: one button, in sight, never the map's on top of it
      await expect(page.getByTestId('mob-button').filter({ visible: true })).toHaveCount(1);
      await expect(page.getByTestId('mob-button').filter({ visible: true })).toBeInViewport({ ratio: 1 });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('race-lock').click();
  await page.touchscreen.tap(40, 820);
  await expect(page.getByTestId('race-tab-review')).toHaveAttribute('aria-selected', 'true');
  await hold(page, 'race-unlock');
  await page.getByTestId('race-close').click();
  await expect(page.getByTestId('race')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Outils', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as Rig).__watches())).toBe(0);
});

test('screens have no accessibility fault, by day and by night', async ({ page }) => {
  await rig(page);
  await open(page);
  await pingLine(page);
  for (const night of [false, true]) {
    if (night) await page.getByTestId('race-night').click();
    for (const tab of ['start', 'course', 'leg', 'wind', 'review']) {
      await page.getByTestId(`race-tab-${tab}`).click();
      const { violations } = await new AxeBuilder({ page }).include('.race').analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), `${tab} ${night ? 'night' : 'day'}`).toEqual([]);
    }
  }
});

test('man overboard stands in the top row, at full size, and takes nothing from the figures', async ({ page }) => {
  await rig(page);
  await open(page);
  await page.getByTestId('race-go').click();
  const mob = page.getByTestId('mob-button').filter({ visible: true });
  for (const [width, height, text] of [[390, 844, 100], [320, 568, 100], [390, 844, 200], [320, 640, 200], [844, 390, 100]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate((t) => (document.documentElement.style.fontSize = `${t}%`), text);
    for (const tab of ['start', 'leg', 'course']) {
      await page.getByTestId(`race-tab-${tab}`).click();
      const at = `${tab} ${width} ${text} %`;
      const m = (await mob.boundingBox())!;
      const bar = (await page.locator('.race-bar').boundingBox())!;
      const label = await mob.locator('.hold__label').evaluate((e) => ({ cut: e.scrollWidth - e.clientWidth, h: e.clientHeight }));
      expect(m.height, at).toBeGreaterThanOrEqual(64);
      expect(m.width, at).toBeGreaterThanOrEqual(64);
      expect(m.x + m.width, at).toBeLessThanOrEqual(width);
      expect(m.y - bar.y, at).toBeLessThan(12);
      expect(label.cut, at).toBeLessThanOrEqual(0);
      expect(label.h, at).toBeGreaterThan(0);
      if (text === 100 && width === 390) expect(bar.height, at).toBeLessThan(80);
    }
  }
  // The clock long after the gun keeps to the same row
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '100%'));
  for (const s of [900, 3600]) {
    await page.evaluate((x) => (window as unknown as Rig).__sleep(x), s);
    await page.getByTestId('race-tab-leg').click();
    await expect(page.getByTestId('race-strip')).toHaveText(s === 900 ? /^\+1\d:\d\d$/ : /^\+1:1\d:\d\d$/);
    expect((await page.locator('.race-bar').boundingBox())!.height, `${s} s`).toBeLessThan(80);
  }
});

test('long times fit, alerts follow from screen to screen, and the leg reads without scrolling in landscape', async ({ page }) => {
  await page.addInitScript(() => {
    const k = 'kornog.race.v1';
    if (localStorage.getItem(k)) return;
    const mark = (id: string, kind: string, y: number) => ({ id, kind, side: 'port', at: { lat: 47.53 + y / 111_195, lon: -3.02 } });
    localStorage.setItem(k, JSON.stringify({ wind: { twd: 0, twsKn: 12, sigma: 5, source: 'manual', at: Date.now() }, log: [{ t: Date.now(), twd: 0, twsKn: 12, source: 'manual' }], course: { name: '', marks: [mark('a', 'windward', 1480), mark('b', 'leeward', 100)] } }));
  });
  await rig(page);
  await open(page);
  await pingLine(page);
  await page.getByTestId('race-go').click();
  await wait(page, [0, 20], 303);
  await page.getByTestId('race-tab-leg').click();
  await expect(page.getByTestId('race-ocs')).toBeVisible();
  await sail(page, [0, 20], [0, -30], 5);
  await expect(page.getByTestId('race-ocs')).toBeHidden();

  await sail(page, [0, -30], [-200, 170], 6);
  // Headed by 15 degrees
  await sail(page, [-200, 170], [-246, 197], 6);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByTestId('race-shift')).toBeVisible();
  const cut = await page.evaluate(() => {
    const body = document.querySelector('.race-body')!.getBoundingClientRect();
    const out = [...document.querySelectorAll<HTMLElement>('.race-key .race-num__sub, .race-key .race-num__line, [data-testid="race-shift"], [data-testid="race-advice"]')].filter((e) => e.textContent && !e.hidden);
    return out.filter((e) => e.getBoundingClientRect().bottom > body.bottom || e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
  });
  expect(cut).toEqual([]);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('race-tab-start').click();
  const fits = () =>
    page.evaluate(() => {
      const c = document.querySelector<HTMLElement>('[data-testid="race-clock"]')!;
      const b = document.querySelector('.race-body')!;
      return c.scrollWidth <= c.clientWidth && b.scrollWidth <= b.clientWidth;
    });
  await wait(page, [-200, 170], 600);
  await expect(page.getByTestId('race-clock')).toHaveText(/^\+1\d:\d\d$/);
  expect(await fits()).toBe(true);
  await wait(page, [-200, 170], 3600);
  await expect(page.getByTestId('race-clock')).toHaveText(/^\+1:1\d:\d\d$/);
  expect(await fits()).toBe(true);

  await page.getByTestId('race-tab-review').click();
  // A hull pointing where she goes, not a numbered disc
  await expect(page.locator('.race-boat--own svg')).toBeVisible();
  await expect(page.locator('.race-boat--own')).toHaveText('');
});

test('a course sent in a link opens ready to start on another phone, and a damaged link is told', async ({ page, browser }) => {
  await rig(page);
  await page.evaluate(() => Object.defineProperty(navigator, 'share', { configurable: true, value: async (x: { url: string }) => void Object.assign(window, { __sent: x.url }) }));
  await open(page);
  await pingLine(page);
  await page.getByTestId('race-tab-course').click();
  await page.getByTestId('race-template-banane').click();
  await page.getByTestId('race-notes').fill('VHF 72');
  await page.getByTestId('race-share-link').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __sent?: string }).__sent)).toContain('/#regate=');
  const url = await page.evaluate(() => (window as unknown as { __sent: string }).__sent);
  expect(url.length).toBeLessThan(200);
  const marks = (await stored(page)).course.marks.length;

  await page.getByTestId('race-share-qr').click();
  await expect(page.getByTestId('race-qr').locator('svg')).toBeVisible();
  expect((await new AxeBuilder({ page }).include('[data-testid="race-qr"]').analyze()).violations).toEqual([]);

  const other = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })).newPage();
  await rig(other);
  await other.goto('about:blank');
  await other.goto(new URL(url).hash.replace(/^/, '/'));
  await expect(other.getByTestId('race-received')).toBeVisible();
  await expect(other.getByTestId('race-received')).toContainText('Vérifiez avec les instructions de course');
  await expect(other.getByTestId('race-received-notes')).toHaveText('VHF 72');
  expect((await new AxeBuilder({ page: other }).include('[data-testid="race-received"]').analyze()).violations).toEqual([]);
  expect(new URL(other.url()).hash).toBe('');
  await other.getByTestId('race-received-take').click();
  await expect(other.getByTestId('race-length')).toHaveText('120');
  expect((await stored(other)).course.marks).toHaveLength(marks);

  await other.goto('about:blank');
  await other.goto(`/${new URL(url).hash.slice(0, 40)}`);
  await expect(other.getByText('Ce lien de parcours est incomplet ou abîmé.')).toBeVisible();
  await expect(other.getByTestId('race')).toBeHidden();
  await other.context().close();
});

/** What sticks out sideways, or is cut, on the screen now shown. */
const spill = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    const body = document.querySelector<HTMLElement>('.race-body')!;
    if (body.scrollWidth > body.clientWidth) out.push(`race-body scrolls by ${body.scrollWidth - body.clientWidth}`);
    if (document.documentElement.scrollWidth > innerWidth) out.push('page scrolls');
    const panel = document.querySelector('.race')!.getBoundingClientRect(); // the whole screen
    // A time or a figure holds on its line, within its own box
    for (const e of document.querySelectorAll<HTMLElement>('.race-clock, .race-step__value, .race-num__value')) {
      if (!e.checkVisibility() || !e.textContent) continue;
      const s = getComputedStyle(e);
      if (e.scrollWidth > e.clientWidth + 1) out.push(`cut: « ${e.textContent} » by ${e.scrollWidth - e.clientWidth}`);
      if (e.matches('.race-clock, .race-step__value') && e.offsetHeight > 1.6 * parseFloat(s.fontSize)) out.push(`broken on two lines: « ${e.textContent} »`);
    }
    // The name of the mark ahead is read at a glance: no word of it is broken in two
    for (const e of document.querySelectorAll<HTMLElement>('.race-leg__mark')) {
      if (!e.checkVisibility()) continue;
      for (const m of (e.textContent ?? '').matchAll(/[^\s-]+/g)) {
        const range = document.createRange();
        range.setStart(e.firstChild!, m.index);
        range.setEnd(e.firstChild!, m.index + m[0].length);
        if (range.getClientRects().length > 1) out.push(`word broken: « ${m[0]} »`);
      }
    }
    for (const e of document.querySelectorAll<HTMLElement>('.race-panel *, .race-pick *, .race-received *')) {
      if (!e.checkVisibility() || e.closest('.sr-only, svg, select, [hidden]')) continue;
      const r = e.getBoundingClientRect();
      if (r.width < 2) continue; // nothing to see, or words kept for screen readers
      const name = `${e.className || e.tagName} « ${(e.textContent ?? '').trim().slice(0, 30)} »`;
      // A table may scroll in its own frame; nothing else may leave the panel
      let framed = false;
      for (let p = e.parentElement; p && p !== body; p = p.parentElement) framed ||= /auto|scroll/.test(getComputedStyle(p).overflowX);
      if (!framed && (r.right > panel.right + 1 || r.left < panel.left - 1)) out.push(`out: ${name}`);
      const s = getComputedStyle(e);
      if (e.matches('button, button *, .race-num *, [data-testid="race-clock"]') && e.scrollWidth > e.clientWidth + 1 && s.display !== 'inline') out.push(`cut: ${name} ${e.scrollWidth - e.clientWidth}`);
    }
    return out;
  });

for (const width of [390, 320]) {
  test(`at 200 % text and ${width} px no race screen scrolls sideways or cuts a figure or a button`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    test.setTimeout(240_000);
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => addEventListener('DOMContentLoaded', () => (document.documentElement.style.fontSize = '200%')));
    await rig(page);
    await open(page);
    const found: Record<string, string[]> = {};
    const look = async (name: string) => {
      const out = await spill(page);
      // Whatever message is showing, the man-overboard button is never under it
      const hid = await page.evaluate(() => {
        const t = document.querySelector('.race-toast:not([hidden])')?.getBoundingClientRect();
        return !!t && [...document.querySelectorAll('.race .mob-btn')].map((b) => b.getBoundingClientRect()).some((b) => b.width > 0 && t.top < b.bottom && t.bottom > b.top && t.left < b.right && t.right > b.left);
      });
      if (hid) out.push('a message covers the man-overboard button');
      if (out.length) found[name] = [...new Set(out)];
      await page.screenshot({ path: `test-results/race-200/${width}-${name}.png` });
    };
    const tab = (id: string) => page.getByTestId(`race-tab-${id}`).click();
    for (const id of ['start', 'course', 'leg', 'wind', 'review']) {
      await tab(id);
      await look(`empty-${id}`);
    }
    await tab('start');
    await pingLine(page);
    await look('line');
    await tab('course');
    await page.getByTestId('race-template-banane').click();
    await page.getByTestId('race-save-course').click();
    await look('course');
    await page.getByTestId('race-share-qr').click();
    await look('qr');
    expect(await page.getByTestId('race-qr').evaluate((d) => d.scrollWidth - d.clientWidth), 'the code to scan holds in its dialog').toBeLessThanOrEqual(0);
    await page.keyboard.press('Escape');
    await page.getByTestId('race-add-mark').click();
    await look('pick');
    await page.getByTestId('race-pick').locator('..').getByRole('button', { name: 'Annuler' }).click();
    await page.getByTestId('race-lock').click();
    await look('locked');
    await hold(page, 'race-unlock');
    await tab('wind');
    await page.getByTestId('race-measure-fold').locator('summary').click();
    await look('wind-measure');
    await tab('start');
    await page.getByTestId('race-go').click();
    await look('countdown');
    await wait(page, [0, -40], (await clock(page)) - 10);
    await sail(page, [0, -40], [0, -4], 3);
    await sail(page, [0, -4], [300, 296], 5.6);
    for (const id of ['start', 'leg', 'wind']) {
      await tab(id);
      await look(`racing-${id}`);
    }
    await sail(page, [300, 296], [0, 596], 5.6);
    await tab('start');
    await hold(page, 'race-finish');
    await tab('review');
    await look('review');
    expect(found).toEqual({});
  });
}
