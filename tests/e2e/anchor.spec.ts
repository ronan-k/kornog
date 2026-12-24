import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './fixtures';

test.use({ geolocation: { latitude: 48.39, longitude: -4.49, accuracy: 8 }, permissions: ['geolocation'] });

test('anchor alarm: drop at the boat, the circle shows, dragging sounds the alarm, weighing stops it', async ({ page, context }) => {
  await page.goto('./?c=48.39,-4.49,15');
  await expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toHaveAttribute('aria-valuetext', /\d/);
  await page.getByTestId('live-position').click();
  await expect(page.locator('.live__status')).toHaveText('Position active');
  await page.locator('.live__more > summary', { hasText: 'Mouillage' }).click();
  await page.getByTestId('anchor-drop').click();
  await expect(page.getByTestId('anchor-status')).toContainText('Au mouillage');
  await expect(page.locator('.anchor-mark')).toBeVisible();
  // The circle is drawn at the map scale: 50 m radius is many pixels at zoom 15
  const size = await page.locator('.anchor-mark__circle').evaluate((e) => (e as HTMLElement).getBoundingClientRect().width);
  expect(size).toBeGreaterThan(10);
  // Drift about 150 m north, twice: confirmed dragging
  await context.setGeolocation({ latitude: 48.3914, longitude: -4.49, accuracy: 8 });
  await expect(page.getByTestId('anchor-status')).toContainText(/Hors du cercle|Chasse/);
  await context.setGeolocation({ latitude: 48.3915, longitude: -4.49, accuracy: 8 });
  await expect(page.getByTestId('anchor-alarm')).toBeVisible();
  await expect(page.getByTestId('anchor-alarm')).toContainText('Chasse');
  await expect(page.locator('.anchor-mark--alarm')).toHaveCount(1);
  const axe = await new AxeBuilder({ page }).include('.live').include('[data-testid="anchor-alarm"]').analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await page.getByRole('button', { name: 'Couper l’alarme' }).click();
  await expect(page.getByTestId('anchor-alarm')).toBeHidden();
  await page.getByTestId('anchor-weigh').click();
  await expect(page.locator('.anchor-mark')).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test('one press on Back does not end the anchor watch', async ({ page }) => {
    await page.goto('./?c=48.39,-4.49,15');
    await page.getByRole('button', { name: 'Outils', exact: true }).click();
    await page.getByRole('button', { name: 'Mouillage : chaîne et alarme' }).click();
    await page.getByTestId('scope-alarm-only').click();
    await expect(page.locator('.live__status')).toHaveText('Position active');
    await page.getByTestId('anchor-drop').click();
    await expect(page.getByTestId('anchor-status')).toContainText('Au mouillage');
    await page.evaluate(() => history.back());
    await expect(page.locator('.notice[data-id="leave"]')).toContainText('Le mouillage est surveillé');
    await expect(page.getByTestId('anchor-status')).toContainText('Au mouillage');
    await expect(page.getByTestId('anchor-health')).not.toContainText('NON surveillé');
  });
  test('anchor alarm: found in Outils, leaves the map free, and says when it no longer watches', async ({ page, context }) => {
    test.setTimeout(150_000);
    await page.goto('./?c=48.39,-4.49,15');
    await page.getByRole('button', { name: 'Outils', exact: true }).click();
    await page.getByRole('button', { name: 'Mouillage : chaîne et alarme' }).click();
    await page.getByTestId('scope-alarm-only').click();
    await expect(page.locator('.live__status')).toHaveText('Position active');
    await page.getByTestId('anchor-drop').click();
    const health = page.getByTestId('anchor-health');
    await expect(health).toBeVisible();
    await expect(health).not.toContainText('NON surveillé');
    // The panel leaves the search box and the row of buttons free
    const panel = (await page.locator('.live').boundingBox())!;
    const search = (await page.locator('.search').boundingBox())!;
    const tools = (await page.getByRole('button', { name: 'Outils', exact: true }).boundingBox())!;
    expect(panel.height).toBeLessThan(844 / 2);
    expect(panel.y >= search.y + search.height || panel.y + panel.height <= search.y).toBe(true);
    expect(panel.y >= tools.y + tools.height || panel.y + panel.height <= tools.y).toBe(true);
    // GPS lost, then the page opened again: never a silent watch
    await context.setGeolocation(null);
    await expect(health, 'no fix for a minute').toContainText('NON surveillé', { timeout: 80_000 });
    await context.setGeolocation({ latitude: 48.39, longitude: -4.49, accuracy: 8 });
    await page.reload();
    await expect(health).toContainText('NON surveillé');
    await page.getByTestId('anchor-resume').click();
    await expect(health).not.toContainText('NON surveillé');
  });
});

