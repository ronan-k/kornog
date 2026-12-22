import { describe, expect, it } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { hasMarineData, knownWithoutNetwork, mergeWind } from '../../src/panels/marine';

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

describe('a place opened without network', () => {
  const now = Date.UTC(2026, 11, 23, 5) / 1000;
  it('still gives the tide and the stream, both computed on the device', () => {
    const at = (lat: number, lon: number) => knownWithoutNetwork({ lat, lon }, DEFAULT_UNITS, now, 'Europe/Paris')!.textContent!;
    expect(at(48.277, -4.596)).toMatch(/Sans réseau.*Marée à Brest.*Pleine mer.*Goulet de Brest.*Au plus faible/s);
    // No port near enough to the Raz: its stream alone
    expect(at(48.04, -4.75)).toMatch(/Sans réseau.*Raz de Sein.*Au plus faible/s);
  });
  it('has nothing to add far from any port', () => {
    expect(knownWithoutNetwork({ lat: 45.76, lon: 4.83 }, DEFAULT_UNITS, now, 'Europe/Paris')).toBeNull();
    expect(knownWithoutNetwork({ lat: 47, lon: -30 }, DEFAULT_UNITS, now, 'Europe/Paris')).toBeNull();
  });
});
