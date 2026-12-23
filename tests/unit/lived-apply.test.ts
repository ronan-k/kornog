import { describe, expect, it } from 'vitest';
import { applyLived, livedOn, withoutLived } from '../../src/tools/lived-apply';
import { BUILTIN_POLARS, chooseBoat, defaultPrefs, loadPolarPrefs, polarSpeed, resolvePolar, sailSettings, savePolarPrefs, setPolarCell, tablePolar, totalEfficiency, type PolarPrefs } from '../../src/tools/polars';
import { assumptions } from '../../src/tools/routing/plan';

const boat = BUILTIN_POLARS[1];
const base = (): PolarPrefs => ({ ...defaultPrefs(), efficiency: 0.85, effDownwind: 0.9 });
const speed = (p: PolarPrefs, twa: number, kn: number) => polarSpeed(resolvePolar(p), twa, kn) * totalEfficiency(twa, kn, sailSettings(p));
const figures = [{ point: 'upwind' as const, from: 8, percent: 72 }, { point: 'reach' as const, from: 8, percent: 108 }];

class Mem {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
}

describe('the measured speed in every calculation', () => {
  it('sails at the measured share where there is one, and as the crew setting says elsewhere', () => {
    const p = applyLived(base(), figures, false);
    expect(livedOn(p)).toBe(true);
    expect(speed(p, 52, 12)).toBeCloseTo(polarSpeed(boat, 52, 12) * 0.72, 2);
    expect(speed(p, 52, 16)).toBeCloseTo(polarSpeed(boat, 52, 16) * 0.85, 2);
    expect(speed(p, 150, 12)).toBeCloseTo(polarSpeed(boat, 150, 12) * 0.85 * 0.9, 2);
  });

  it('never goes over the certificate unless told to', () => {
    expect(speed(applyLived(base(), figures, false), 90, 12)).toBeCloseTo(polarSpeed(boat, 90, 12), 2);
    expect(speed(applyLived(base(), figures, true), 90, 12)).toBeCloseTo(polarSpeed(boat, 90, 12) * 1.08, 2);
    expect(speed(applyLived(base(), [{ point: 'reach', from: 8, percent: 140 }], true), 90, 12)).toBeCloseTo(polarSpeed(boat, 90, 12) * 1.1, 2);
  });

  it('comes back to exactly what was there', () => {
    const before = { ...base(), reefTws: 18, reefFactor: 0.7 };
    expect(withoutLived(applyLived(before, figures, false))).toEqual(before);
    // Applied twice, the settings of the crew are still the ones that come back
    expect(withoutLived(applyLived(applyLived(before, figures, false), figures, true))).toEqual(before);
  });

  it('does not count a reef twice', () => {
    const p = applyLived({ ...base(), reefTws: 10, reefFactor: 0.7 }, figures, false);
    expect(speed(p, 52, 12)).toBeCloseTo(polarSpeed(boat, 52, 12) * 0.72, 2);
    expect(speed(p, 52, 16)).toBeCloseTo(polarSpeed(boat, 52, 16) * 0.85 * 0.7, 2);
  });

  it('belongs to one boat: another one gets the crew setting back', () => {
    const p = chooseBoat(applyLived(base(), figures, false), BUILTIN_POLARS[0]);
    expect(livedOn(p)).toBe(false);
    expect(p.efficiency).toBe(0.85);
    expect(chooseBoat(applyLived(base(), figures, false), boat).lived).toBeTruthy();
  });

  it('is kept in this browser, and a spoilt record gives the crew setting back', () => {
    const m = new Mem();
    const p = applyLived(base(), figures, false);
    savePolarPrefs(p, m);
    expect(resolvePolar(loadPolarPrefs(m))).toEqual(resolvePolar(p));
    savePolarPrefs({ ...p, lived: { ...p.lived!, cells: [[7]] as never } }, m);
    expect(loadPolarPrefs(m).lived ?? null).toBeNull();
    expect(loadPolarPrefs(m).efficiency).toBe(0.85);
  });

  it('leaves the table of the certificate alone: a cell edited while it is on is not multiplied twice', () => {
    const p = applyLived(base(), figures, false);
    expect(tablePolar(p).speeds).toEqual(boat.speeds);
    const row = boat.twa.indexOf(52);
    const col = boat.tws.indexOf(12);
    const edited = setPolarCell(p, tablePolar(p), row, col, 5);
    expect(resolvePolar(edited).speeds[row][col]).toBeCloseTo(5 * 0.72, 2);
  });

  it('is named wherever the boat of a calculation is, and in its assumptions', () => {
    const p = applyLived(base(), figures, false);
    expect(resolvePolar(p).label).toContain('vitesse mesurée');
    const text = assumptions({ calc: 'polar', profileLabel: 'X', imported: false, edited: false, settings: sailSettings(p), marginPct: 0, stepMin: 60, fetchedAt: 0, stale: false });
    expect(text.find((r) => r.label === 'Rendement')!.value).toContain('mesuré sur vos sorties');
  });
});
