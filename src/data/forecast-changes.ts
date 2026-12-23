/**
 * « What changed since I last looked »: a small dated copy of the forecast seen for a place, kept on
 * the device, and its comparison with a newer one over the hours still to come. Only the same model
 * for the same hour is compared, and a missing value is never compared nor read as zero. « Stable »
 * says that the forecast moved little, not that it is right.
 */
import { L, LOCALE } from '../i18n';
import { parseStoredObject, safeStorage, type KeyValueStorage } from '../state/storage';
import { classifyHour, samplesFromResponses, type Factor, type WindowLimits } from '../panels/window';
import { compass, formatValue, KN_PER_MS, type UnitPrefs } from './units';

export interface SeenHour {
  /** Start of the hour, unix seconds. */
  t: number;
  /** m/s, degrees (where it comes from), m, mm/h. */
  wind: number | null;
  gust: number | null;
  dir: number | null;
  wave: number | null;
  rain: number | null;
  day: boolean | null;
  model: string;
  /** Start of the model run, unix seconds; null when unknown. */
  run: number | null;
  waveModel: string;
  waveRun: number | null;
}

export interface ForecastSnapshot {
  lat: number;
  lon: number;
  /** When this forecast was fetched (not when it was shown), unix seconds. */
  seenAt: number;
  hours: SeenHour[];
}

export type Quantity = 'wind' | 'gust' | 'wave' | 'dir';

export type ForecastChange =
  | { quantity: 'wind' | 'gust' | 'wave' | 'direction'; at: number; before: number; after: number }
  /** The first lasting wind shift: its hour before and now (null: none), and where the wind then comes from. */
  | { quantity: 'shift'; before: number | null; after: number | null; to: number };

export interface KeptCheck {
  start: number;
  end: number;
  state: 'holds' | 'tight' | 'broken' | 'unknown' | 'past';
  /** Limits crossed (broken) or approached (tight). */
  blockers: Factor[];
  /** First hour that breaks, or comes close to, a limit. */
  at: number | null;
  /** Whether the earlier forecast kept it within the limits; null when it cannot be told. */
  wasOk: boolean | null;
}

export interface ForecastComparison {
  status: 'first' | 'older' | 'other-model' | 'same-run' | 'nothing-common' | 'stable' | 'changed';
  /** When the earlier forecast was fetched; null the first time. */
  since: number | null;
  /** Hours compared. */
  compared: number;
  changes: ForecastChange[];
  /** Hours to come left out because another model gives them now. */
  otherModelHours: number;
  /** Quantities that no hour allowed to compare. */
  notCompared: Quantity[];
  kept: KeptCheck | null;
}

const HOUR = 3600;

/*
 * Under these a change is not worth telling: it is within what two runs, or a model and the water,
 * differ by every day, and telling it would teach the sailor to skip the message. A limit of the
 * sailor's own that is crossed is told whatever the size of the change.
 */
/** Mean wind: 5 kt, about one Beaufort force and one change of sail. */
export const WIND_STEP = 5 / KN_PER_MS;
/** Gusts are noisier than the mean: 7 kt. */
export const GUST_STEP = 7 / KN_PER_MS;
/** Sea: 0.5 m, above the usual error of a wave model near the coast. */
export const WAVE_STEP = 0.5;
/** Direction: 45°, about one point of sail. */
export const DIR_STEP = 45;
/** A shift that moves by less than 2 h has not really moved. */
const SHIFT_STEP = 2 * HOUR;
/** Under 8 kt a change of direction changes little; under 5 kt it means nothing. */
const DIR_WIND = 8 / KN_PER_MS;
const LIGHT = 5 / KN_PER_MS;

const known = (v: number | null): v is number => typeof v === 'number' && Number.isFinite(v);
const angle = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

interface Pair {
  t: number;
  a: SeenHour;
  b: SeenHour;
  /** The same model gives the wind, and the sea, in both. */
  air: boolean;
  sea: boolean;
}

const value = (p: Pair, q: Quantity): [number, number] | null => {
  if (!(q === 'wave' ? p.sea : p.air)) return null;
  const a = p.a[q];
  const b = p.b[q];
  return known(a) && known(b) ? [a, b] : null;
};

type Found = { at: number; before: number; after: number };