test('logbook: records the track and exports a GPX file', async ({ page, context }) => {
  await page.goto('./?c=48.39,-4.49,13');
  await page.getByTestId('live-position').click();
  await expect(page.locator('.live__status')).toHaveText('Position active');
  await page.locator('.live__more > summary', { hasText: 'Journal de bord' }).click();
  await page.getByTestId('log-record').click();
  await context.setGeolocation({ latitude: 48.395, longitude: -4.49, accuracy: 8 });
  await expect(page.getByTestId('log-status')).toContainText('2 points');
  const download = page.waitForEvent('download');
  await page.getByTestId('log-export').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^kornog-trace-\d{4}-\d\d-\d\d\.gpx$/);
  const path = await file.path();
  const text = await (await import('node:fs/promises')).readFile(path, 'utf8');
  expect(text).toContain('<gpx version="1.1"');
  expect((text.match(/<trkpt /g) ?? []).length).toBe(2);
  // Survives a reload
  await page.reload();
  await page.getByTestId('live-position').click();
  await page.locator('.live__more > summary', { hasText: 'Journal de bord' }).click();
  await expect(page.getByTestId('log-status')).toContainText(/Enregistrement en cours.*points/);
});

/** Open-Meteo answers: `gust` knots all along, and a sea level for the places without a port. */
async function mockWeather(page: Page, gust: number, seaLevel: (h: number) => number = () => 0) {
  const series = (url: URL, value: (name: string, i: number) => number) => {
    const t0 = Math.floor(Date.now() / 3_600_000) * 3600 - 6 * 3600;
    const n = 16 * 24;
    const out: Record<string, number[]> = { time: Array.from({ length: n }, (_, i) => t0 + i * 3600) };
    for (const name of (url.searchParams.get('hourly') ?? '').split(',').filter(Boolean)) out[name] = Array.from({ length: n }, (_, i) => value(name, i));
    return JSON.stringify({ latitude: 48, longitude: -4, utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: out });
  };
  await page.route(/api\.open-meteo\.com\/v1\/forecast/, (r) => r.fulfill({ contentType: 'application/json', body: series(new URL(r.request().url()), (n) => (/gust/.test(n) ? gust * 0.514444 : /direction/.test(n) ? 240 : 6)) }));
  await page.route(/marine-api\.open-meteo\.com\/v1\/marine/, (r) => r.fulfill({ contentType: 'application/json', body: series(new URL(r.request().url()), (n, i) => (/sea_level/.test(n) ? seaLevel(i) : 1)) }));
}
const openFold = async (page: Page) => {
  const fold = page.getByTestId('scope-advanced');
  if (!(await fold.evaluate((d: HTMLDetailsElement) => d.open))) await fold.locator('summary').click();
};
async function fillBoat(page: Page, aboard = '60') {
  await openFold(page);
  await page.getByTestId('scope-bow').fill('1,2');
  await page.getByTestId('scope-length').fill('10');
  await page.getByTestId('scope-draught').fill('1,8');
  await page.getByTestId('scope-aboard').fill(aboard);
}
const openTool = async (page: Page) => {
  await page.getByRole('button', { name: 'Outils', exact: true }).click();
  await page.getByRole('button', { name: 'Mouillage : chaîne et alarme' }).click();
  await expect(page.getByTestId('scope')).toBeVisible();
};

