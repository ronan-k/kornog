/**
 * Writes src/layers/marks/names.json, the buoys, beacons and lights that have a name, from the files
 * of public/seamarks. Run after extract-seamarks.mjs: node scripts/build-mark-names.mjs
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Buoys, beacons and lights: rocks, wrecks and obstructions are not places to steer for. */
const KINDS = new Set(['N', 'S', 'E', 'W', 'p', 's', 'y', 'f', 'i', 'l']);

export function markNames(dir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .flatMap((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8')).marks)
    .filter(([kind, , , , name]) => KINDS.has(kind) && name)
    .map(([kind, lat, lon, , name]) => [name, kind, lat, lon]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const rows = markNames(new URL('../public/seamarks/', import.meta.url));
  writeFileSync(new URL('../src/layers/marks/names.json', import.meta.url), `${JSON.stringify(rows)}\n`);
  console.log(rows.length);
}