/** The largest of the differences that reach `step` for `hours` hours in a row. */
function largest(pairs: Pair[], q: Quantity, step: number, hours: number, diff: (a: number, b: number, p: Pair) => number): Found | null {
  let best: (Found & { d: number }) | null = null;
  let streak: (Found & { d: number })[] = [];
  for (const p of pairs) {
    const v = value(p, q);
    const d = v ? diff(v[0], v[1], p) : 0;
    if (!v || d < step - 1e-9) {
      streak = [];
      continue;
    }
    if (streak.length && p.t !== streak[streak.length - 1].at + HOUR) streak = [];
    streak.push({ at: p.t, before: v[0], after: v[1], d });
    if (streak.length < hours) continue;
    for (const x of streak) if (!best || x.d > best.d) best = x;
  }
  return best && { at: best.at, before: best.before, after: best.after };
}

/** First hour from which the wind stays 45° or more away from where it first came from. */
function firstShift(hours: SeenHour[]): { at: number; to: number } | null {
  const blowing = hours.filter((x) => known(x.dir) && known(x.wind) && x.wind >= LIGHT);
  if (!blowing.length) return null;
  const from = blowing[0].dir as number;
  const away = (x: SeenHour | undefined) => !!x && angle(x.dir as number, from) >= DIR_STEP;
  const i = blowing.findIndex((x, k) => away(x) && away(blowing[k + 1]));
  return i < 0 ? null : { at: blowing[i].t, to: blowing[i].dir as number };
}

function changesOf(pairs: Pair[]): ForecastChange[] {
  const out: ForecastChange[] = [];
  const abs = (a: number, b: number) => Math.abs(b - a);
  const wind = largest(pairs, 'wind', WIND_STEP, 2, abs);
  const gust = largest(pairs, 'gust', GUST_STEP, 1, abs);
  const wave = largest(pairs, 'wave', WAVE_STEP, 2, abs);
  if (wind) out.push({ quantity: 'wind', ...wind });
  if (gust) out.push({ quantity: 'gust', ...gust });
  if (wave) out.push({ quantity: 'wave', ...wave });

  // Both series are read on the same hours, so that a longer forecast does not invent a shift
  const air = pairs.filter((p) => value(p, 'dir') && value(p, 'wind'));
  const before = firstShift(air.map((p) => p.a));
  const after = firstShift(air.map((p) => p.b));
  if ((before || after) && (!before || !after || Math.abs(after.at - before.at) >= SHIFT_STEP)) {
    out.push({ quantity: 'shift', before: before?.at ?? null, after: after?.at ?? null, to: (after ?? before)!.to });
  } else {
    const dir = largest(air, 'dir', DIR_STEP, 2, (a, b, p) => (Math.max(p.a.wind as number, p.b.wind as number) >= DIR_WIND ? angle(a, b) : 0));
    if (dir) out.push({ quantity: 'direction', ...dir });
  }
  return out;
}

function checkKept(prev: ForecastSnapshot | null, next: ForecastSnapshot, kept: { start: number; end: number }, limits: WindowLimits, now: number): KeptCheck {
  const times: number[] = [];
  for (let t = kept.start; t < kept.end; t += HOUR) if (t + HOUR > now) times.push(t);
  const judge = (s: ForecastSnapshot | null) => {
    const at = new Map(s?.hours.map((x) => [x.t, x]));
    let missing = false;
    const broken: { t: number; f: Factor[] }[] = [];
    const tight: { t: number; f: Factor[] }[] = [];
    for (const t of times) {
      const x = at.get(t);
      if (!x) {
        missing = true;
        continue;
      }
      const v = classifyHour(x, limits);
      const crossed = v.blockers.filter((f) => f !== 'missing');
      if (v.blockers.includes('missing')) missing = true;
      if (crossed.length) broken.push({ t, f: crossed });
      else if (v.status === 'marginal') tight.push({ t, f: [v.limiting!] });
    }
    const state: KeptCheck['state'] = !times.length ? 'past' : broken.length ? 'broken' : missing ? 'unknown' : tight.length ? 'tight' : 'holds';
    const list = state === 'broken' ? broken : state === 'tight' ? tight : [];
    return { state, blockers: [...new Set(list.flatMap((x) => x.f))], at: list[0]?.t ?? null };
  };
  const before = judge(prev).state;
  const wasOk = before === 'holds' || before === 'tight' ? true : before === 'broken' ? false : null;
  return { start: kept.start, end: kept.end, ...judge(next), wasOk };
}

