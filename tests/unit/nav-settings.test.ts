import { describe, expect, it } from 'vitest';
import { activeAlerts, DEFAULT_NAV, loadNavSettings, NAV_STORAGE_KEY, saveNavSettings } from '../../src/tools/nav-settings';

const mem = (initial?: string) => {
  const m = new Map<string, string>();
  if (initial !== undefined) m.set(NAV_STORAGE_KEY, initial);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe('nav settings', () => {
  it('uses the key kornog.nav.v1 and the documented defaults', () => {
    expect(NAV_STORAGE_KEY).toBe('kornog.nav.v1');
    expect(DEFAULT_NAV).toMatchObject({ xteNm: 0.2, windAlert: true, ownWind: null, arrivalNm: 0.05, wakeLock: true, headingUp: false });
  });
  it('round-trips', () => {
    const s = mem();
    saveNavSettings({ ...DEFAULT_NAV, xteNm: 0.5, headingUp: true }, s);
    expect(loadNavSettings(s)).toMatchObject({ xteNm: 0.5, headingUp: true });
  });
  it('falls back to defaults on garbage and clamps out-of-range values', () => {
    expect(loadNavSettings(mem('not json'))).toEqual(DEFAULT_NAV);
    const s = loadNavSettings(mem(JSON.stringify({ xteNm: -3, windKn: 'x', arrivalNm: 99, sound: 'yes' })));
    expect(s.xteNm).toBe(DEFAULT_NAV.xteNm);
    expect(s.ownWind).toBeNull();
    expect(s.arrivalNm).toBeLessThanOrEqual(1);
    expect(s.sound).toBe(DEFAULT_NAV.sound);
  });
});

describe('activeAlerts', () => {
  const LIMITS = { windKn: 20, gustKn: 25 };
  const base = { xteNm: 0, fixAgeMs: 1000, wind: null as { twsKn: number; gustKn: number | null } | null };
  it('is empty when all is well', () => {
    expect(activeAlerts(base, DEFAULT_NAV, LIMITS)).toEqual([]);
  });
  it('flags cross-track beyond the threshold on either side', () => {
    expect(activeAlerts({ ...base, xteNm: 0.25 }, DEFAULT_NAV, LIMITS)).toEqual(['xte']);
    expect(activeAlerts({ ...base, xteNm: -0.25 }, DEFAULT_NAV, LIMITS)).toEqual(['xte']);
    expect(activeAlerts({ ...base, xteNm: 0.15 }, DEFAULT_NAV, LIMITS)).toEqual([]);
  });
  it('flags a GPS fix older than 30 s', () => {
    expect(activeAlerts({ ...base, fixAgeMs: 31_000 }, DEFAULT_NAV, LIMITS)).toEqual(['gps']);
    expect(activeAlerts({ ...base, fixAgeMs: 29_000 }, DEFAULT_NAV, LIMITS)).toEqual([]);
  });
  it('flags forecast wind at or above the threshold', () => {
    expect(activeAlerts({ ...base, wind: { twsKn: 23, gustKn: null } }, DEFAULT_NAV, LIMITS)).toEqual(['wind']);
  });
  it('can report several at once', () => {
    expect(activeAlerts({ xteNm: 1, fixAgeMs: 60_000, wind: { twsKn: 30, gustKn: 40 } }, DEFAULT_NAV, LIMITS)).toEqual(['xte', 'gps', 'wind']);
  });
});
