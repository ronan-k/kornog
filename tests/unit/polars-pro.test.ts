import { describe, expect, it } from 'vitest';
import {
  adjustPolar,
  BUILTIN_POLARS,
  DEFAULT_SAIL,
  defaultPrefs,
  directSpeed,
  loadPolarPrefs,
  polarSpeed,
  resolvePolar,
  sailSettings,
  sailSpeed,
  savePolarPrefs,
  setPolarCell,
  sideFactor,
  withMargin,
  type Polar
} from '../../src/tools/polars';

const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 90, 180], tws: [5, 20], speeds: [[4, 4], [6, 6], [5, 5]] };
const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('rendement par allure', () => {
  it('is neutral at the beam and full at the extremes', () => {
    const s = { ...DEFAULT_SAIL, effUpwind: 0.9, effDownwind: 0.8 };
    expect(sideFactor(90, s)).toBeCloseTo(1, 9);
    expect(sideFactor(60, s)).toBeCloseTo(0.9, 9);
    expect(sideFactor(30, s)).toBeCloseTo(0.9, 9);
    expect(sideFactor(120, s)).toBeCloseTo(0.8, 9);
    expect(sideFactor(175, s)).toBeCloseTo(0.8, 9);
    expect(sideFactor(75, s)).toBeCloseTo(0.95, 9);
  });

  it('applies global and upwind efficiency to the direct speed', () => {
    const s = { ...DEFAULT_SAIL, efficiency: 0.9, effUpwind: 0.9 };
    // beam 6 kn x 0.9 global, upwind factor does not apply at 90
    expect(directSpeed(FLAT, 90, 10, s).kn).toBeCloseTo(5.4, 6);
    // 45 deg: 4 kn x 0.9 x 0.9
    expect(directSpeed(FLAT, 45, 10, s).kn).toBeCloseTo(3.24, 6);
  });
});

describe('règle de ris', () => {
  it('reduces the speed above the wind threshold only', () => {
    const s = { ...DEFAULT_SAIL, efficiency: 1, reefTws: 25, reefFactor: 0.8 };
    expect(directSpeed(FLAT, 90, 25, s).kn).toBeCloseTo(6, 6);
    expect(directSpeed(FLAT, 90, 26, s).kn).toBeCloseTo(4.8, 6);
    expect(directSpeed(FLAT, 90, 26, { ...s, reefTws: null }).kn).toBeCloseTo(6, 6);
  });
});

describe('angle de virement minimum', () => {
  it('widens the no-go zone by dropping the angles below it, interpolating the new edge', () => {
    const p = adjustPolar(FLAT, 60);
    expect(p.twa[0]).toBe(60);
    expect(polarSpeed(p, 50, 10)).toBe(0);
    // between 45 (4 kn) and 90 (6 kn): 60 -> 4 + 2 x 15/45
    expect(polarSpeed(p, 60, 10)).toBeCloseTo(4.6667, 3);
    expect(polarSpeed(p, 90, 10)).toBeCloseTo(6, 6);
  });
  it('leaves the polar alone when its own limit is already wider or the override is off', () => {
    expect(adjustPolar(FLAT, null)).toBe(FLAT);
    expect(adjustPolar(FLAT, 40)).toBe(FLAT);
  });
  it('makes a tighter course tack with the new best angle', () => {
    const s = { ...DEFAULT_SAIL, efficiency: 1, minTwa: 70 };
    const polar = adjustPolar(FLAT, s.minTwa);
    const r = sailSpeed(polar, 50, 10, s);
    expect(r.mode).toBe('tack');
  });
});