/**
 * `prev` is what was remembered, `next` the forecast just fetched. With `kept` and `limits`, the
 * window is judged on `next`, whatever the models: it is what is forecast now.
 */
export function compareForecasts(
  prev: ForecastSnapshot | null,
  next: ForecastSnapshot,
  opts: { now: number; kept?: { start: number; end: number }; limits?: WindowLimits }
): ForecastComparison {
  const kept = opts.kept && opts.limits ? checkKept(prev, next, opts.kept, opts.limits, opts.now) : null;
  const out: ForecastComparison = { status: 'first', since: prev?.seenAt ?? null, compared: 0, changes: [], otherModelHours: 0, notCompared: [], kept };
  if (!prev) return out;
  if (next.seenAt < prev.seenAt) return { ...out, status: 'older', kept: kept && { ...kept, wasOk: null } };

  const earlier = new Map(prev.hours.map((x) => [x.t, x]));
  const all: Pair[] = [];
  for (const b of next.hours) {
    const a = earlier.get(b.t);
    if (a && b.t + HOUR > opts.now) all.push({ t: b.t, a, b, air: a.model === b.model, sea: a.waveModel === b.waveModel });
  }
  all.sort((x, y) => x.t - y.t);
  out.otherModelHours = all.filter((p) => !p.air).length;
  const quantities: Quantity[] = ['wind', 'gust', 'dir', 'wave'];
  const usable = all.filter((p) => quantities.some((q) => value(p, q)));
  out.compared = usable.length;
  out.notCompared = quantities.filter((q) => !usable.some((p) => value(p, q)));
  if (!usable.length) return { ...out, status: all.length && all.every((p) => !p.air) ? 'other-model' : 'nothing-common' };

  const same = (a: number | null, b: number | null) => a !== null && a === b;
  if (usable.every((p) => p.air && same(p.a.run, p.b.run) && (!value(p, 'wave') || same(p.a.waveRun, p.b.waveRun)))) return { ...out, status: 'same-run' };

  out.changes = changesOf(usable);
  const flipped = kept?.wasOk === true ? kept.state === 'broken' : kept?.wasOk === false && (kept.state === 'holds' || kept.state === 'tight');
  return { ...out, status: out.changes.length || flipped ? 'changed' : 'stable' };
}

// ---------------------------------------------------------------------------------------------
// Words

