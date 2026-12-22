import { describe, expect, it } from 'vitest';
import {
  BUILTIN_POLARS,
  bestVmg,
  clampEfficiency,
  legSpeed,
  parsePolar,
  polarSpeed,
  type Polar
} from '../../src/tools/polars';

/** Small table with round numbers: speeds in knots. */
const P: Polar = {
  id: 'test',
  label: 'Test',
  tws: [5, 10, 20],
  twa: [45, 90, 135, 180],
  speeds: [
    [3, 5, 6], // 45°
    [4, 7, 9], // 90°
    [3, 6, 10], // 135°
    [2, 4, 8] // 180°
  ]
};

describe('polarSpeed', () => {
  it('returns the table value on a node', () => {
    expect(polarSpeed(P, 90, 10)).toBe(7);
    expect(polarSpeed(P, 45, 5)).toBe(3);
  });
  it('interpolates bilinearly between nodes', () => {
    // halfway in TWS (5..10) at 90°: (4+7)/2
    expect(polarSpeed(P, 90, 7.5)).toBeCloseTo(5.5, 9);
    // halfway in TWA (90..135) at 10 kn: (7+6)/2
    expect(polarSpeed(P, 112.5, 10)).toBeCloseTo(6.5, 9);
    // centre of the cell 90-135 x 5-10: mean of 4,7,3,6
    expect(polarSpeed(P, 112.5, 7.5)).toBeCloseTo(5, 9);
  });
  it('is symmetric: a wind from port reads the same as from starboard', () => {
    expect(polarSpeed(P, 360 - 90, 10)).toBe(polarSpeed(P, 90, 10));
    expect(polarSpeed(P, -135, 10)).toBe(polarSpeed(P, 135, 10));
  });
  it('is zero in the no-go zone, below the smallest TWA of the table', () => {
    expect(polarSpeed(P, 44.9, 10)).toBe(0);
    expect(polarSpeed(P, 0, 10)).toBe(0);
  });
  it('holds the last value above the largest TWS and past the last TWA', () => {
    expect(polarSpeed(P, 90, 40)).toBe(9);
    const short: Polar = { ...P, twa: [45, 90, 135], speeds: P.speeds.slice(0, 3) };
    expect(polarSpeed(short, 180, 10)).toBe(6);
  });
  it('fades to zero toward no wind below the smallest TWS', () => {
    expect(polarSpeed(P, 90, 0)).toBe(0);
    expect(polarSpeed(P, 90, 2.5)).toBeCloseTo(2, 9);
  });
});

describe('bestVmg', () => {
  it('finds the upwind and downwind angles that maximise the speed made good', () => {
    const v = bestVmg(P, 10);
    // Candidates at 10 kn: 45° 5*cos45 = 3.54; interpolated angles in between never beat it here
    expect(v.upwind.twa).toBeGreaterThanOrEqual(45);
    expect(v.upwind.twa).toBeLessThan(60);
    expect(v.upwind.vmg).toBeCloseTo(v.upwind.speed * Math.cos((v.upwind.twa * Math.PI) / 180), 6);
    expect(v.downwind.twa).toBeGreaterThan(135);
    expect(v.downwind.vmg).toBeGreaterThan(0);
  });
  it('is zero without wind', () => {
    const v = bestVmg(P, 0);
    expect(v.upwind.vmg).toBe(0);
    expect(v.downwind.vmg).toBe(0);
  });
});

describe('legSpeed', () => {
  it('sails direct on a beam reach and applies the efficiency', () => {
    const s = legSpeed(P, 90, 10, 0.85);
    expect(s.mode).toBe('direct');
    expect(s.boatKn).toBeCloseTo(7 * 0.85, 9);
    expect(s.alongKn).toBeCloseTo(7 * 0.85, 9);
  });
  it('tacks inside the no-go zone and makes good exactly the best VMG head to wind', () => {
    const v = bestVmg(P, 10);
    const s = legSpeed(P, 0, 10, 1);
    expect(s.mode).toBe('tack');
    expect(s.alongKn).toBeCloseTo(v.upwind.vmg, 9);
    expect(s.boatKn).toBeCloseTo(v.upwind.speed, 9);
  });
  it('makes more way along a leg that is not quite head to wind than dead upwind', () => {
    expect(legSpeed(P, 30, 10, 1).alongKn).toBeGreaterThan(legSpeed(P, 0, 10, 1).alongKn);
  });
  it('gybes dead downwind with the best downwind VMG', () => {
    const v = bestVmg(P, 10);
    const s = legSpeed(P, 180, 10, 1);
    expect(s.mode).toBe('gybe');
    expect(s.alongKn).toBeCloseTo(v.downwind.vmg, 9);
  });
  it('never makes more way along the leg than the boat sails', () => {
    for (const twa of [0, 20, 44, 60, 100, 150, 170, 180]) {
      const s = legSpeed(P, twa, 12, 1);
      expect(s.alongKn).toBeGreaterThanOrEqual(0);
      expect(s.alongKn).toBeLessThanOrEqual(s.boatKn + 1e-9);
    }
  });
  it('stands still in no wind', () => {
    expect(legSpeed(P, 90, 0, 1).alongKn).toBe(0);
  });
});

