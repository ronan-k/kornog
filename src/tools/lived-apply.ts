/**
 * The measured speeds put to use: the polar's table multiplied by the measured share where there is
 * one, by the crew setting elsewhere. That setting is laid aside meanwhile, and comes back whole.
 */
import { L } from '../i18n';
import { BANDS, DOWNWIND_FROM, LIVED_POINTS, UPWIND_TO, type LivedPoint } from './lived-cells';
import type { Polar, PolarPrefs, SailSettings } from './polars';

type Crew = Pick<PolarPrefs, 'efficiency' | 'effUpwind' | 'effDownwind' | 'reefTws' | 'reefFactor'>;
export interface Lived {
  /** The polar it was measured against. */
  profile: string;
  /** cells[point of sail][band]: share of the polar's speed; null where nothing was measured. */
  cells: (number | null)[][];
  /** The crew setting laid aside. */
  before: Crew;
}

/** The most a boat is ever counted on for, as everywhere in the app. */
export const MAX_SHARE = 1.1;
const MIN_SHARE = 0.3;
/** Half-width of the passage from one point of sail to the next, degrees. */
const BLEND_DEG = 10;

const crewOf = ({ efficiency, effUpwind, effDownwind, reefTws, reefFactor }: Crew): Crew => ({ efficiency, effUpwind, effDownwind, reefTws, reefFactor });

/** The prefs with these figures (percent) in every calculation; over 100 only when `above` was agreed to. */
export function applyLived(prefs: PolarPrefs, figures: { point: LivedPoint; from: number; percent: number }[], above: boolean): PolarPrefs {
  const cells = LIVED_POINTS.map((point) =>
    BANDS.map((b) => {
      const f = figures.find((x) => x.point === point && x.from === b.from);
      return f ? Math.round(Math.min(above ? MAX_SHARE : 1, Math.max(MIN_SHARE, f.percent / 100)) * 100) / 100 : null;
    })
  );
  const before = prefs.lived?.before ?? crewOf(prefs);
  return { ...prefs, efficiency: 1, effUpwind: 1, effDownwind: 1, reefTws: null, lived: { profile: prefs.profile, cells, before } };
}

export function withoutLived(prefs: PolarPrefs): PolarPrefs {
  const { lived, ...rest } = prefs;
  return lived ? { ...rest, ...lived.before } : prefs;
}

export const livedOn = (prefs: PolarPrefs): boolean => prefs.lived?.profile === prefs.profile;

/** Read back from storage; null when it cannot be trusted. */
export function readLived(v: unknown): Lived | null {
  const o = v as Lived | null;
  const ok = (x: unknown) => x === null || (typeof x === 'number' && x >= MIN_SHARE && x <= MAX_SHARE);
  if (!o || typeof o.profile !== 'string' || !o.before || !Array.isArray(o.cells) || o.cells.length !== LIVED_POINTS.length) return null;
  return o.cells.every((r) => Array.isArray(r) && r.length === BANDS.length && r.every(ok)) ? { profile: o.profile, cells: o.cells, before: crewOf(o.before) } : null;
}

/** The table at the measured speeds; `crew` is the share counted on where nothing was measured. */
export function livedPolar(polar: Polar, lived: Lived, crew: (twa: number, twsKn: number, s: Crew) => number): Polar {
  const share = (twa: number, tws: number): number => {
    const band = BANDS.findIndex((b) => tws >= b.from && tws < b.to);
    const at = (p: number) => lived.cells[p][band] ?? crew(twa, tws, lived.before);
    if (band < 0) return crew(twa, tws, lived.before);
    const blend = (edge: number, a: number, b: number) => {
      const f = Math.min(1, Math.max(0, (twa - edge + BLEND_DEG) / (2 * BLEND_DEG)));
      return at(a) * (1 - f) + at(b) * f;
    };
    return twa < (UPWIND_TO + DOWNWIND_FROM) / 2 ? blend(UPWIND_TO, 0, 1) : blend(DOWNWIND_FROM, 1, 2);
  };
  return { ...polar, label: L(`${polar.label} (vitesse mesurée)`, `${polar.label} (measured speed)`), speeds: polar.speeds.map((r, i) => r.map((v, j) => v * share(polar.twa[i], polar.tws[j]))) };
}

/** Said of a calculation instead of the crew's share. */
export const measuredWords = (s: SailSettings): string | null => (s.measured ? L(`mesuré sur vos sorties${s.efficiency === 1 ? '' : `, × ${Math.round(s.efficiency * 100)} %`}`, `measured on your sails${s.efficiency === 1 ? '' : `, × ${Math.round(s.efficiency * 100)}%`}`) : null);