export interface ChangeFormat {
  units: UnitPrefs;
  /** The place's time zone. */
  zone: string;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function comparisonSentence(c: ForecastComparison, f: ChangeFormat): string {
  const clock = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: f.zone });
  const at = (t: number) => clock.format(t * 1000);
  const speed = (v: number) => formatValue(v, 'speed', f.units);
  const height = (v: number) => formatValue(v, 'waveHeight', f.units);

  const change = (x: ForecastChange): string => {
    if (x.quantity === 'shift') {
      const to = compass(x.to);
      if (x.before === null) return L(`nouvelle bascule au ${to} vers ${at(x.after!)}`, `new wind shift to ${to} around ${at(x.after!)}`);
      if (x.after === null) return L(`la bascule au ${to} prévue ${at(x.before)} n’y est plus`, `the shift to ${to} expected ${at(x.before)} is gone`);
      return L(`la bascule au ${to} passe de ${at(x.before)} à ${at(x.after)}`, `the shift to ${to} moves from ${at(x.before)} to ${at(x.after)}`);
    }
    if (x.quantity === 'direction') return `${L('direction', 'direction')} ${compass(x.before)} → ${compass(x.after)} ${at(x.at)}`;
    const more = x.after > x.before;
    const show = x.quantity === 'wave' ? height : speed;
    const what = {
      wind: L(`vent moyen ${more ? 'plus fort' : 'plus faible'}`, `mean wind ${more ? 'stronger' : 'lighter'}`),
      gust: L(`rafales ${more ? 'plus fortes' : 'plus faibles'}`, `gusts ${more ? 'stronger' : 'weaker'}`),
      wave: L(`mer ${more ? 'plus forte' : 'moins forte'}`, `sea ${more ? 'higher' : 'lower'}`)
    }[x.quantity];
    return `${what} ${at(x.at)} (${show(x.before)} → ${show(x.after)})`;
  };

  const parts: string[] = [];
  const since = c.since === null ? '' : at(c.since);
  if (c.status === 'first') parts.push(L('Première prévision vue pour ce lieu : rien à comparer.', 'First forecast seen for this place: nothing to compare.'));
  if (c.status === 'older') parts.push(L('Cette prévision est plus ancienne que la dernière vue : pas de comparaison.', 'This forecast is older than the last one seen: no comparison.'));
  if (c.status === 'other-model') parts.push(L(`Le modèle a changé depuis ${since} : pas de comparaison.`, `The model changed since ${since}: no comparison.`));
  if (c.status === 'same-run') parts.push(L(`Même run du modèle que ${since} : rien de neuf.`, `Same model run as ${since}: nothing new.`));
  if (c.status === 'nothing-common') parts.push(L(`Rien de comparable avec la prévision de ${since}.`, `Nothing comparable with the forecast of ${since}.`));
  if (c.status === 'stable') parts.push(L(`Stable depuis ${since}.`, `Stable since ${since}.`));
  if (c.status === 'changed') {
    const list = c.changes.map(change).join(L(' ; ', '; '));
    parts.push(list ? L(`Depuis ${since} : ${list}.`, `Since ${since}: ${list}.`) : L(`Peu de changement depuis ${since}, mais une de vos limites est franchie.`, `Little change since ${since}, but one of your limits is crossed.`));
  }
  if (c.status === 'stable' || c.status === 'changed') {
    const names: Record<Quantity, string> = { wind: L('vent', 'wind'), gust: L('rafales', 'gusts'), dir: L('direction', 'direction'), wave: L('mer', 'sea') };
    for (const q of c.notCompared) parts.push(L(`${capital(names[q])} : non comparé, donnée absente.`, `${capital(names[q])}: not compared, no data.`));
    if (c.otherModelHours) parts.push(L(`${c.otherModelHours} h viennent d’un autre modèle : non comparées.`, `${c.otherModelHours} h come from another model: not compared.`));
  }
  if (c.kept) parts.push(keptSentence(c.kept, at));
  return parts.join(' ');
}

function keptSentence(k: KeptCheck, at: (t: number) => string): string {
  const factor: Record<Factor, string> = {
    windMin: L('vent trop faible', 'too little wind'),
    windMax: L('vent trop fort', 'too much wind'),
    gust: L('rafales', 'gusts'),
    wave: L('mer', 'sea'),
    rain: L('pluie', 'rain'),
    night: L('nuit', 'night'),
    missing: L('donnée absente', 'no data')
  };
  const span = L(`La fenêtre de ${at(k.start)} à ${at(k.end)}`, `The window from ${at(k.start)} to ${at(k.end)}`);
  if (k.state === 'past') return L(`${span} est passée.`, `${span} is over.`);
  if (k.state === 'unknown') return L(`${span} ne peut pas être vérifiée : données manquantes.`, `${span} cannot be checked: data is missing.`);
  const why = k.blockers.map((b) => factor[b]).join(', ');
  if (k.state === 'broken') {
    const from = at(k.at!);
    if (k.wasOk === false) return L(`${span} reste hors de vos limites : ${why} dès ${from}.`, `${span} is still outside your limits: ${why} from ${from}.`);
    const not = k.wasOk ? L('ne tient plus', 'no longer holds') : L('ne tient pas', 'does not hold');
    return L(`${span} ${not} : ${why} dès ${from}.`, `${span} ${not}: ${why} from ${from}.`);
  }
  const holds = k.wasOk === false ? L('tient maintenant', 'now holds') : k.wasOk ? L('tient toujours', 'still holds') : L('tient', 'holds');
  return k.state === 'tight' ? L(`${span} ${holds}, à la limite : ${why}.`, `${span} ${holds}, close to the limit: ${why}.`) : `${span} ${holds}.`;
}

// ---------------------------------------------------------------------------------------------
// Memory of the device

const KEY = 'kornog.seen.v1';
export const MAX_PLACES = 20;
/** Five days: further out, two runs differ so much that the comparison says nothing. */
export const MAX_HOURS = 120;
/** Characters; the whole origin has about five million. */
const MAX_SIZE = 200_000;

interface Response {
  hourly?: Record<string, (number | null)[] | undefined>;
}

