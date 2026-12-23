/**
 * « When can I pass? »: the hours when a boat clears a sill, or floats off a drying berth, whose
 * height above chart datum the sailor has read in the pilot book. Nothing here guesses a height.
 * Every edge comes cautious first: the time that holds even if the tide is off by its stated errors.
 */
import { L, LOCALE } from '../i18n';
import { formatValue, type UnitPrefs } from '../data/units';
import { enclosedWater, nearestPort, tidalLevel } from '../data/tides';
import type { TidePort } from '../data/tide-ports';
import { parseStoredObject, safeStorage, type KeyValueStorage } from '../state/storage';

export interface SillSettings {
  /** Metres. */
  draught: number;
  /** Water wanted under the keel, metres. */
  margin: number;
  /** Height of the sill or of the berth above chart datum, metres; negative when it never dries. */
  sill: number;
}

export interface TideErrors {
  heightM: number;
  minutes: number;
}

export interface SillEdge {
  /** The cautious time, unix seconds. */
  safe: number;
  /** When the computed tide crosses the height needed; null when it cannot be told. */
  expected: number | null;
  /** Minutes between the two. */
  minutes: number | null;
  /** The window goes on beyond the period asked for. */
  clipped: boolean;
}

export interface SillWindow {
  open: SillEdge;
  close: SillEdge;
}

export interface SillPassages {
  /** « doubtful »: the computed tide comes close, but no time is safe. */
  status: 'windows' | 'always' | 'never' | 'doubtful';
  from: number;
  to: number;
  /** Height of water needed above chart datum, metres. */
  threshold: number;
  windows: SillWindow[];
  /** Spans where the water may be enough, without any safe time in them. */
  doubtful: { from: number; to: number }[];
  /** Highest and lowest computed levels of the period, above chart datum. */
  highest: number;
  lowest: number;
  errors: TideErrors;
  port?: { name: string; km: number };
}

export type SillResult = SillPassages | { status: 'refused'; reason: 'far' | 'enclosed' | 'settings'; why: string };

const HOUR = 3600;
const STEP = 300;
/** Beyond the period, so that an edge near its start or end still has its computed time. */
const PAD = 12 * HOUR;

interface Span {
  from: number;
  to: number;
}

/** The spans of [from, to] where `ok` holds, edges to the second. */
function spans(ok: (t: number) => boolean, from: number, to: number): Span[] {
  const crossing = (a: number, b: number) => {
    const before = ok(a);
    while (b - a > 1) {
      const m = Math.floor((a + b) / 2);
      if (ok(m) === before) a = m;
      else b = m;
    }
    return before ? a : b;
  };
  const out: Span[] = [];
  let start = ok(from) ? from : null;
  let last = from;
  while (last < to) {
    const t = Math.min(to, last + STEP);
    const now = ok(t);
    if (now && start === null) start = crossing(last, t);
    else if (!now && start !== null) {
      out.push({ from: start, to: crossing(last, t) });
      start = null;
    }
    last = t;
  }
  if (start !== null) out.push({ from: start, to });
  return out;
}

const overlaps = (s: Span, from: number, to: number) => s.to > from && s.from < to;

/**
 * The passages over a height of water, for any tide: `level(t)` in metres above chart datum.
 * A time is safe when the level stays high enough even lowered by the height error and shifted by
 * the time error, either way.
 */
