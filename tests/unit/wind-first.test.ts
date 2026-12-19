import { describe, expect, it } from 'vitest';
import { dailySummary, pressureTrend, prepareMeteogram, type ForecastResponse } from '../../src/panels/meteogram';
import { DEFAULT_UNITS } from '../../src/data/units';

const H = 3600;
describe('pressure trend', () => {
  const time = Array.from({ length: 10 }, (_, i) => i * H);
  it('is stable under 1 hPa over 3 h', () => {
    expect(pressureTrend(time, [1010, 1010.2, 1010.4, 1010.6, 1010.8, 1011, 1011, 1011, 1011, 1011], 5 * H)?.label).toBe('stable');
  });
  it('names a fall and a fast fall', () => {
    expect(pressureTrend(time, [1015, 1015, 1015, 1015, 1014, 1013, 1012, 1012, 1012, 1012], 5 * H)).toMatchObject({ delta: -2, label: 'en baisse' });
    expect(pressureTrend(time, [1020, 1020, 1020, 1020, 1018, 1016, 1014, 1014, 1014, 1014], 6 * H)?.label).toBe('en forte baisse');
  });
  it('names a rise', () => {
    expect(pressureTrend(time, [1000, 1000, 1000, 1000, 1001, 1003, 1004, 1004, 1004, 1004], 6 * H)?.label).toBe('en hausse');
  });
  it('is null without data three hours back', () => {
    expect(pressureTrend(time, time.map(() => 1010), 1 * H)).toBeNull();
    expect(pressureTrend(time, time.map(() => null), 5 * H)).toBeNull();
  });
});

describe('daily summary leads with the wind', () => {
  it('keeps the strongest mean wind of the day with its direction', () => {
    const t0 = 1_800_000_000;
    const res = {
      latitude: 0, longitude: 0, timezone: 'UTC', utc_offset_seconds: 0,
      hourly: { time: [t0, t0 + H, t0 + 2 * H], wind_speed_10m: [3, 9, 5], wind_gusts_10m: [4, 12, 7], wind_direction_10m: [10, 250, 300] }
    } as unknown as ForecastResponse;
    const d = dailySummary(prepareMeteogram(res, DEFAULT_UNITS), 'UTC', 0)[0];
    expect(d.windDir).toBe(250);
    expect(d.wind).toBeCloseTo(9 * 1.943844, 3);
  });
});
