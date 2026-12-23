import { describe, expect, it } from 'vitest';
import { KN_PER_MS } from '../../src/data/units';
import { DEFAULT_NAV, loadNavSettings, NAV_STORAGE_KEY, saveNavSettings } from '../../src/tools/nav-settings';
import { keepOuting, OUTING_MS, startOuting, windAt, windAlertText, windOver, windRule, windRuleText } from '../../src/tools/nav-wind';

const T0 = Date.UTC(2026, 11, 23, 9);
const mine = { window: { windMax: 18 / KN_PER_MS, gustMax: 24 / KN_PER_MS }, windowChosen: true };
const byDefault = { window: { windMax: 20 / KN_PER_MS, gustMax: 25 / KN_PER_MS }, windowChosen: false };
const mem = (v?: object) => {
  const m = new Map<string, string>(v ? [[NAV_STORAGE_KEY, JSON.stringify(v)]] : []);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, x: string) => void m.set(k, x) };
};
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');

describe('the wind limits of the navigation', () => {
  it('are « Mes limites », wind and gusts, and say whether they were chosen', () => {
    const r = windRule(DEFAULT_NAV, mine);
    expect([Math.round(r.windKn), Math.round(r.gustKn), r.from]).toEqual([18, 24, 'mine']);
    expect(windRule(DEFAULT_NAV, byDefault).from).toBe('default');
  });

  it('may be set apart for the outing, and go back to « Mes limites » a day after it', () => {
    const apart = { ...DEFAULT_NAV, ownWind: { windKn: 15, gustKn: 20, seenMs: T0 } };
    expect(windRule(apart, mine)).toEqual({ windKn: 15, gustKn: 20, from: 'outing' });
    expect(startOuting(apart, T0 + OUTING_MS - 1).ownWind).not.toBeNull();
    expect(startOuting(apart, T0 + OUTING_MS + 1).ownWind).toBeNull();
    // A long passage is one outing: it counts from the last time it was sailed
    const later = keepOuting(apart, T0 + 3 * OUTING_MS);
    expect(startOuting(later, T0 + 3 * OUTING_MS + 1000).ownWind).toMatchObject({ windKn: 15, gustKn: 20 });
  });

  it('keep the threshold chosen before there was one set: same figure for wind and gusts, without an end', () => {
    const s = loadNavSettings(mem({ xteNm: 0.3, windKn: 28 }));
    expect(windRule(s, mine)).toEqual({ windKn: 28, gustKn: 28, from: 'kept' });
    expect(windRule(startOuting(s, T0 + 100 * OUTING_MS), mine).from).toBe('kept');
    expect(s.xteNm).toBe(0.3);
    // The old default was nobody's choice
    expect(loadNavSettings(mem({ windKn: 22 })).ownWind).toBeNull();
    expect(loadNavSettings(mem({ windKn: 'x' })).ownWind).toBeNull();
  });

  it('do not bring the old threshold back once « Mes limites » was chosen', () => {
    const store = mem({ windKn: 28 });
    saveNavSettings({ ...loadNavSettings(store), ownWind: null }, store);
    expect(loadNavSettings(store).ownWind).toBeNull();
  });

  it('are crossed by the mean wind or by the gusts, each against its own', () => {
    const limits = { windKn: 20, gustKn: 25 };
    expect(windOver({ twsKn: 21, gustKn: 24 }, limits)).toEqual({ wind: true, gust: false });
    expect(windOver({ twsKn: 15, gustKn: 26 }, limits)).toEqual({ wind: false, gust: true });
    // 22 kn of gusts on 15 of wind: under both
    expect(windOver({ twsKn: 15, gustKn: 22 }, limits)).toBeNull();
    expect(windOver({ twsKn: 15, gustKn: null }, limits)).toBeNull();
    expect(windOver(null, limits)).toBeNull();
  });

  it('crossed, are told in one short line: what, when, against which limit', () => {
    const limits = { windKn: 20, gustKn: 25 };
    expect(plain(windAlertText({ twsKn: 15, gustKn: 27 }, limits, '23:00'))).toBe('Rafales de 27 nd prévues vers 23:00, limite 25 nd.');
    expect(plain(windAlertText({ twsKn: 22, gustKn: 24 }, limits, '23:00'))).toBe('Vent de 22 nd prévu vers 23:00, limite 20 nd.');
    expect(plain(windAlertText({ twsKn: 22, gustKn: 30 }, limits, '23:00'))).toBe('Vent de 22 nd, rafales 30 nd prévus vers 23:00, limites 20 et 25 nd.');
  });

  it('are told in words', () => {
    expect(plain(windRuleText({ windKn: 18, gustKn: 24, from: 'mine' }, true))).toBe('Alerte vent : active à 18 nd, rafales 24 nd');
    expect(plain(windRuleText({ windKn: 28, gustKn: 28, from: 'kept' }, true))).toBe('Alerte vent : active à 28 nd, vent ou rafales');
    expect(plain(windRuleText({ windKn: 18, gustKn: 24, from: 'mine' }, false))).toBe('Alerte vent : coupée');
  });
});

describe('the forecast wind of now', () => {
  const at = (h: number) => (T0 + h * 3_600_000) / 1000;
  const series = { time: [0, 1, 2].map(at), speed: [5, 6, 7], gust: [8, null, 10], dir: [270, 280, 290] };
  it('is that of the nearest hour, as time goes on', () => {
    expect(windAt(series, T0)).toMatchObject({ dirFrom: 270, atMs: T0 });
    expect(windAt(series, T0)!.gustKn).toBeCloseTo(8 * KN_PER_MS);
    expect(windAt(series, T0 + 0.6 * 3_600_000)).toMatchObject({ gustKn: null, atMs: T0 + 3_600_000 });
  });
  it('is unknown past the end of the forecast', () => {
    expect(windAt(series, T0 + 5 * 3_600_000)).toBeNull();
    expect(windAt(null, T0)).toBeNull();
  });
});
