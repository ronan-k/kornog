// Headless screenshot helper for local checks: node scripts/shot.mjs <url> <out.png> [waitMs] [width] [height]
import { chromium } from '@playwright/test';
const [url, out, wait = '12000', w = '1280', h = '800'] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: +w, height: +h } });
page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) || m.text().startsWith('[z]')) console.log(`[${m.type()}]`, m.text().slice(0, 300)); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(url);
await page.waitForTimeout(+wait);
await page.screenshot({ path: out });
await browser.close();
