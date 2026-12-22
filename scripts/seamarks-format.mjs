/**
 * OpenStreetMap seamark objects turned into the app's own files: one per degree of latitude and
 * longitude, one row per mark, read back by src/layers/marks/marks.ts.
 */

/** Kind of mark, by its one-letter code in the files. The same table is in marks.ts. */
const CODES = { rock: 'r', wreck: 'w', obstruction: 'o', isolated: 'i', north: 'N', south: 'S', east: 'E', west: 'W', port: 'p', starboard: 's', special: 'y', safe: 'f', light: 'l' };
/** From this depth on, no yacht touches a wreck, metres. */
const DEEP_M = 20;
/** A light this close to a mark is the light of that mark, metres. */
const SAME_PLACE_M = 20;

const LATERAL = { port: 'port', starboard: 'starboard', preferred_channel_port: 'port', preferred_channel_starboard: 'starboard' };
const OUT_OF_REACH = /^(non-dangerous|distributed_remains|debris|wellhead|diffuser)$/;
const NEAR_SURFACE = /^(awash|covers|dry|part-submerged)$/;
const COLOURS = { white: 'W', red: 'R', green: 'G', yellow: 'Y', blue: 'Bu', orange: 'Or', violet: 'Vi', amber: 'Y' };

function lightText(tags) {
  const lights = [];
  for (const prefix of ['seamark:light:', ...Array.from({ length: 20 }, (_, i) => `seamark:light:${i + 1}:`)]) {
    const of = (key) => tags[prefix + key];
    if (of('character') || of('colour')) lights.push({ character: of('character'), group: of('group'), colour: of('colour'), period: of('period'), range: of('range') });
  }
  const first = lights.find((l) => l.character);
  if (!first) return '';
  const colours = [...new Set(lights.flatMap((l) => (l.colour ?? '').split(';')).map((c) => COLOURS[c]).filter(Boolean))].join('');
  const range = Math.max(0, ...lights.map((l) => parseFloat(l.range) || 0));
  const group = first.group && first.group !== '1' ? `(${first.group})` : '';
  // White alone is not written, as on charts
  const colour = colours === 'W' ? '' : colours;
  const head = first.character + group + (colour && !group ? '.' : '') + colour;
  return [head, first.period ? `${first.period}s` : '', range ? `${range}M` : ''].filter(Boolean).join(' ');
}

function kindOf(tags) {
  const type = tags['seamark:type'];
  const of = (key) => tags[`seamark:${type}:${key}`];
  if (/^light_/.test(type)) return 'light';
  if (type === 'rock' || type === 'wreck' || type === 'obstruction') {
    const depth = parseFloat(tags['seamark:' + type + ':depth'] ?? tags['seamark:depth'] ?? tags.depth);
    if (NEAR_SURFACE.test(of('water_level') ?? '')) return type;
    return OUT_OF_REACH.test(of('category') ?? '') || depth >= DEEP_M ? null : type;
  }
  if (of('system') === 'cevni') return null;
  const family = /^(?:buoy|beacon)_(.+)$/.exec(type)?.[1];
  if (family === 'cardinal') return /^(north|south|east|west)$/.test(of('category') ?? '') ? of('category') : null;
  if (family === 'lateral') return LATERAL[of('category')] ?? null;
  return { isolated_danger: 'isolated', special_purpose: 'special', safe_water: 'safe' }[family] ?? null;
}

const round = (v) => Math.round(v * 1e5) / 1e5;

/** The mark an object describes, or null when it is not one the app needs. */
export function markOf(e) {
  const tags = e.tags ?? {};
  const place = e.lat === undefined ? e.center : e;
  const kind = kindOf(tags);
  if (!place || !kind) return null;
  const danger = kind === 'rock' || kind === 'wreck' || kind === 'obstruction';
  const type = tags['seamark:type'];
  return {
    kind,
    lat: round(place.lat),
    lon: round(place.lon),
    floating: /^buoy_|^light_(vessel|float)$/.test(type),
    name: (tags['seamark:name'] ?? tags.name ?? '').trim(),
    info: danger ? (tags[`seamark:${type}:water_level`] ?? '') : lightText(tags)
  };
}

const metres = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180)) * 111_200;

function mergeLights(marks) {
  const lights = marks.filter((m) => m.kind === 'light');
  const others = marks.filter((m) => m.kind !== 'light');
  const alone = lights.filter((l) => {
    const holder = others.find((m) => !CODES[m.kind].match(/[rwo]/) && metres(l, m) <= SAME_PLACE_M);
    if (!holder) return true;
    holder.info ||= l.info;
    holder.name ||= l.name;
    return false;
  });
  return [...others, ...alone];
}

function row(m) {
  const r = [CODES[m.kind], Math.round(m.lat * 1e5), Math.round(m.lon * 1e5), m.floating ? 1 : 0, m.name, m.info];
  while (r[r.length - 1] === '' || r[r.length - 1] === 0) r.pop();
  return r;
}

/** Every file by name, and the index the app is built with. */
export function cellFiles(elements, date, areas) {
  const cells = new Map();
  for (const e of elements) {
    const m = markOf(e);
    if (!m) continue;
    const key = `${Math.floor(m.lat)}_${Math.floor(m.lon)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(m);
  }
  const files = {};
  for (const [key, marks] of cells) {
    const rows = mergeLights(marks)
      .sort((a, b) => a.lat - b.lat || a.lon - b.lon)
      .map((m) => JSON.stringify(row(m)));
    files[`${key}.json`] = `{"source":"© OpenStreetMap contributors, ODbL","date":"${date}","marks":[\n${rows.join(',\n')}\n]}\n`;
  }
  return { files, index: { date, areas, cells: [...cells.keys()].sort() } };
}