describe('moteur', () => {
  it('motors when the sailing speed made good falls under the threshold, and says so', () => {
    const s = { ...DEFAULT_SAIL, efficiency: 1, motorBelowKn: 3, motorKn: 5 };
    const slow: Polar = { ...FLAT, speeds: [[1, 1], [2, 2], [2, 2]] };
    const r = sailSpeed(slow, 90, 10, s);
    expect(r.motor).toBe(true);
    expect(r.boatKn).toBe(5);
    expect(r.alongKn).toBe(5);
    expect(r.mode).toBe('direct');
    expect(sailSpeed(FLAT, 90, 10, s).motor).toBeFalsy();
  });
  it('motors dead to windward when the tacking VMG is too low', () => {
    const s = { ...DEFAULT_SAIL, efficiency: 1, motorBelowKn: 4, motorKn: 5 };
    expect(sailSpeed(FLAT, 0, 10, s).motor).toBe(true);
  });
  it('never motors when the rule is off', () => {
    expect(sailSpeed(FLAT, 0, 10, { ...DEFAULT_SAIL, efficiency: 1 }).motor).toBeFalsy();
  });
});

describe('marge de sécurité', () => {
  it('stretches the duration by the margin', () => {
    const dep = 1_000_000;
    expect(withMargin(dep, dep + 10 * 3_600_000, 10)).toBe(dep + 11 * 3_600_000);
    expect(withMargin(dep, dep + 3_600_000, 0)).toBe(dep + 3_600_000);
  });
});

describe('polaire modifiée', () => {
  it('stores a cell edit per profile and uses it when resolving', () => {
    const prefs = defaultPrefs();
    const base = resolvePolar(prefs);
    const edited = setPolarCell(prefs, base, 3, 2, 9.9);
    expect(resolvePolar(edited).speeds[3][2]).toBe(9.9);
    expect(base.speeds[3][2]).not.toBe(9.9);
    // other profile untouched
    expect(resolvePolar({ ...edited, profile: 'sport-25' }).speeds[3][2]).toBe(BUILTIN_POLARS[2].speeds[3][2]);
  });
  it('rejects negatives and absurd speeds', () => {
    const prefs = defaultPrefs();
    const base = resolvePolar(prefs);
    expect(setPolarCell(prefs, base, 0, 0, -1)).toBe(prefs);
    expect(setPolarCell(prefs, base, 0, 0, 99)).toBe(prefs);
  });
});

describe('persistance des réglages pro sous kornog.polar.v1', () => {
  it('round-trips every pro setting and edits', () => {
    const storage = mem();
    const base = defaultPrefs();
    const prefs = { ...setPolarCell(base, resolvePolar(base), 1, 1, 5.5), effUpwind: 0.9, effDownwind: 0.95, reefTws: 28, reefFactor: 0.7, minTwa: 48, tackLossS: 75, gybeLossS: 20, motorBelowKn: 2.5, motorKn: 5.5, minAlongKn: 0.5, marginPct: 15 };
    savePolarPrefs(prefs, storage);
    const back = loadPolarPrefs(storage);
    expect(back).toMatchObject({ effUpwind: 0.9, effDownwind: 0.95, reefTws: 28, reefFactor: 0.7, minTwa: 48, tackLossS: 75, gybeLossS: 20, motorBelowKn: 2.5, motorKn: 5.5, minAlongKn: 0.5, marginPct: 15 });
    expect(resolvePolar(back).speeds[1][1]).toBe(5.5);
  });
  it('falls back to defaults and clamps garbage', () => {
    const storage = mem();
    storage.setItem('kornog.polar.v1', JSON.stringify({ effUpwind: 5, tackLossS: -4, reefFactor: 'x', marginPct: 900, motorKn: 0 }));
    const p = loadPolarPrefs(storage);
    expect(p.effUpwind).toBeLessThanOrEqual(1.1);
    expect(p.tackLossS).toBeGreaterThanOrEqual(0);
    expect(p.reefFactor).toBe(defaultPrefs().reefFactor);
    expect(p.marginPct).toBeLessThanOrEqual(50);
    expect(loadPolarPrefs(mem())).toEqual(defaultPrefs());
  });
  it('reads old stored prefs (without pro fields) as defaults for them', () => {
    const storage = mem();
    storage.setItem('kornog.polar.v1', JSON.stringify({ calc: 'polar', profile: 'sport-25', efficiency: 0.9, stepMin: 60, custom: null }));
    const p = loadPolarPrefs(storage);
    expect(p.profile).toBe('sport-25');
    expect(p.tackLossS).toBe(defaultPrefs().tackLossS);
    expect(sailSettings(p).efficiency).toBe(0.9);
  });
});
