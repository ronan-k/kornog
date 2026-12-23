import { readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { expect, test, type Page } from './fixtures';
import { mockBasemap, mockForecast } from './mock-basemap';

// A new version is published while the app is on the phone. Whatever happens to the network then, the
// app starts without it, on one version or the other, and never reloads by itself.

const DIST = 'dist';
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const NAMES = readdirSync(join(DIST, 'assets'));

/** The built app under other file names for each version, as a publication gives; files of other versions are gone. */
class Site {
  version = 1;
  down = false;
  /** Files of the app that still get through. */
  left = Infinity;
  asked: string[] = [];
  private server: Server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url!, 'http://x').pathname).replace(/^\/$/, '/index.html');
    const asset = path.startsWith('/assets/');
    if (this.down || (asset && this.left-- <= 0)) return void req.socket.destroy();
    this.asked.push(path);
    const name = asset ? path.slice(8).replace(`v${this.version}-`, '') : '';
    if (asset && (!path.startsWith(`/assets/v${this.version}-`) || !NAMES.includes(name))) return void res.writeHead(404).end();
    let body: Buffer;
    try {
      body = readFileSync(join(DIST, asset ? `assets/${name}` : path));
    } catch {
      return void res.writeHead(404).end();
    }
    const text = /\.(html|js|mjs|css)$/.test(path) && path !== '/sw.js';
    const renamed = text ? NAMES.reduce((t, n) => t.replaceAll(n, `v${this.version}-${n}`), body.toString()) : path === '/sw.js' ? `${body}\n// ${this.version}` : body;
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'cache-control': 'max-age=600' }).end(renamed);
  });
  async open(): Promise<string> {
    await new Promise<void>((done) => this.server.listen(0, 'localhost', done));
    return `http://localhost:${(this.server.address() as AddressInfo).port}/`;
  }
  close() {
    this.server.closeAllConnections();
    this.server.close();
  }
}

let site: Site;
let url: string;
test.beforeEach(async ({ context }) => {
  await mockForecast(context);
  await mockBasemap(context);
  site = new Site();
  url = await site.open();
  await context.addInitScript(() => localStorage.setItem('kornog.home-question.v1', 'seen'));
});
test.afterEach(() => site.close());

const versionShown = (page: Page) => page.evaluate(() => Number(/assets\/v(\d+)-/.exec(document.querySelector<HTMLScriptElement>('script[src*="assets/"]')!.src)![1]));
const kept = (page: Page) =>
  page.evaluate(async () => {
    const urls = (await (await caches.open('kornog-shell-v2')).keys()).map((r) => r.url.slice(location.origin.length));
    return { pages: urls.filter((u) => /^\/(index\.html)?(\?|$)/.test(u)), files: urls.filter((u) => u.startsWith('/assets/')).map((u) => u.slice(8)).sort() };
  });
const all = (v: number) => NAMES.map((n) => `v${v}-${n}`).sort();
const started = (page: Page) => expect(page.getByRole('slider', { name: 'Heure de la prévision' })).toBeVisible();
async function firstVisit(page: Page) {
  await page.goto(url);
  await started(page);
  await expect.poll(async () => (await kept(page)).files, { timeout: 40_000 }).toEqual(all(1));
}
async function startsOffline(page: Page): Promise<number> {
  site.down = true;
  await page.reload();
  await started(page);
  const v = await versionShown(page);
  site.down = false;
  return v;
}

test('an update replaces the version before once it is whole, route workers and charts included', async ({ page }) => {
  await firstVisit(page);
  expect((await kept(page)).files.join(' ')).toMatch(/isochrone\.worker.*water\.worker/);
  let loads = 0;
  page.on('load', () => loads++);
  for (const v of [2, 3]) {
    site.version = v;
    loads = 0;
    await page.goto(`${url}?c=48,-4,${v + 6}`);
    await started(page);
    expect(await versionShown(page)).toBe(v);
    await expect.poll(async () => (await kept(page)).files, { timeout: 40_000 }).toEqual(all(v));
    expect((await kept(page)).pages).toEqual(['/index.html']);
    // Offered, never taken by itself
    expect(loads).toBe(1);
    expect(await startsOffline(page)).toBe(v);
  }
});

test('an update cut at any file leaves an app that starts', async ({ page }) => {
  test.setTimeout(240_000);
  await firstVisit(page);
  for (const left of [0, 1, 4, 9, NAMES.length - 1]) {
    site.version++;
    site.left = left;
    await page.goto(url);
    // The time the worker takes to go for the rest
    await page.waitForTimeout(6000);
    expect(await startsOffline(page), `cut after ${left} files`).toBe(1);
  }
  site.left = Infinity;
  await page.goto(url);
  await expect.poll(async () => (await kept(page)).files, { timeout: 40_000 }).toEqual(all(site.version));
  expect(await startsOffline(page)).toBe(site.version);
});

test('a tab of the version before keeps its files while it is open', async ({ page, context }) => {
  await firstVisit(page);
  site.version = 2;
  const other = await context.newPage();
  await other.goto(url);
  await expect.poll(async () => (await kept(other)).files, { timeout: 40_000 }).toEqual([...all(1), ...all(2)]);
  const chart = NAMES.find((n) => /^uplot-capped-.*\.js$/.test(n))!;
  expect(await page.evaluate((f) => fetch(f).then((r) => r.status), `./assets/v1-${chart}`)).toBe(200);
  await page.close();
  await other.reload();
  await expect.poll(async () => (await kept(other)).files, { timeout: 40_000 }).toEqual(all(2));
});