test.describe('how much chain, on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('the answer comes first, holds on one screen, and starts the watch with its circle', async ({ page }) => {
    await mockWeather(page, 21);
    await page.goto('./?c=48.39,-4.49,15');
    await openTool(page);
    // Enough for any tide the test may fall on
    await fillBoat(page, '200');
    await page.getByTestId('scope-depth').fill('12');
    await expect(page.getByTestId('scope-answer')).toHaveText(/^Mouillez \d+ m de chaîne$/);
    // Second visit: the boat is folded, everything to the button is on the screen
    await page.keyboard.press('Escape');
    await openTool(page);
    await expect(page.getByTestId('scope-answer')).toHaveText(/^Mouillez \d+ m de chaîne$/);
    const button = (await page.getByTestId('scope-watch').boundingBox())!;
    expect(button.y + button.height).toBeLessThanOrEqual(844);
    const axe = await new AxeBuilder({ page }).include('.scope').analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
    const chain = /\d+/.exec((await page.getByTestId('scope-answer').textContent())!)![0];
    const radius = await page.getByTestId('scope-radius').inputValue();
    await page.getByTestId('scope-watch').click();
    await expect(page.getByTestId('scope')).toBeHidden();
    await expect(page.getByTestId('anchor-line')).toContainText(`${chain} m filés, 12 m d’eau à`);
    await expect(page.getByTestId('anchor-status')).toContainText(`cercle de ${radius} m`);
    await expect(page.locator('.anchor-mark')).toBeVisible();
  });

  for (const [width, height] of [[390, 844], [844, 390], [320, 640]])
    test(`a boat that will touch reads it first, at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await mockWeather(page, 17);
      await page.goto('./?c=48.39,-4.49,15');
      await openTool(page);
      await fillBoat(page);
      // 20 cm over the draught: less than the error of the tide alone
      await page.getByTestId('scope-depth').fill('2');
      // « OK » on the keyboard of the phone: the warning comes into sight
      await page.keyboard.press('Enter');
      const warning = page.getByTestId('scope-aground');
      await expect(warning).toContainText(/Le bateau (peut toucher dès maintenant|touche dès (\S+ )?\d\d:\d\d)/);
      await expect(warning).toContainText(/cherchez au moins \d+,\d\sm au sondeur maintenant/);
      const top = async (id: string) => (await page.getByTestId(id).boundingBox())!.y;
      expect(await top('scope-aground')).toBeLessThan(await top('scope-answer'));
      // The title of the dialog stays over what scrolls
      await expect.poll(() => warning.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + 20, r.y + 8)) && r.bottom <= innerHeight; })).toBe(true);
      const size = (id: string) => page.getByTestId(id).evaluate((e) => parseFloat(getComputedStyle(e.querySelector('strong') ?? e).fontSize));
      expect(await size('scope-aground')).toBeGreaterThan(await size('scope-answer'));
      expect(await page.getByTestId('scope').evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/aground-${width}.png` });
      const axe = await new AxeBuilder({ page }).include('.scope').analyze();
      expect(axe.violations.map((v) => v.id)).toEqual([]);
    });

  test('chain too short says so, and nothing overflows at 320 px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await mockWeather(page, 35);
    await page.goto('./?c=48.39,-4.49,15');
    await openTool(page);
    await fillBoat(page, '25');
    await page.getByTestId('scope-depth').fill('6');
    await expect(page.getByTestId('scope-short')).toContainText('il manque');
    expect(await page.getByTestId('scope').evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
  });

  test('at 320 px every choice of the lists reads whole', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await mockWeather(page, 21);
    await page.goto('./?c=48.39,-4.49,15');
    await openTool(page);
    await openFold(page);
    for (const id of ['scope-sounder', 'scope-line']) {
      // The longest choice, its two paddings and the arrow of the system
      const short = await page.getByTestId(id).evaluate((s: HTMLSelectElement) => {
        const style = getComputedStyle(s);
        const pen = document.createElement('canvas').getContext('2d')!;
        pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const text = Math.max(...[...s.options].map((o) => pen.measureText(o.text).width));
        return text + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + 20 - s.clientWidth;
      });
      expect(short, id).toBeLessThanOrEqual(0);
    }
    await page.getByTestId('scope-sounder').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/scope-320.png' });
  });
});

