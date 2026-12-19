import { describe, expect, it } from 'vitest';
import { bearing, destination, haversine, samplePolyline } from '../../src/tools/geo';

const PARIS = { lat: 48.8566, lon: 2.3522 };
const LYON = { lat: 45.764, lon: 4.8357 };

describe('great-circle helpers', () => {
  it('Paris to Lyon is about 392 km on an initial bearing of about 150.5°', () => {
    expect(Math.abs(haversine(PARIS, LYON) - 392)).toBeLessThanOrEqual(2);
    // Independent check: atan2(sin Δλ cos φ2, cos φ1 sin φ2 − sin φ1 cos φ2 cos Δλ) = 150.51°
    // (the rhumb line would be 151.4°, the final great-circle bearing 152.3°)
    expect(Math.abs(bearing(PARIS, LYON) - 150.5)).toBeLessThanOrEqual(1);
  });

  it('going 111.2 km due east from the equator lands about one degree of longitude further', () => {
    // One degree of arc on a 6371 km sphere is 6371 × π / 180 ≈ 111.195 km
    const p = destination({ lat: 0, lon: 10 }, 90, 111.195);
    expect(p.lat).toBeCloseTo(0, 4);
    expect(p.lon).toBeCloseTo(11, 2);
  });

  it('samples a polyline every N km and always keeps both ends', () => {
    const a = { lat: 0, lon: 0 };
    const b = { lat: 0, lon: 1 }; // ≈ 111.2 km
    const s = samplePolyline([a, b], 25);
    expect(s.map((x) => Math.round(x.distKm))).toEqual([0, 25, 50, 75, 100, 111]);
    expect(s[s.length - 1].lon).toBeCloseTo(1, 6);
  });
});
