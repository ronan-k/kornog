import { describe, expect, it } from 'vitest';
import { cellColours, contrast } from '../../src/panels/cell-colour';
import { buildColumns, compareRows, compareUrl, compareModels, gustAt, lastWithData, rainAt, tableModels, tableSeries, tableUrl } from '../../src/panels/table-model';
import { paletteIds, paletteStops } from '../../src/layers/palettes';

const H = 3600;
const TZ = 'Europe/Paris';
const MIDNIGHT = Date.parse('2026-12-21T23:00:00Z') / 1000;
const time = Array.from({ length: 48 }, (_, i) => MIDNIGHT + i * H);

describe('table columns', () => {
  it('has one per hour, or one every three local hours', () => {
    expect(buildColumns(time, 1, TZ, 47)).toHaveLength(48);
    const three = buildColumns(time, 3, TZ, 47);
    expect(three.map((c) => c.hour).slice(0, 9)).toEqual([0, 3, 6, 9, 12, 15, 18, 21, 0]);
  });
  it('stops where the model stops', () => {
    expect(buildColumns(time, 1, TZ, 20)).toHaveLength(21);
  });
  it('groups by local day', () => {
    const cols = buildColumns(time, 3, TZ, 47);
    expect(new Set(cols.map((c) => c.day))).toEqual(new Set(['2026-12-22', '2026-12-23']));
  });
});

describe('three-hour steps lose nothing that matters', () => {
  const cols = buildColumns(time, 3, TZ, 47);
  it('keep the strongest gust of the three hours', () => {
    const gust = Array<number | null>(48).fill(5);
    gust[7] = 20;
    expect(gustAt(gust, cols[3])).toBe(20); // 9 h covers 7, 8, 9 h
    expect(gustAt(gust, cols[4])).toBe(5);
  });
  it('add up the rain, and refuse a total with a hole in it', () => {
    const rain = Array<number | null>(48).fill(0);
    rain[7] = 1;
    rain[9] = 2;
    expect(rainAt(rain, cols[3])).toBe(3);
    rain[8] = null;
    expect(rainAt(rain, cols[3])).toBeNull();
  });
});

describe('table models', () => {
  it('puts Météo-France first in Brest, AROME leading, and leaves out models that do not cover it', () => {
    const ids = tableModels(48.38, -4.49).map((m) => m.id);
    expect(ids.slice(0, 4)).toEqual(['arome', 'arome_hd', 'arpege_europe', 'arpege_world']);
    expect(ids).not.toContain('jma_msm');
    expect(ids).toContain('ecmwf_ifs');
  });
  it('asks for one model in one request of ten series at most', () => {
    const u = new URL(tableUrl(tableModels(48.38, -4.49)[0], 48.38, -4.49));
    expect(u.searchParams.get('models')).toBe('meteofrance_arome_france');
    expect(u.searchParams.get('hourly')!.split(',').length).toBeLessThanOrEqual(10);
  });
  it('compares at most six models, one of them French, wind and gusts only', () => {
    const models = compareModels(48.38, -4.49);
    expect(models.length).toBeLessThanOrEqual(6);
    expect(models[0].id).toBe('arome');
    const u = new URL(compareUrl(models, 48.38, -4.49));
    expect(u.searchParams.get('hourly')).toBe('wind_speed_10m,wind_gusts_10m');
  });
  it('works far from Europe with global models only', () => {
    expect(compareModels(-35, 150).every((m) => m.region === null)).toBe(true);
    expect(compareModels(-35, 150).length).toBeGreaterThan(2);
  });
});

describe('where a model ends', () => {
  it('is the last hour with wind, whatever computed fields follow it', () => {
    const s = tableSeries({ timezone: TZ, utc_offset_seconds: 3600, hourly: { time, wind_speed_10m: time.map((_, i) => (i < 30 ? 5 : null)), is_day: time.map(() => 1) } });
    expect(lastWithData(s)).toBe(29);
    expect(s.pressure).toBeNull(); // not provided at all, as opposed to a hole
  });
  it('is told for each compared model', () => {
    const models = compareModels(48.38, -4.49).slice(0, 2);
    const hourly: Record<string, (number | null)[]> = { time };
    models.forEach((m, k) => {
      hourly[`wind_speed_10m_${m.pointApi}`] = time.map((_, i) => (i < 20 + k * 28 ? 5 + k : null));
      hourly[`wind_gusts_10m_${m.pointApi}`] = time.map(() => 9);
    });
    const rows = compareRows({ timezone: TZ, utc_offset_seconds: 3600, hourly }, models);
    expect(rows[0]).toMatchObject({ end: time[19], limited: false });
    expect(rows[1]).toMatchObject({ end: time[47], limited: true });
    expect(rows[0].wind.get(time[19])).toBe(5);
    expect(rows[0].wind.get(time[20])).toBeUndefined();
  });
});

describe('cell colours', () => {
  it('keep the text at 4.5:1 or better for every value of every palette used, light and dark', () => {
    for (const mode of ['default', 'cvd'] as const)
      for (const id of ['wind', 'waves', 'temperature', 'precipitation'].filter((x) => paletteIds().includes(x))) {
        const stops = paletteStops(id, mode);
        const lo = stops[0].value;
        const hi = stops[stops.length - 1].value;
        for (const surface of ['#ffffff', '#0d2434'])
          for (let k = 0; k <= 400; k++) {
            const c = cellColours(id, mode, lo + ((hi - lo) * k) / 400, surface);
            expect(contrast(c.background, c.color)).toBeGreaterThanOrEqual(4.5);
          }
      }
  });
});