test.describe('how much chain in the Mediterranean', () => {
  test.use({ geolocation: { latitude: 43.28, longitude: 5.3, accuracy: 8 } });
  test('the tide is called negligible from the model, and the circle can be seen before anchoring', async ({ page }) => {
    await mockWeather(page, 21, (h) => 0.1 * Math.sin(h / 2));
    await page.goto('./?c=43.28,5.3,13');
    await page.getByTestId('anchor-open').click();
    await fillBoat(page);
    await page.getByTestId('scope-depth').fill('6');
    await expect(page.getByTestId('scope-tide')).toContainText('Marée négligeable ici');
    // (6 + 0,2 + 1,2) x 5
    await expect(page.getByTestId('scope-answer')).toHaveText('Mouillez 37 m de chaîne');
    await page.getByTestId('scope-preview').click();
    await expect(page.locator('.anchor-mark__circle')).toBeVisible();
    await expect(page.getByTestId('anchor-drop')).toBeVisible();
  });
});

test.describe('a message above the buttons', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test('a lost position is said without moving « Mouiller ici » under the finger', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { fail: () => void };
      const g = Object.getPrototypeOf(navigator.geolocation) as Geolocation;
      g.watchPosition = (ok, ko) => {
        w.fail = () => ko?.({ code: 2 } as GeolocationPositionError);
        // A position already old: the loss is said at once
        setTimeout(() => ok({ timestamp: Date.now() - 60_000, coords: { latitude: 48.39, longitude: -4.49, accuracy: 8, speed: 0, heading: null } } as unknown as GeolocationPosition), 50);
        return 1;
      };
      g.getCurrentPosition = () => undefined;
      // Safari does not hold the scroll by itself as Chromium does
      document.addEventListener('DOMContentLoaded', () => document.head.append(Object.assign(document.createElement('style'), { textContent: '* { overflow-anchor: none !important }' })));
    });
    await page.goto('./?c=48.39,-4.49,15');
    await page.getByRole('button', { name: 'Outils', exact: true }).click();
    await page.getByRole('button', { name: 'Mouillage : chaîne et alarme' }).click();
    await page.getByTestId('scope-alarm-only').click();
    await expect(page.locator('.live__status')).toHaveText('Position active');
    const drop = page.getByTestId('anchor-drop');
    const before = (await drop.boundingBox())!.y;
    await page.evaluate(() => (window as unknown as { fail: () => void }).fail());
    await expect(page.locator('.live__error')).toContainText('Position indisponible');
    expect(Math.abs((await drop.boundingBox())!.y - before)).toBeLessThan(2);
  });
});

test('chain form on a phone: the fields stay under the finger while the figures are typed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockWeather(page, 21);
  await page.goto('./?c=48.39,-4.49,15');
  await page.getByRole('button', { name: 'Outils', exact: true }).click();
  await page.getByRole('button', { name: 'Mouillage : chaîne et alarme' }).click();
  await expect(page.getByTestId('scope-depth')).toBeVisible();
  // The night's forecast is there: what moves next is the typing
  await page.waitForTimeout(1500);
  const top = (name: string) => page.getByTestId(`scope-${name}`).evaluate((e) => Math.round(e.getBoundingClientRect().top));
  const moved: string[] = [];
  for (const [name, value] of [['depth', '6'], ['bow', '1.2'], ['length', '10'], ['draught', '1.8']] as const) {
    const field = page.getByTestId(`scope-${name}`);
    await field.click();
    const before = await top(name);
    await field.pressSequentially(value, { delay: 60 });
    await page.waitForTimeout(300);
    const after = await top(name);
    if (Math.abs(after - before) > 2) moved.push(`${name} ${before} > ${after}`);
  }
  expect(moved).toEqual([]);
  // The keyboard put away, the answer is in sight, clear of the title
  await page.waitForTimeout(800);
  await page.getByTestId('scope-draught').evaluate((e: HTMLElement) => e.blur());
  const answer = page.getByTestId('scope-answer');
  await expect(answer).toHaveText(/\d+ m/);
  await expect.poll(() => answer.evaluate((e) => {
    const b = e.getBoundingClientRect();
    return e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + 4));
  })).toBe(true);
});