/** A snapshot from the forecast and marine responses (unix times, m/s), from the hour of `seenAt` on; only saving shortens it. */
export function snapshotFrom(
  place: { lat: number; lon: number },
  forecast: Response,
  marine: Response | null,
  meta: { seenAt: number; model: string; run: number | null; waveModel: string; waveRun: number | null }
): ForecastSnapshot {
  const { seenAt, ...source } = meta;
  const dirs = new Map((forecast.hourly?.time ?? []).map((t, i) => [Number(t), forecast.hourly?.wind_direction_10m?.[i] ?? null]));
  const hours = samplesFromResponses(forecast, marine, seenAt)
    .map((s): SeenHour => ({ ...s, dir: dirs.get(s.t) ?? null, ...source }));
  return { lat: place.lat, lon: place.lon, seenAt, hours };
}

/** Two places within about 100 m share one memory. */
const placeKey = (lat: number, lon: number) => `${lat.toFixed(3)},${lon.toFixed(3)}`;

interface Stored {
  k: string;
  at: number;
  lat: number;
  lon: number;
  /** Model names, referred to by their index in the hours. */
  m: string[];
  /** t, wind, gust, dir, wave, rain, day, model, run, wave model, wave run. */
  h: (number | null)[][];
}

function isStored(p: unknown): p is Stored {
  const x = p as Partial<Stored> | null;
  if (!x || typeof x.k !== 'string' || typeof x.at !== 'number' || typeof x.lat !== 'number' || typeof x.lon !== 'number') return false;
  const names = x.m;
  if (!Array.isArray(names) || !names.every((n) => typeof n === 'string') || !Array.isArray(x.h)) return false;
  const num = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v));
  return x.h.every((r) => Array.isArray(r) && r.length === 11 && r.every(num) && r[0] !== null && typeof names[r[7] as number] === 'string' && typeof names[r[9] as number] === 'string');
}

function readPlaces(storage: KeyValueStorage | undefined): Stored[] {
  try {
    const raw = parseStoredObject(storage?.getItem(KEY)).places;
    return Array.isArray(raw) ? raw.filter(isStored) : [];
  } catch {
    return [];
  }
}

export function loadSnapshot(lat: number, lon: number, storage: KeyValueStorage | undefined = safeStorage()): ForecastSnapshot | null {
  const p = readPlaces(storage).find((x) => x.k === placeKey(lat, lon));
  if (!p) return null;
  return {
    lat: p.lat,
    lon: p.lon,
    seenAt: p.at,
    hours: p.h.map(([t, wind, gust, dir, wave, rain, day, model, run, waveModel, waveRun]) => ({
      t: t!,
      wind,
      gust,
      dir,
      wave,
      rain,
      day: day === null ? null : day === 1,
      model: p.m[model!],
      run,
      waveModel: p.m[waveModel!],
      waveRun
    }))
  };
}

/**
 * Remember the forecast of a place, in place of the one kept; the places saved longest ago leave
 * first. Compare before saving, or there is nothing left to compare with.
 */
export function saveSnapshot(s: ForecastSnapshot, storage: KeyValueStorage | undefined = safeStorage()): void {
  const names: string[] = [];
  const index = (n: string) => (names.includes(n) ? names.indexOf(n) : names.push(n) - 1);
  const round = (v: number | null) => (known(v) ? Math.round(v * 100) / 100 : null);
  const h = s.hours
    .slice(0, MAX_HOURS)
    .map((x) => [x.t, round(x.wind), round(x.gust), round(x.dir), round(x.wave), round(x.rain), x.day === null ? null : x.day ? 1 : 0, index(x.model), x.run, index(x.waveModel), x.waveRun]);
  const key = placeKey(s.lat, s.lon);
  const others = readPlaces(storage)
    .filter((p) => p.k !== key)
    .sort((a, b) => b.at - a.at);
  const places: Stored[] = [{ k: key, at: s.seenAt, lat: s.lat, lon: s.lon, m: names, h }, ...others].slice(0, MAX_PLACES);
  // A full storage is tried again with fewer places, then given up: the memory is a convenience
  while (places.length) {
    const text = JSON.stringify({ v: 1, places });
    if (text.length <= MAX_SIZE) {
      try {
        storage?.setItem(KEY, text);
        return;
      } catch {
        // fall through and drop the oldest
      }
    }
    places.pop();
  }
}
