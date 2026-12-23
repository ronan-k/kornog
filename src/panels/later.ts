/**
 * « À 17 h : 12 → 19 nd, rafales 18 → 29, O → NO »: the wind three hours after the one on the tile of
 * the home card, in one line. A change worth a decision is told by its figures, before and after; a
 * squall in between is never hidden. An unknown value is said to be unknown.
 */
import { L } from '../i18n';
import { DIR_STEP, DIR_WIND, GUST_STEP, WIND_STEP } from '../data/forecast-changes';
import { beaufort, compass, formatNumber, unitLabel, type UnitPrefs } from '../data/units';
import { h } from '../ui/dom';
import { fromCompass } from './sailing';
import { localHour, type TableSeries } from './table-model';

const HOUR = 3600;
const AHEAD_H = 3;
/** Rounding must not hide a step reached exactly. */
const EPSILON = 1e-6;

export interface LaterWind {
  t: number;
  wind: number | null;
  gust: number | null;
  dir: number | null;
  /** What is no longer the wind of now. */
  change: { wind: boolean; gust: boolean; dir: boolean };
  /** Gusts between now and then that are well above both. */
  peak: { t: number; gust: number } | null;
}

/** `i`: the hour on the tile, −1 when there is none. */
export function laterWind(s: TableSeries, i: number): LaterWind | null {
  if (i < 0) return null;
  const at = (k: number) => ({ wind: s.wind?.[k] ?? null, gust: s.gust?.[k] ?? null, dir: s.dir?.[k] ?? null });
  const hour = (n: number) => s.time.indexOf(s.time[i] + n * HOUR);
  const now = at(i);
  const then = at(hour(AHEAD_H));
  const far = (a: number | null, b: number | null, step: number) => a !== null && b !== null && Math.abs(a - b) >= step - EPSILON;
  const turn = now.dir === null || then.dir === null ? 0 : Math.abs(((then.dir - now.dir + 540) % 360) - 180);
  const between = [1, 2].map((n) => ({ t: s.time[i] + n * HOUR, gust: at(hour(n)).gust })).filter((x): x is { t: number; gust: number } => x.gust !== null);
  const top = between.length ? between.reduce((a, b) => (b.gust > a.gust ? b : a)) : null;
  return {
    t: s.time[i] + AHEAD_H * HOUR,
    ...then,
    change: { wind: far(now.wind, then.wind, WIND_STEP), gust: far(now.gust, then.gust, GUST_STEP), dir: turn >= DIR_STEP && Math.max(now.wind ?? 0, then.wind ?? 0) >= DIR_WIND },
    peak: top && top.gust - Math.max(now.gust ?? 0, then.gust ?? 0) >= GUST_STEP - EPSILON ? top : null
  };
}

export function laterLine(s: TableSeries, i: number, tz: string, prefs: UnitPrefs): HTMLElement | null {
  const later = laterWind(s, i);
  if (!later) return null;
  const { wind, gust, dir, change, peak } = later;
  const bft = prefs.speed === 'bft';
  const hour = (t: number) => L(`${localHour(t, tz)}\u00a0h`, `${String(localHour(t, tz)).padStart(2, '0')}:00`);
  const speed = (v: number) => (bft ? `F${beaufort(v)}` : formatNumber(v, 'speed', prefs));
  const label = L(`À ${hour(later.t)}\u00a0: `, `At ${hour(later.t)}: `);
  if (wind === null) return h('p.today__later', null, label, L('vent inconnu', 'wind unknown'));
  /** « 12 → 19 nd » in bold when it changed, else the later value alone. */
  const told = (changed: boolean, before: string, after: string, unit = '') =>
    h(changed ? 'strong.today__step' : 'span.today__step', null, changed ? [before, h('span', { 'aria-hidden': 'true' }, '\u00a0→\u00a0'), h('span.sr-only', null, L(' puis ', ' then '))] : null, `${after}${unit}`);
  return h(
    'p.today__later',
    { class: change.wind || change.gust || change.dir || peak ? 'is-change' : undefined },
    label,
    told(change.wind, speed(s.wind![i] as number), speed(wind), bft ? '' : `\u00a0${unitLabel('speed', prefs)}`),
    L(', rafales ', ', gusts '),
    gust === null ? L('inconnues', 'unknown') : told(change.gust, change.gust ? speed(s.gust![i] as number) : '', speed(gust)),
    peak ? h('strong.today__step', null, L(` (${speed(peak.gust)} à ${hour(peak.t)})`, ` (${speed(peak.gust)} at ${hour(peak.t)})`)) : null,
    ', ',
    dir === null ? L('direction inconnue', 'direction unknown') : change.dir ? told(true, compass(s.dir![i] as number), compass(dir)) : h('span.today__step', null, fromCompass(dir))
  );
}
