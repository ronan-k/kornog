import { describe, expect, it } from 'vitest';
import { KN_PER_MS } from '../../src/data/units';
import { bearing as initialBearing, haversine } from '../../src/tools/geo';
import { errorMessage, motionFromFix, type Fix } from '../../src/tools/position';

const fix = (lat: number, lon: number, t: number, extra: Partial<Fix> = {}): Fix => ({ lat, lon, t, accuracy: 8, speed: null, heading: null, ...extra });

describe('great-circle helpers', () => {
  it('one minute of latitude is one nautical mile (1852 m)', () => {
    expect(haversine({ lat: 48, lon: -4 }, { lat: 48 + 1 / 60, lon: -4 }) * 1000).toBeCloseTo(1852, -1);
  });
  it('bearings: north, east, south, west', () => {
    const o = { lat: 48, lon: -4 };
    expect(initialBearing(o, { lat: 49, lon: -4 })).toBeCloseTo(0, 3);
    expect(initialBearing(o, { lat: 48, lon: -3 })).toBeCloseTo(90, 0);
    expect(initialBearing(o, { lat: 47, lon: -4 })).toBeCloseTo(180, 3);
    expect(initialBearing(o, { lat: 48, lon: -5 })).toBeCloseTo(270, 0);
  });
});

describe('motionFromFix', () => {
  it('prefers the speed and heading the device reports', () => {
    const m = motionFromFix(fix(48, -4, 10_000, { speed: 3.0864, heading: 123 }), fix(47.9, -4, 0));
    expect(m.sogKt).toBeCloseTo(3.0864 * KN_PER_MS, 6);
    expect(m.sogKt).toBeCloseTo(6, 1); // 3.0864 m/s is 6 kt
    expect(m.cogDeg).toBe(123);
    expect(m.source).toBe('device');
  });
  it('computes SOG and COG from two fixes when the device gives none: 1 NM north in 10 min is 6 kt, 000°', () => {
    const a = fix(48, -4, 0);
    const b = fix(48 + 1 / 60, -4, 600_000);
    const m = motionFromFix(b, a);
    expect(m.sogKt).toBeCloseTo(6, 1);
    expect(m.cogDeg).toBeCloseTo(0, 1);
    expect(m.source).toBe('computed');
  });
  it('computes an easterly course', () => {
    const a = fix(48, -4, 0);
    const b = fix(48, -3.99, 120_000);
    expect(motionFromFix(b, a).cogDeg).toBeCloseTo(90, 0);
  });
  it('has no course when almost stopped (GPS jitter), but keeps a speed', () => {
    const m = motionFromFix(fix(48, -4, 5000, { speed: 0.1 }), null);
    expect(m.sogKt).toBeCloseTo(0.1 * KN_PER_MS, 6);
    expect(m.cogDeg).toBeNull();
    expect(m.moving).toBe(false);
  });
  it('ignores the device heading when the device reports it as NaN or negative', () => {
    expect(motionFromFix(fix(48, -4, 1000, { speed: 3, heading: Number.NaN }), null).cogDeg).toBeNull();
    expect(motionFromFix(fix(48, -4, 1000, { speed: 3, heading: -1 }), null).cogDeg).toBeNull();
  });
  it('gives nothing from a single fix with no device values', () => {
    const m = motionFromFix(fix(48, -4, 0), null);
    expect(m.sogKt).toBeNull();
    expect(m.cogDeg).toBeNull();
  });
  it('does not divide by zero when two fixes share a timestamp', () => {
    expect(motionFromFix(fix(48, -4, 5), fix(48.001, -4, 5)).sogKt).toBeNull();
  });
  it('normalises a heading of 360 to 0', () => {
    expect(motionFromFix(fix(48, -4, 0, { speed: 3, heading: 360 }), null).cogDeg).toBe(0);
  });
});

describe('errorMessage', () => {
  it('words each GeolocationPositionError in French with what to do', () => {
    expect(errorMessage(1)).toMatch(/refusé/);
    expect(errorMessage(1)).toMatch(/réglages/i);
    expect(errorMessage(2)).toMatch(/indisponible/);
    expect(errorMessage(3)).toMatch(/trop long|délai/i);
    expect(errorMessage(99)).toMatch(/position/);
  });
});
