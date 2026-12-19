import { describe, expect, it } from 'vitest';
import { hasMarineData, mergeWind } from '../../src/panels/marine';

type R = Parameters<typeof mergeWind>[0];
const H = 3600;
const sea = (start: number, n: number): R =>
  ({ timezone: 'Europe/Paris', utc_offset_seconds: 3600, hourly: { time: Array.from({ length: n }, (_, i) => start + i * H), wave_height: Array.from({ length: n }, () => 1) } }) as unknown as R;
const wind = (start: number, speeds: number[]): R =>
  ({
    timezone: 'Europe/Paris',
    utc_offset_seconds: 3600,
    hourly: {
      time: speeds.map((_, i) => start + i * H),
      wind_speed_10m: speeds,
      wind_direction_10m: speeds.map(() => 270),
      wind_gusts_10m: speeds.map((s) => s * 1.4)
    }
  }) as unknown as R;

describe('mergeWind', () => {
  it('copies wind onto matching sea hours', () => {
    const m = mergeWind(sea(0, 3), wind(0, [5, 6, 7]));
    expect(m.hourly.wind_speed_10m).toEqual([5, 6, 7]);
    expect(m.hourly.wave_height).toEqual([1, 1, 1]);
  });

  it('leaves null only where the wind series has no matching hour', () => {
    const m = mergeWind(sea(0, 3), wind(H, [6, 7]));
    expect(m.hourly.wind_speed_10m).toEqual([null, 6, 7]);
    expect(m.hourly.wind_direction_10m).toEqual([null, 270, 270]);
  });

  it('returns the sea data unchanged when the wind request failed', () => {
    const s = sea(0, 2);
    expect(mergeWind(s, null)).toBe(s);
    expect(mergeWind(s, null).hourly.wind_speed_10m).toBeUndefined();
  });

  it('does not count tide height alone as marine data', () => {
    const d = { hourly: { time: [0], sea_level_height_msl: [1.2] } } as unknown as R;
    expect(hasMarineData(d)).toBe(false);
  });
});
