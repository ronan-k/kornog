import { describe, expect, it } from 'vitest';
import { NARROWS } from '../../src/data/stream-atlas';
import { narrowsNear, strongestStream, streamAt } from '../../src/data/streams';

const KN = 1.943844;
const paris = (local: string) => Date.parse(`${local}:00+01:00`) / 1000;
const named = (name: string) => NARROWS.find((n) => n.name === name)!;

describe('tidal streams in the narrows', () => {
  it('finds the narrows near a place, and none in the open sea', () => {
    expect(narrowsNear(48.383, -4.495)?.name).toBe('Goulet de Brest');
    expect(narrowsNear(48.04, -4.75)?.name).toBe('Raz de Sein');
    expect(narrowsNear(47.0, -6.0)).toBeNull();
  });

  it('knows some narrows it has no figures for, and says nothing false about them', () => {
    const n = narrowsNear(47.55, -2.91)!;
    expect(n.name).toMatch(/Morbihan/);
    expect(streamAt(n, paris('2026-12-25T05:00'))).toBeNull();
    expect(strongestStream(n, paris('2026-12-25T00:00'), paris('2026-12-26T00:00'))).toBeNull();
  });

  it('gives several knots in the Goulet at springs, where the ocean model shows 0.4', () => {
    const top = strongestStream(named('Goulet de Brest'), paris('2026-12-25T00:00'), paris('2026-12-26T00:00'))!;
    expect(top.speed * KN).toBeGreaterThan(2.5);
    expect(top.speed * KN).toBeLessThan(6);
  });

  it('runs harder at springs than at neaps', () => {
    for (const n of NARROWS.filter((x) => x.atlas)) {
      const spring = strongestStream(n, paris('2026-12-25T00:00'), paris('2026-12-26T00:00'))!;
      const neap = strongestStream(n, paris('2026-11-18T00:00'), paris('2026-11-19T00:00'))!;
      expect(spring.speed, n.name).toBeGreaterThan(neap.speed * 1.4);
    }
  });

  it('turns between flood and ebb', () => {
    const n = named('Goulet de Brest');
    // High water at Brest on 25 December 2026: 05:32. The flood sets east three hours before, the ebb west three hours after
    const flood = streamAt(n, paris('2026-12-25T02:30'))!;
    const ebb = streamAt(n, paris('2026-12-25T08:30'))!;
    expect(Math.sin((flood.to * Math.PI) / 180)).toBeGreaterThan(0.5);
    expect(Math.sin((ebb.to * Math.PI) / 180)).toBeLessThan(-0.5);
  });

  it('has a value at every hour, between two tides too', () => {
    const n = named('Raz de Sein');
    for (let t = paris('2026-12-20T00:00'); t < paris('2026-12-28T00:00'); t += 1800) expect(streamAt(n, t)).not.toBeNull();
  });
});
