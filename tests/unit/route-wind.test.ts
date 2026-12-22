import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_UNITS, KN_PER_MS, type UnitPrefs } from '../../src/data/units';
import { departureLead, renderDepartures } from '../../src/tools/departure-view';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { renderPlan } from '../../src/tools/plan-view';
import { DEFAULT_SAIL } from '../../src/tools/polars';
import { limitFromInput, limitShown, windText, windWords } from '../../src/tools/route-wind';
import { optimisedNames } from '../../src/tools/route-coast';
import { judgeDepartures, type DepartureEval } from '../../src/tools/routing/departures';
import { attachField, attachGusts, buildCsv, legsFromIsochrone, legsFromTimeStep, summarize } from '../../src/tools/routing/plan';
import { timeStepRoute } from '../../src/tools/routing/timestep';
import { seriesFromBlock, WindGrid } from '../../src/tools/routing/wind';
import { windGridRequest } from '../../src/tools/routing/windfield';

const H = 3_600_000;
const DEP = Date.UTC(2026, 11, 23, 8);
const A = { lat: 47.5, lon: -3 };
const B = destination(A, 0, 12 * KM_PER_NM);
const BFT: UnitPrefs = { ...DEFAULT_UNITS, speed: 'bft' };
const KMH: UnitPrefs = { ...DEFAULT_UNITS, speed: 'kmh' };
const flat = { id: 'f', label: 'f', twa: [30, 180], tws: [4, 30], speeds: [[6, 6], [6, 6]] };

describe('wind in the chosen unit', () => {
  it('writes a wind held in knots', () => {
    expect(windText(17, DEFAULT_UNITS)).toMatch(/^17\snd$/);
    expect(windText(17, BFT)).toMatch(/^5\sBft$/);
    expect(windText(10, KMH)).toMatch(/^19\skm\/h$/);
    expect(windWords(25, DEFAULT_UNITS)).toBe('25 nœuds');
  });
  it('the accepted wind is typed in that unit; a Beaufort force is accepted up to its top', () => {
    expect(limitShown(25, DEFAULT_UNITS)).toBe(25);
    expect(limitFromInput(25, DEFAULT_UNITS)).toBe(25);
    expect(limitShown(25, BFT)).toBe(6);
    expect(limitShown(limitFromInput(5, BFT), BFT)).toBe(5);
    expect(limitShown(limitFromInput(40, KMH), KMH)).toBe(40);
  });
});

/** Wind that grows through a single leg: 10 kn at the start, 14 kn two hours later. */
const growing = () => {
  const r = timeStepRoute({ points: [A, B], departureMs: DEP, polar: flat, efficiency: 1, settings: DEFAULT_SAIL, wind: (_p, t) => ({ twsKn: 10 + (2 * (t - DEP)) / H, twd: 90 }) });
  if (!r.ok) throw new Error('no route');
  return r;
};

describe('one figure for the strongest wind', () => {
  it('is the strongest met on the way, not the strongest leg average', () => {
    const r = growing();
    expect(r.legs[0].twsKn).toBeLessThan(12.5);
    expect(r.legs[0].maxTws.kn).toBeCloseTo(14, 1);
    expect(r.legs[0].maxTws.distKm).toBeCloseTo(12 * KM_PER_NM, 1);
    expect(summarize(legsFromTimeStep([A, B], r.legs), DEP, 0).maxTwsKn).toBeCloseTo(14, 1);
  });
});

describe('plan view', () => {
  const view = (units: UnitPrefs) => {
    const legs = attachGusts(legsFromTimeStep([A, B], growing().legs), [{ distKm: 5, gustKn: 22 }]);
    return renderPlan({ legs, summary: summarize(legs, DEP, 0), assumptions: [], distUnit: 'NM', units, boat: 'Petit voilier', multiDay: false, onSelect: vi.fn() }).textContent!;
  };
  it('gives every wind in the chosen unit', () => {
    const t = view(BFT);
    expect(t).toContain('4 / 6 Bft');
    expect(t).toContain('Vent moy. / raf. (Bft)');
    expect(t).toContain('rafales 6 Bft');
    expect(view(DEFAULT_UNITS)).toContain('14 / 22 nd');
  });
  it('names the boat next to the duration', () => expect(view(DEFAULT_UNITS)).toMatch(/Durée2 h 00Petit voilier/));
  it('the CSV follows the unit too', () => {
    const csv = buildCsv(attachGusts(legsFromTimeStep([A, B], growing().legs), [{ distKm: 5, gustKn: 22 }]), { distUnit: 'NM', units: KMH });
    expect(csv).toContain('Vent moyen (km/h);Rafales (km/h)');
    expect(csv).toContain(';40,7;');
  });
});

