/**
 * Writes src/data/tide-ports-more.ts from the Neaps tide database: French and Monaco gauges beyond
 * the 26 of tide-ports.ts.
 *
 *   mkdir /tmp/tides && cd /tmp/tides && npm install --ignore-scripts @neaps/tide-database@0.10.20260924
 *   node scripts/build-tide-ports.mjs /tmp/tides/node_modules/@neaps/tide-database
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(process.argv[2] ?? '');
const { version } = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'));
const { stations } = await import(pathToFileURL(`${root}/dist/node/index.js`));

const COUNTRIES = ['FR', 'MC', 'GP', 'MQ', 'GF', 'RE', 'YT', 'PF', 'NC', 'PM', 'BL', 'MF', 'WF', 'TF'];
/** Up the Gironde, the Loire and the Charente and Sèvre rivers, the flow of the river moves the level. */
const RIVER = /^(Ambes|Bassens|Bordeaux|Lamena|Le Marquis|Pauillac|Pauillac Trompeloup|Fort Medoc|Richard|Cordemais|Le Pellerin|Nantes .*|Paimboeuf|Rochefort|Pont-du-Brault)$/;
const NAMES = { 'Ajaccio Aspretto': 'Ajaccio', 'Herbaudiere': 'L’Herbaudière', 'Ile Rousse': 'L’Île-Rousse', 'Sete': 'Sète', 'Port Tudy': 'Port-Tudy', 'Degrad-des-Cannes': 'Dégrad-des-Cannes', 'Monaco Fontvieille': 'Monaco', 'Ile Royale': 'Île Royale', 'Ilet-la-Mere': 'Îlet la Mère', 'La Desirade': 'La Désirade', 'Pointe a Pitre': 'Pointe-à-Pitre', 'Chaleix Noumea': 'Chaleix (Nouméa)', 'Numbo Noumea': 'Numbo (Nouméa)', 'Dielette': 'Diélette', 'Mare': 'Maré', 'Ouvea': 'Ouvéa', 'Hienghene': 'Hienghène', 'Le Precheur': 'Le Prêcheur', 'Sainte Marie': 'Sainte-Marie', 'Ile Saint Paul': 'Île Saint-Paul', 'Ile Possession Crozet': 'Île de la Possession (Crozet)' };
const DECIMALS = 3;
/** Two records of the same gauge, or too close to tell apart. */
const SAME_KM = 3;

const km = (a, b) => Math.hypot((a.lat - b.lat) * 111.2, (a.lon - b.lon) * 111.2 * Math.cos((a.lat * Math.PI) / 180));
const verified = [...readFileSync(new URL('../src/data/tide-ports.ts', import.meta.url), 'utf8').matchAll(/lat: (-?[\d.]+), lon: (-?[\d.]+)/g)].map((m) => ({ lat: +m[1], lon: +m[2] }));
const known = new Set([...readFileSync(new URL('../src/data/tides.ts', import.meta.url), 'utf8').match(/const ARGUMENTS[^{]*\{([\s\S]*?)\n\};/)[1].matchAll(/^\s*'?(\w+)'?:/gm)].map((m) => m[1]));
const ALIASES = { LDA2: 'LAMBDA2', LAM2: 'LAMBDA2', EPS2: 'EP2' };

const years = (s) => (Date.parse(s.epoch?.end) - Date.parse(s.epoch?.start)) / 31_557_600_000 || 0;
const candidates = stations
  .filter((s) => s.type !== 'current' && COUNTRIES.includes(s.country_code) && s.chart_datum === 'LAT')
  .filter((s) => s.license?.commercial_use && s.license.type === 'cc-by-4.0' && s.disclaimers === 'No obvious issues')
  .filter((s) => !RIVER.test(s.name) && !(s.name === 'Tubuai' && s.longitude > -100) && years(s) >= 1)
  .filter((s) => Number.isFinite(s.datums?.MSL) && Number.isFinite(s.datums?.LAT))
  // French gauges (REFMAR) first, then the longest record
  .sort((a, b) => b.id.includes('refmar') - a.id.includes('refmar') || years(b) - years(a) || a.id.localeCompare(b.id));

const ports = [];
for (const s of candidates) {
  const p = { name: NAMES[s.name] ?? s.name.replace('Saint ', 'Saint-'), lat: s.latitude, lon: s.longitude };
  if ([...verified, ...ports].some((q) => km(p, q) < SAME_KM)) continue;
  const harmonics = s.harmonic_constituents
    .map((c) => ({ ...c, name: ALIASES[c.name] ?? c.name }))
    .filter((c) => known.has(c.name) && c.amplitude >= 0.002)
    .map((c) => `${c.name} ${Math.round(c.amplitude * 1000)} ${((Math.round(c.phase) % 360) + 360) % 360}`)
    .join(',');
  ports.push({ ...p, meanLevel: +(s.datums.MSL - s.datums.LAT).toFixed(2), harmonics });
}
ports.sort((a, b) => a.name.localeCompare(b.name, 'fr'));

const quote = (s) => `'${s.replaceAll("'", '’')}'`;
writeFileSync(
  new URL('../src/data/tide-ports-more.ts', import.meta.url),
  `/**
 * Written by scripts/build-tide-ports.mjs from @neaps/tide-database ${version}: do not edit by hand.
 *
 * Constants: TICON-4, Hart-Davis, Dettmering, Seitz (2025), SEANOE, https://doi.org/10.17882/109129,
 * licence CC BY 4.0, read from the Neaps tide database (https://github.com/openwatersio/tide-database).
 * Changes: gauges outside tide-ports.ts, terms under 2 mm dropped, amplitudes rounded to 1 mm and
 * phases to 1°.
 *
 * Unlike tide-ports.ts, the mean level is NOT the Shom's: it is the mean sea level above the lowest
 * astronomical tide as the database computes it, and no time or height was checked against a
 * published table. These ports serve to show a tide, never to work out a passage over a sill.
 */
import type { TidePort } from './tide-ports';

export const TIDE_PORTS_MORE: TidePort[] = [
${ports.map((p) => `  { name: ${quote(p.name)}, lat: ${+p.lat.toFixed(DECIMALS)}, lon: ${+p.lon.toFixed(DECIMALS)}, meanLevel: ${p.meanLevel}, minutes: 30, computed: true, harmonics: '${p.harmonics}' }`).join(',\n')}
];
`
);
console.log(ports.length, ports.map((p) => p.name).join(', '));
