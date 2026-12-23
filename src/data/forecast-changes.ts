/**
 * « What changed since I last looked »: a small dated copy of the forecast seen for a place, kept on
 * the device, and its comparison with a newer one over the hours still to come. Only the same model
 * for the same hour is compared, and a missing value is never compared nor read as zero. « Stable »
 * says that the forecast moved little, not that it is right.
 */
import { L, LOCALE } from '../i18n';
import { parseStoredObject, safeStorage, type KeyValueStorage } from '../state/storage';
import { classifyHour, samplesFromResponses, type Factor, type WindowLimits } from '../panels/window';
import { dayKey } from './day';
import { beaufort, compass, formatNumber, formatValue, KN_PER_MS, unitLabel, type UnitPrefs } from './units';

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
  | { quantity: 'shift'; before: number | null; after: number | null; to: number }
  /** The first hour of a gale, before and now (null: none). */
  | { quantity: 'gale'; before: number | null; after: number | null };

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
/** Mean wind of a gale, Beaufort. */
const GALE_FORCE = 8;
/** Under 8 kt a change of direction changes little; under 5 kt it means nothing. */
export const DIR_WIND = 8 / KN_PER_MS;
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

/**
 * A gale that moves by 2 h or more, appears or goes. A new one is always told; one that is gone only
 * when the strongest wind really drops, since 33 kt after 34 is no relief. The hour before each
 * start must be compared too: a gale could have begun in a gap.
 */
function galeChange(pairs: Pair[]): ForecastChange | null {
  const air = pairs.filter((p) => value(p, 'wind'));
  const start = (side: 'a' | 'b') => air.findIndex((p) => beaufort(p[side].wind as number) >= GALE_FORCE);
  const before = start('a');
  const after = start('b');
  const certain = (i: number) => i < 0 || (i > 0 && air[i - 1].t === air[i].t - HOUR);
  if (!certain(before) || !certain(after)) return null;
  const at = (i: number) => (i < 0 ? null : air[i].t);
  const out: ForecastChange = { quantity: 'gale', before: at(before), after: at(after) };
  if (before < 0) return after < 0 ? null : out;
  if (after >= 0) return Math.abs(air[after].t - air[before].t) >= SHIFT_STEP ? out : null;
  const top = (side: 'a' | 'b') => Math.max(...air.map((p) => p[side].wind as number));
  return top('a') - top('b') >= WIND_STEP - 1e-9 ? out : null;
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
  const gale = galeChange(pairs);
  if (gale) out.push(gale);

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
    if (x.quantity === 'gale') {
      if (x.before === null) return L(`nouveau coup de vent ${at(x.after!)}`, `new gale ${at(x.after!)}`);
      if (x.after === null) return L(`le coup de vent prévu ${at(x.before)} n’y est plus`, `the gale expected ${at(x.before)} is gone`);
      return L(`le coup de vent passe de ${at(x.before)} à ${at(x.after)}`, `the gale moves from ${at(x.before)} to ${at(x.after)}`);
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

/** Under this many hours in common, « unchanged » would say more than was compared. */
const MIN_STABLE_HOURS = 12;
/** What a sailor reads first. */
const ORDER: ForecastChange['quantity'][] = ['gale', 'gust', 'wind', 'wave', 'shift', 'direction'];

/** « hier 21 h », « 9 h 40 », « lundi 21 h »: when the other forecast was seen. */
export function sinceLabel(t: number, now: number, zone: string): string {
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE, { ...o, timeZone: zone }).format(t * 1000);
  const [hours, minutes] = part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).split(':');
  const clock = L(`${Number(hours)}\u00a0h${minutes === '00' ? '' : `\u00a0${minutes}`}`, `${hours}:${minutes}`);
  const day = dayWords(t, now, zone);
  return day === null ? clock : `${day} ${clock}`;
}

/** null for today; the date beyond the days whose name is enough. */
function dayWords(t: number, now: number, zone: string): string | null {
  const key = dayKey(t, zone);
  if (key === dayKey(now, zone)) return null;
  if (key === dayKey(now - 24 * HOUR, zone)) return L('hier', 'yesterday');
  if (key === dayKey(now + 24 * HOUR, zone)) return L('demain', 'tomorrow');
  return new Intl.DateTimeFormat(LOCALE, { ...(Math.abs(t - now) < 6 * 24 * HOUR ? { weekday: 'long' } : { day: 'numeric', month: 'long' }), timeZone: zone }).format(t * 1000);
}

/**
 * The comparison in one line, at most `max` changes, the rest counted; null when nothing true and
 * useful can be said (nothing to compare with, another model, too few hours in common).
 */
