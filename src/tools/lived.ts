/**
 * How fast the boat really goes against her polar, by point of sail and wind band, from the steady
 * stretches of several sails. Each stretch: her speed through the water (over the ground less the
 * stream, where one is known) over the polar's at that angle, in the wind over that moving water.
 */
import { bearingOf, norm, polar as vec, sub, add } from '../race/plane';
import { BANDS, DOWNWIND_FROM, LIVED_POINTS, UPWIND_TO, type Band, type LivedPoint } from './lived-cells';
import { OUTING_GAP_MS } from './lived-track';
import { angleDiff } from './nav-math';
import { bestVmg, polarSpeed, type Polar } from './polars';

export interface LivedSample {
  t: number;
  /** Seconds. */
  s: number;
  /** Over the ground. */
  kn: number;
  cog: number;
  /** Id of the boat of that day; null when none had been chosen yet. */
  boat: string | null;
  /** Undefined: still to be read. Null: nobody knows it any more. */
  wind?: { kn: number; from: number } | null;
  /** The same for the stream. */
  current?: { kn: number; to: number } | null;
  /** To the tenth of a degree, only until wind and stream have been read. */
  near?: [lat: number, lon: number];
}

/** With three sails the middle one is never the one whose forecast was wrong or whose engine ran. */
export const MIN_SAILS = 3;
export const MIN_S = 3600;
/** Two stretches: under that a sail has no say in a cell. */
const MIN_SAIL_S = 600;
/** A stream this strong changes within a mile: its error alone would be a tenth of her speed. */
const MAX_STREAM_KN = 2;
/** Closer to the wind than her best angle by more than a forecast direction is wrong: the engine. */
const PINCH_DEG = 15;
/** Share of the time without a known stream past which it is said. */
const MAX_BLIND = 0.2;
/** Outside these the figure tells of a tow, an engine, a sea anchor or a wrong wind, not of the boat. */
const BELIEVED = [0.3, 1.5];

export interface Figure {
  point: LivedPoint;
  band: Band;
  sails: number;
  seconds: number;
  /** Null while the sample is too small. */
  percent: number | null;
  /** Slowest and fastest sail. */
  range: [number, number];
  missingSails: number;
  missingS: number;
  /** For a good part of the time nobody knew the stream: it is then in the figure. */
  streamUnknown: boolean;
}

export const pointAt = (twa: number): LivedPoint => (Math.abs(twa) < UPWIND_TO ? 'upwind' : Math.abs(twa) <= DOWNWIND_FROM ? 'reach' : 'downwind');

interface Share {
  ratios: number[];
  seconds: number;
  /** Seconds without a known stream. */
  blind: number;
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The samples by outing. */
export function bySail(list: LivedSample[]): LivedSample[][] {
  const out: LivedSample[][] = [];
  let last = -Infinity;
  for (const s of [...list].sort((a, b) => a.t - b.t)) {
    if (s.t - last > OUTING_GAP_MS) out.push([]);
    out[out.length - 1].push(s);
    last = s.t;
  }
  return out;
}

export const sailCount = (list: LivedSample[]): number => bySail(list).length;

/** One stretch against the polar; null when it says nothing sure. */
function judge(s: LivedSample, polar: Polar): { point: LivedPoint; band: Band; ratio: number } | null {
  if (!s.wind || s.current === undefined) return null;
  const { kn, from } = s.wind;
  const band = BANDS.find((b) => kn >= b.from && kn < b.to);
  if (!band || (s.current && s.current.kn > MAX_STREAM_KN)) return null;
  const set = s.current ? vec(s.current.to, s.current.kn) : { x: 0, y: 0 };
  const way = sub(vec(s.cog, s.kn), set);
  const felt = add(vec(from, kn), set);
  const twa = Math.abs(angleDiff(bearingOf(way), bearingOf(felt)));
  const best = bestVmg(polar, norm(felt)).upwind.twa;
  if (twa < best - PINCH_DEG) return null;
  // A direction wrong by ten degrees must not send her into the angles where the polar falls to nothing
  const target = polarSpeed(polar, Math.max(twa, best), norm(felt));
  const ratio = norm(way) / target;
  return target > 0 && ratio >= BELIEVED[0] && ratio <= BELIEVED[1] ? { point: pointAt(twa), band, ratio } : null;
}

/** A figure for each point of sail and band met: the median of the sails, each by its own median. */
export function livedFigures(list: LivedSample[], polar: Polar): Figure[] {
  const cells = new Map<string, { point: LivedPoint; band: Band; sails: Share[] }>();
  for (const sail of bySail(list)) {
    const mine = new Map<string, Share>();
    for (const s of sail) {
      const j = judge(s, polar);
      if (!j) continue;
      const key = `${j.point} ${j.band.from}`;
      if (!cells.has(key)) cells.set(key, { point: j.point, band: j.band, sails: [] });
      const m = mine.get(key) ?? { ratios: [], seconds: 0, blind: 0 };
      m.ratios.push(j.ratio);
      m.seconds += s.s;
      if (!s.current) m.blind += s.s;
      mine.set(key, m);
    }
    for (const [key, m] of mine) if (m.seconds >= MIN_SAIL_S) cells.get(key)!.sails.push(m);
  }
  return [...cells.values()]
    .filter((c) => c.sails.length)
    .map(({ point, band, sails }) => {
      const seconds = sails.reduce((a, m) => a + m.seconds, 0);
      const each = sails.map((m) => median(m.ratios) * 100);
      const missingSails = Math.max(0, MIN_SAILS - sails.length);
      const missingS = Math.max(0, MIN_S - seconds);
      return { point, band, sails: sails.length, seconds, percent: missingSails || missingS ? null : median(each), range: [Math.min(...each), Math.max(...each)] as [number, number], missingSails, missingS, streamUnknown: sails.reduce((a, m) => a + m.blind, 0) > MAX_BLIND * seconds };
    })
    .sort((a, b) => LIVED_POINTS.indexOf(a.point) - LIVED_POINTS.indexOf(b.point) || a.band.from - b.band.from);
}