describe('clampEfficiency', () => {
  it('keeps the slider range 60 to 110 %', () => {
    expect(clampEfficiency(0.3)).toBe(0.6);
    expect(clampEfficiency(2)).toBe(1.1);
    expect(clampEfficiency(0.85)).toBe(0.85);
    expect(clampEfficiency(NaN)).toBe(0.85);
  });
});

describe('built-in profiles', () => {
  it('offers generic profiles, a small boat of about 6 m among them', () => {
    expect(BUILTIN_POLARS.map((p) => p.label)).toEqual(['Croiseur 30 pieds', 'Croiseur 36 pieds', 'Voilier de sport 25 pieds', 'Petit voilier de 6 m environ (générique)']);
    // Slower than the 30 footer on every heading and in every wind
    const [c30, , , small] = BUILTIN_POLARS;
    for (const twa of [50, 90, 120, 180]) for (const tws of [6, 12, 20]) expect(polarSpeed(small, twa, tws)).toBeLessThan(polarSpeed(c30, twa, tws));
  });
  it('are well formed: ascending axes, rectangular, plausible speeds', () => {
    for (const p of BUILTIN_POLARS) {
      expect(p.speeds).toHaveLength(p.twa.length);
      for (const row of p.speeds) {
        expect(row).toHaveLength(p.tws.length);
        for (const v of row) {
          expect(v).toBeGreaterThan(0);
          expect(v).toBeLessThan(25);
        }
      }
      expect([...p.twa].sort((a, b) => a - b)).toEqual(p.twa);
      expect([...p.tws].sort((a, b) => a - b)).toEqual(p.tws);
      // A cruiser beats at 40-50°, not at 20°
      expect(bestVmg(p, 12).upwind.twa).toBeGreaterThan(30);
      expect(bestVmg(p, 12).upwind.twa).toBeLessThan(60);
    }
  });
});

describe('parsePolar', () => {
  it('reads a tab-separated TWA\\TWS grid', () => {
    const text = 'TWA\\TWS\t6\t10\t16\n45\t3.5\t5\t5.5\n90\t5\t7\t8\n135\t4.5\t6.5\t8.5\n';
    const r = parsePolar(text, 'mon bateau');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.polar.tws).toEqual([6, 10, 16]);
    expect(r.polar.twa).toEqual([45, 90, 135]);
    expect(polarSpeed(r.polar, 90, 10)).toBe(7);
    expect(r.polar.label).toBe('mon bateau');
  });
  it('reads a semicolon grid with decimal commas and CRLF', () => {
    const text = 'TWA\\TWS;6;10\r\n45;3,5;5,0\r\n90;5,5;7,25\r\n';
    const r = parsePolar(text, 'x');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.polar.speeds).toEqual([[3.5, 5], [5.5, 7.25]]);
  });
  it('reads the .pol header "twa/tws" in any case and with a zero row', () => {
    const text = 'twa/tws;4;8;12\n0;0;0;0\n40;2.5;4.5;5.5\n90;3.5;6;7\n180;2.5;4.5;6\n';
    const r = parsePolar(text, 'x');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.polar.twa).toEqual([0, 40, 90, 180]);
      expect(polarSpeed(r.polar, 20, 8)).toBeGreaterThan(0); // inside the table: interpolated from the zero row
    }
  });
  it('ignores blank lines and trailing separators', () => {
    const r = parsePolar('\nTWA\\TWS;6;10;\n\n45;3;5;\n90;4;6;\n\n', 'x');
    expect(r.ok).toBe(true);
  });
  const bad: [string, string, RegExp][] = [
    ['empty file', '', /vide/i],
    ['a single column of wind speeds', 'TWA\\TWS;6\n45;3\n90;4\n', /au moins deux vitesses de vent/i],
    ['a single angle', 'TWA\\TWS;6;10\n45;3;5\n', /au moins deux angles/i],
    ['a non numeric cell, named by line', 'TWA\\TWS;6;10\n45;3;abc\n90;4;6\n', /ligne 2.*« abc »/i],
    ['a ragged row', 'TWA\\TWS;6;10\n45;3\n90;4;6\n', /ligne 2.*colonnes/i],
    ['wind speeds out of order', 'TWA\\TWS;10;6\n45;3;5\n90;4;6\n', /vitesses de vent.*croissantes/i],
    ['angles out of order', 'TWA\\TWS;6;10\n90;3;5\n45;4;6\n', /angles.*croissants/i],
    ['an angle above 180', 'TWA\\TWS;6;10\n45;3;5\n200;4;6\n', /entre 0 et 180/i],
    ['a negative speed', 'TWA\\TWS;6;10\n45;3;-5\n90;4;6\n', /ligne 2.*négative/i],
    ['an absurd boat speed', 'TWA\\TWS;6;10\n45;3;500\n90;4;6\n', /ligne 2.*invraisemblable/i],
    ['a table with no speed at all', 'TWA\\TWS;6;10\n45;0;0\n90;0;0\n', /aucune vitesse/i]
  ];
  for (const [name, text, re] of bad) {
    it(`refuses ${name} with a French message`, () => {
      const r = parsePolar(text, 'x');
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(re);
    });
  }
});