describe('departure table', () => {
  const ok = (maxWindKn: number, maxGustKn: number): DepartureEval => ({ ok: true, departureMs: DEP, etaMs: DEP + H, durationH: 1, maxWindKn, maxGustKn, gustGaps: 0, maxWaveM: 1, waveGaps: 0, light: { departureDark: false, arrivalDark: false, darkMs: 0, durationMs: H, sunset: null, sunrise: null }, passages: [], beatingShare: 0, motorH: 0 });
  it('speaks the chosen unit and names the period searched', () => {
    const limits = { windMaxKn: 20, gustMaxKn: 25, waveMaxM: 2, daylightOnly: true };
    const s = judgeDepartures([ok(17, 22)], limits);
    const t = renderDepartures({ ...s, limits, limitsChosen: true, wavesKnown: true, onEditLimits: vi.fn(), units: BFT, period: '5 jours à partir du mer. 23', onChoose: vi.fn() }).textContent!;
    expect(t).toContain('5 / 6 Bft');
    expect(t).not.toMatch(/nœuds|\bnd\b/);
    expect(t).toContain('des 5 jours à partir du mer. 23');
    expect(departureLead(judgeDepartures([ok(30, 40)], limits), limits, DEFAULT_UNITS, '5 jours à partir du mer. 23')).toContain('sur les 5 jours à partir du mer. 23');
  });
});

describe('optimised route', () => {
  it('numbers only the user’s points: the turns in between are 1a, 1b…', () => {
    expect(optimisedNames(4, 2)).toEqual(['1', '1a', '1b', '2']);
    expect(optimisedNames(2, 3)).toEqual(['1', '3']);
    const mid = destination(A, 45, 5);
    const legs = legsFromIsochrone([{ ...A, tMs: DEP }, { ...mid, tMs: DEP + H, twsKn: 10 }, { ...B, tMs: DEP + 3 * H, twsKn: 10 }], DEFAULT_SAIL, optimisedNames(3, 2));
    expect(legs.map((l) => l.toName)).toEqual(['1a', '2']);
  });
  it('asks for the gusts with the wind', () => {
    expect(new URL(windGridRequest({ lats: [47, 48], lons: [-4, -3] }, DEP, DEP + H, DEP).url).searchParams.get('hourly')).toContain('wind_gusts_10m');
  });
  const node = (gusts: (number | null)[]) => seriesFromBlock({ time: [0, 1, 2, 3].map((h) => (DEP + h * H) / 1000), wind_speed_10m: [10, 10, 16, 10], wind_direction_10m: [0, 0, 0, 0], wind_gusts_10m: gusts }, 1);
  const grid = (g: (number | null)[]) => new WindGrid({ lats: [47, 48], lons: [-4, -2], series: [node(g), node(g), node(g), node(g)] });
  it('reads the gust at a place and time, and says nothing where it is missing', () => {
    const g = grid([12, 20, 30, null]);
    expect(g.gustAt(A, DEP + H)).toBeCloseTo(20, 6);
    expect(g.gustAt(A, DEP + 1.5 * H)).toBeCloseTo(25, 6);
    expect(g.gustAt(A, DEP + 2.5 * H)).toBeNull();
    expect(g.gustAt({ lat: 50, lon: -3 }, DEP)).toBeNull();
    expect(new WindGrid({ lats: [47, 48], lons: [-4, -2], series: Array(4).fill(seriesFromBlock({ time: [DEP / 1000], wind_speed_10m: [1], wind_direction_10m: [1] }, 1)) }).gustAt(A, DEP)).toBeNull();
  });
  it('gives each leg the strongest wind and gust met along it', () => {
    const g = grid([12, 20, 30, 14]);
    const legs = attachField(legsFromIsochrone([{ ...A, tMs: DEP }, { ...B, tMs: DEP + 3 * H, twsKn: 10 }], DEFAULT_SAIL), (p, t) => g.at(p, t), (p, t) => g.gustAt(p, t));
    expect(legs[0].gustKn).toBeCloseTo(30, 1);
    expect(legs[0].maxTwsKn).toBeCloseTo(16, 1);
    expect(KN_PER_MS).toBeGreaterThan(1.9);
  });
});
