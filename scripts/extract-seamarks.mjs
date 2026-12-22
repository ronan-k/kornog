/**
 * One-off extraction of the sea marks and charted dangers of OpenStreetMap (ODbL) into compact
 * static files, public/seamarks/, and their index, src/layers/marks/index.json. Run by hand, never by the app nor by the build:
 *
 *   node scripts/extract-seamarks.mjs --cache <scratch folder> [--endpoint <Overpass URL>]
 *
 * One request per area, one at a time, each answer kept in the cache folder: running it again asks
 * the server only for what is missing. Delete the cache to refresh the data.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cellFiles } from './seamarks-format.mjs';

/** south, west, north, east */
const AREAS = {
  channel: [48.0, -6.6, 51.3, 2.8],
  atlantic: [43.2, -5.6, 48.0, -0.6],
  mediterranean: [41.2, 2.9, 44.0, 9.8]
};
const TYPES = '^(rock|wreck|obstruction|(beacon|buoy)_(isolated_danger|cardinal|lateral|special_purpose|safe_water)|light_(major|minor|vessel|float))$';
const PAUSE_MS = 20_000;
const FIRST_RETRY_MS = 30_000;
const TRIES = 6;

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

async function ask(endpoint, box) {
  const query = `[out:json][timeout:180];nwr["seamark:type"~"${TYPES}"](${box.join(',')});out center tags;`;
  for (let i = 0, delay = FIRST_RETRY_MS; i < TRIES; i++, delay *= 2) {
    if (i) await wait(delay);
    const r = await fetch(endpoint, { method: 'POST', body: new URLSearchParams({ data: query }), headers: { 'User-Agent': 'seamark-extract/1.0' } }).catch((e) => ({ ok: false, status: e.message }));
    const text = r.ok ? await r.text() : '';
    // A server in trouble also answers 200, with an HTML page or a remark in place of the data
    if (text.startsWith('{') && !JSON.parse(text).remark) return text;
    console.log(`  busy (${r.status}), attempt ${i + 1} of ${TRIES}`);
  }
  throw new Error('the server stayed busy: run again later, what was read is kept');
}

async function main() {
  const cache = arg('cache', join(tmpdir(), 'kornog-seamarks'));
  const endpoint = arg('endpoint', 'https://overpass-api.de/api/interpreter');
  mkdirSync(cache, { recursive: true });
  const elements = new Map();
  let date = '';
  let asked = false;
  for (const [name, box] of Object.entries(AREAS)) {
    const file = join(cache, `${name}.json`);
    if (!existsSync(file)) {
      if (asked) await wait(PAUSE_MS);
      console.log(`${name}: asking ${new URL(endpoint).host}`);
      writeFileSync(file, await ask(endpoint, box));
      asked = true;
    }
    const answer = JSON.parse(readFileSync(file, 'utf8'));
    // The oldest reading dates the whole
    const read = answer.osm3s.timestamp_osm_base.slice(0, 10);
    if (!date || read < date) date = read;
    for (const e of answer.elements) elements.set(`${e.type}/${e.id}`, e);
    console.log(`${name}: ${answer.elements.length} objects`);
  }
  const out = fileURLToPath(new URL('../public/seamarks/', import.meta.url));
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const { files, index } = cellFiles([...elements.values()], date, Object.values(AREAS));
  let total = 0;
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(out, name), text);
    total += Buffer.byteLength(text);
  }
  writeFileSync(fileURLToPath(new URL('../src/layers/marks/index.json', import.meta.url)), `${JSON.stringify(index)}\n`);
  console.log(`${Object.keys(files).length} files, ${(total / 1000).toFixed(0)} kB, data of ${date}`);
}

await main();