export function sillPassages(level: (t: number) => number, threshold: number, from: number, to: number, errors: TideErrors): SillPassages {
  const shift = errors.minutes * 60;
  const around = (t: number) => (shift ? [level(t - shift), level(t), level(t + shift)] : [level(t)]);
  const lo = from - PAD;
  const hi = to + PAD;
  const safe = spans((t) => Math.min(...around(t)) - errors.heightM >= threshold, lo, hi)
    // Whole minutes, taken inwards
    .map((s) => ({ from: Math.ceil(s.from / 60) * 60, to: Math.floor(s.to / 60) * 60 }))
    .filter((s) => s.to > s.from);
  const computed = spans((t) => level(t) >= threshold, lo, hi);
  const maybe = spans((t) => Math.max(...around(t)) + errors.heightM >= threshold, lo, hi);

  const host = (s: Span) => computed.find((c) => c.from <= s.from && c.to >= s.to);
  const edge = (at: number, crossed: number | null): SillEdge => {
    const expected = crossed === null ? null : Math.round(crossed / 60) * 60;
    return { safe: at, expected, minutes: expected === null ? null : Math.abs(at - expected) / 60, clipped: false };
  };
  const cut = (at: number): SillEdge => ({ safe: at, expected: null, minutes: null, clipped: true });
  const windows: SillWindow[] = [];
  safe.forEach((s, i) => {
    if (!overlaps(s, from, to)) return;
    const c = host(s);
    // A double high water may give two safe spans in one computed span: the inner edges have no computed time
    const openTime = c && !(i > 0 && host(safe[i - 1]) === c) && c.from > lo ? c.from : null;
    const closeTime = c && !(i + 1 < safe.length && host(safe[i + 1]) === c) && c.to < hi ? c.to : null;
    windows.push({
      open: s.from <= from ? cut(from) : edge(s.from, openTime),
      close: s.to >= to ? cut(to) : edge(s.to, closeTime)
    });
  });

  const doubtful = maybe
    .filter((m) => overlaps(m, from, to) && !safe.some((s) => overlaps(s, m.from, m.to)))
    .map((m) => ({ from: Math.max(from, m.from), to: Math.min(to, m.to) }));

  let highest = -Infinity;
  let lowest = Infinity;
  for (let t = from; t <= to; t += STEP) {
    const h = level(t);
    highest = Math.max(highest, h);
    lowest = Math.min(lowest, h);
  }
  const always = windows.length === 1 && windows[0].open.clipped && windows[0].close.clipped;
  const status = always ? 'always' : windows.length ? 'windows' : doubtful.length ? 'doubtful' : 'never';
  return { status, from, to, threshold, windows, doubtful, highest, lowest, errors };
}

/** From this distance the tide of the gauge is only lent to the place. */
const NEIGHBOUR_KM = 3;
/** The longest period computed at once. */
const MAX_PERIOD = 16 * 24 * HOUR;

/** The errors the tide tab states for a port tide read `km` away (tideNotes in panels/tide-view). */
export function portErrors(port: TidePort, km: number): TideErrors {
  if (km < NEIGHBOUR_KM) return { heightM: 0.3, minutes: port.minutes };
  return { heightM: (Math.ceil((30 + 2 * km) / 10) * 10) / 100, minutes: Math.ceil((port.minutes + km) / 5) * 5 };
}

const inRange = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const sensible = (s: SillSettings) => inRange(s.draught, 0.05, 10) && inRange(s.margin, 0, 5) && inRange(s.sill, -10, 20);

/** The passages at a place, from the tide of a nearby French port; refused where there is none. */
export function sillAt(lat: number, lon: number, settings: SillSettings, from: number, to: number): SillResult {
  if (!sensible(settings) || !(to > from)) return { status: 'refused', reason: 'settings', why: L('Indiquez le tirant d’eau, la marge et la hauteur du seuil lue sur la carte ou dans le guide.', 'Give the draught, the margin and the height of the sill read on the chart or in the pilot book.') };
  const enclosed = enclosedWater(lat, lon);
  if (enclosed) return { status: 'refused', reason: 'enclosed', why: enclosed };
  const near = nearestPort(lat, lon);
  if (!near) return { status: 'refused', reason: 'far', why: L('Aucun port de marée connu à moins de 15 km : pas d’horaire de passage ici.', 'No known tide port within 15 km: no passage times here.') };
  const { port, km } = near;
  const threshold = settings.sill + settings.draught + settings.margin;
  const level = (t: number) => tidalLevel(port, t) + port.meanLevel;
  const out = sillPassages(level, threshold, from, Math.min(to, from + MAX_PERIOD), portErrors(port, km));
  return { ...out, port: { name: port.name.replace(/ \(.*/, ''), km } };
}

// ---------------------------------------------------------------------------------------------
// Words

export interface SillFormat {
  units: UnitPrefs;
  /** The place's time zone. */
  zone: string;
}

export function sillSentence(r: SillResult, f: SillFormat): string {
  if (r.status === 'refused') return r.why;
  const clock = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: f.zone });
  const at = (t: number) => clock.format(t * 1000);
  const m = (v: number) => formatValue(v, 'waveHeight', f.units);
  const need = L(`${m(r.threshold)} d’eau au-dessus du zéro des cartes`, `${m(r.threshold)} of water above chart datum`);

  const one = ({ open, close }: SillWindow): string => {
    const start = open.clipped ? L('dès le début de la période', 'from the start of the period') : L(`de ${at(open.safe)}`, `from ${at(open.safe)}`);
    const end = close.clipped ? L('jusqu’à la fin de la période', 'to the end of the period') : L(`à ${at(close.safe)}`, `to ${at(close.safe)}`);
    const computed = [
      open.expected === null ? '' : L(`ouverture ${at(open.expected)} (${open.minutes} min avant)`, `opens ${at(open.expected)} (${open.minutes} min earlier)`),
      close.expected === null ? '' : L(`fermeture ${at(close.expected)} (${close.minutes} min après)`, `closes ${at(close.expected)} (${close.minutes} min later)`)
    ].filter(Boolean);
    return `${L('Passage', 'Passage')} ${start} ${end}.${computed.length ? L(` Marée calculée : ${computed.join(', ')}.`, ` Computed tide: ${computed.join(', ')}.`) : ''}`;
  };
  const doubt = (d: { from: number; to: number }) =>
    L(`Incertain de ${at(d.from)} à ${at(d.to)} : l’eau arrive trop près de la hauteur voulue pour compter sur un passage.`, `Uncertain from ${at(d.from)} to ${at(d.to)}: the water comes too close to the height needed to count on a passage.`);

  const parts: string[] = [];
  if (r.status === 'never') parts.push(L(`Jamais sur la période : il faut ${need}, la marée calculée monte à ${m(r.highest)} au plus.`, `Never in this period: it takes ${need}, the computed tide rises to ${m(r.highest)} at most.`));
  else if (r.status === 'always') parts.push(L(`Toujours sur la période : la marée calculée ne descend pas sous ${m(r.lowest)}, il faut ${need}.`, `Always in this period: the computed tide does not fall below ${m(r.lowest)}, it takes ${need}.`));
  else {
    parts.push(...r.windows.map(one), ...r.doubtful.map(doubt));
  }
  const source = r.port ? L(`Marée calculée à ${r.port.name}`, `Tide calculated at ${r.port.name}`) : L('Marée calculée', 'Calculated tide');
  const cm = Math.round(r.errors.heightM * 100);
  parts.push(
    L(
      `${source}, à ${cm} cm et ${r.errors.minutes} min près, sans l’effet du vent ni de la pression. L’annuaire des marées du Shom fait foi.`,
      `${source}, to within ${cm} cm and ${r.errors.minutes} min, without the effect of wind or pressure. Rely on the official Shom tide tables.`
    )
  );
  return parts.join(' ');
}