export function changeLine(c: ForecastComparison, f: ChangeFormat & { now: number }, max = 2): string | null {
  if (c.since === null) return null;
  const since = sinceLabel(c.since, f.now, f.zone);
  if (c.status === 'same-run') return L(`Pas de nouveau calcul du modèle depuis ${since}.`, `The model has not run again since ${since}.`);
  if (c.status === 'stable') {
    const missing = c.notCompared.filter((q) => q !== 'dir');
    if (c.compared < MIN_STABLE_HOURS || missing.includes('wind')) return null;
    const names = missing.map((q) => (q === 'gust' ? L('rafales', 'gusts') : L('mer', 'sea'))).join(L(' et ', ' and '));
    const limits = [
      c.otherModelHours ? L(`, sur les ${c.compared} h comparables`, `, over the ${c.compared} h that can be compared`) : '',
      names ? L(`, sauf ${names} (non comparée${missing[0] === 'gust' ? 's' : ''})`, `, except ${names} (not compared)`) : ''
    ];
    return `${L(`Prévision inchangée depuis ${since}`, `Forecast unchanged since ${since}`)}${limits.join('')}.`;
  }
  if (c.status !== 'changed' || !c.changes.length) return null;
  const at = (t: number) => {
    const hour = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: f.zone }).format(t * 1000);
    const day = dayWords(t, f.now, f.zone);
    return `${day === null ? '' : `${day} `}${L(`vers ${Number(hour.slice(0, 2))}\u00a0h`, `around ${hour}`)}`;
  };
  const moved = (what: string, x: { before: number | null; after: number | null }) => {
    if (x.before === null) return L(`${what} ${at(x.after!)}, absent${what.startsWith('bascule') ? 'e' : ''} avant`, `${what} ${at(x.after!)}, not there before`);
    if (x.after === null) return L(`plus de ${what} ${at(x.before)}`, `no more ${what} ${at(x.before)}`);
    const h = Math.round(Math.abs(x.after - x.before) / HOUR);
    const sooner = x.after < x.before;
    const e = what.startsWith('bascule') ? 'e' : '';
    return L(`${what} ${sooner ? `avancé${e}` : `retardé${e}`} de ${h}\u00a0h (${at(x.after)})`, `${what} ${h}\u00a0h ${sooner ? 'earlier' : 'later'} (${at(x.after)})`);
  };
  const say = (x: ForecastChange): string => {
    if (x.quantity === 'gale') return moved(L('coup de vent', 'gale'), x);
    if (x.quantity === 'shift') return moved(L(`bascule au ${compass(x.to)}`, `shift to ${compass(x.to)}`), x);
    if (x.quantity === 'direction') return L(`vent de ${compass(x.before)} à ${compass(x.after)} ${at(x.at)}`, `wind from ${compass(x.before)} to ${compass(x.after)} ${at(x.at)}`);
    const kind = x.quantity === 'wave' ? 'waveHeight' : 'speed';
    const name = { gust: L('rafales', 'gusts'), wind: L('vent', 'wind'), wave: L('mer', 'sea') }[x.quantity];
    return `${name} ${formatNumber(x.before, kind, f.units)}\u00a0→\u00a0${formatNumber(x.after, kind, f.units)}\u00a0${unitLabel(kind, f.units)} ${at(x.at)}`;
  };
  const list = [...c.changes].sort((a, b) => ORDER.indexOf(a.quantity) - ORDER.indexOf(b.quantity));
  const rest = list.length - max;
  const more = rest <= 0 ? '' : rest === 1 ? L(', et 1 autre changement', ', and 1 other change') : L(`, et ${rest} autres changements`, `, and ${rest} other changes`);
  return L(`Depuis ${since} : `, `Since ${since}: `) + list.slice(0, max).map(say).join(', ') + more + '.';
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
/** The last forecast seen, and the one before: reopened in the morning, the night’s one is still there. */
const PER_PLACE = 2;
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
  return loadSnapshots(lat, lon, storage)[0] ?? null;
}

/** What is remembered for a place, the last one seen first. */
export function loadSnapshots(lat: number, lon: number, storage: KeyValueStorage | undefined = safeStorage()): ForecastSnapshot[] {
  return readPlaces(storage)
    .filter((x) => x.k === placeKey(lat, lon))
    .sort((a, b) => b.at - a.at)
    .map(unpack);
}

function unpack(p: Stored): ForecastSnapshot {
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

/** Between two forecasts kept for a place. */
const SAVE_EVERY = 6 * HOUR;
/** Sooner than this the models have not run again. */
const MIN_AGE = 3 * HOUR;

/** The forecast that the one of `at` is compared with: the last seen six hours before or more, else the oldest kept. */
export function baseFor(kept: ForecastSnapshot[], at: number): ForecastSnapshot | null {
  const byAge = [...kept].sort((a, b) => b.seenAt - a.seenAt);
  const base = byAge.find((s) => at - s.seenAt >= SAVE_EVERY) ?? byAge[byAge.length - 1];
  return base && at - base.seenAt >= MIN_AGE ? base : null;
}

/** Whether `next` is worth keeping: a new run, six hours after the last one kept. */
export function saveDue(kept: ForecastSnapshot[], next: ForecastSnapshot): boolean {
  if (!next.hours.length) return false;
  const last = [...kept].sort((a, b) => b.seenAt - a.seenAt)[0];
  return !last || (next.seenAt - last.seenAt >= SAVE_EVERY && compareForecasts(last, next, { now: next.seenAt }).status !== 'same-run');
}

/**
 * Remember the forecast of a place beside the one before it; the forecasts seen longest ago leave
 * first.
 */
export function saveSnapshot(s: ForecastSnapshot, storage: KeyValueStorage | undefined = safeStorage()): void {
  const names: string[] = [];
  const index = (n: string) => (names.includes(n) ? names.indexOf(n) : names.push(n) - 1);
  const round = (v: number | null) => (known(v) ? Math.round(v * 100) / 100 : null);
  const h = s.hours
    .slice(0, MAX_HOURS)
    .map((x) => [x.t, round(x.wind), round(x.gust), round(x.dir), round(x.wave), round(x.rain), x.day === null ? null : x.day ? 1 : 0, index(x.model), x.run, index(x.waveModel), x.waveRun]);
  const key = placeKey(s.lat, s.lon);
  const count = new Map<string, number>();
  const places = [{ k: key, at: s.seenAt, lat: s.lat, lon: s.lon, m: names, h }, ...readPlaces(storage).sort((a, b) => b.at - a.at)].filter((p) => {
    const n = (count.get(p.k) ?? 0) + 1;
    if (n > PER_PLACE || (n === 1 && count.size >= MAX_PLACES)) return false;
    count.set(p.k, n);
    return true;
  });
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