// ---------------------------------------------------------------------------------------------
// Settings kept for each place

const KEY = 'kornog.sill.v1';
const MAX_PLACES = 50;

type Kept = SillSettings & { k: string };

/** Two places within about 10 m are the same sill. */
const placeKey = (lat: number, lon: number) => `${lat.toFixed(4)},${lon.toFixed(4)}`;

function readPlaces(storage: KeyValueStorage | undefined): Kept[] {
  try {
    const raw = parseStoredObject(storage?.getItem(KEY)).places;
    return Array.isArray(raw) ? (raw as (Kept | null)[]).filter((p): p is Kept => !!p && typeof p.k === 'string' && sensible(p)) : [];
  } catch {
    return [];
  }
}

function write(storage: KeyValueStorage | undefined, places: Kept[]) {
  try {
    storage?.setItem(KEY, JSON.stringify({ v: 1, places }));
  } catch {
    // full or private storage: the sailor types the height again
  }
}

export function loadSill(lat: number, lon: number, storage: KeyValueStorage | undefined = safeStorage()): SillSettings | null {
  const p = readPlaces(storage).find((x) => x.k === placeKey(lat, lon));
  return p ? { draught: p.draught, margin: p.margin, sill: p.sill } : null;
}

/** A port keeps one sill within this distance: a route rarely ends on the very spot where it was typed. */
const SAME_PORT_KM = 1;

/** The sill typed closest to a place, within the same port. */
export function sillNear(lat: number, lon: number, storage: KeyValueStorage | undefined = safeStorage()): (SillSettings & { lat: number; lon: number }) | null {
  let best: (SillSettings & { lat: number; lon: number }) | null = null;
  let bestKm = SAME_PORT_KM;
  for (const { k, draught, margin, sill } of readPlaces(storage)) {
    const [la, lo] = k.split(',').map(Number);
    const km = Math.hypot((la - lat) * 111.2, (lo - lon) * 111.2 * Math.cos((lat * Math.PI) / 180));
    if (km <= bestKm) {
      best = { lat: la, lon: lo, draught, margin, sill };
      bestKm = km;
    }
  }
  return best;
}

export function saveSill(lat: number, lon: number, s: SillSettings, storage: KeyValueStorage | undefined = safeStorage()): void {
  if (!sensible(s)) return;
  const k = placeKey(lat, lon);
  write(storage, [{ k, draught: s.draught, margin: s.margin, sill: s.sill }, ...readPlaces(storage).filter((p) => p.k !== k)].slice(0, MAX_PLACES));
}

export function removeSill(lat: number, lon: number, storage: KeyValueStorage | undefined = safeStorage()): void {
  const k = placeKey(lat, lon);
  write(storage, readPlaces(storage).filter((p) => p.k !== k));
}
