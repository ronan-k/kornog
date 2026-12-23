import { describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/app';
import { attribute, clipSegments, modelsAt, runText, segmentAt, sourceText } from '../../src/panels/sources';

const T0 = Date.parse('2026-12-22T00:00:00Z') / 1000;
const time = Array.from({ length: 48 }, (_, i) => T0 + i * 3600);
const arome = time.map((_, i) => (i < 20 ? 5 + i / 100 : null));
const arpege = time.map((_, i) => 7 + i / 100);

describe('which model the automatic blend is made of', () => {
  // AROME for 20 h, three hours of blending, then ARPEGE
  const blend = time.map((_, i) => (i < 20 ? arome[i] : i < 23 ? 6.5 + i / 1000 : arpege[i]));
  const series = { meteofrance_arome_seamless: arome, meteofrance_arpege_europe: arpege };

  it('is read from exact equality, hour by hour', () => {
    const s = attribute(time, blend, series);
    expect(s.map((x) => x.label)).toEqual(['AROME', 'ARPEGE Europe']);
    expect(s[0].from).toBe(time[0]);
    // The hours blended between the two are not credited to the first
    expect(s[0].to).toBe(time[19]);
    expect(s[1].from).toBe(time[23]);
    expect(segmentAt(s, time[5])?.label).toBe('AROME');
    expect(segmentAt(s, time[21])).toBeNull();
  });

  it('is not guessed: a few equal values by chance name nobody', () => {
    const chance = blend.map((v, i) => (i % 9 === 0 ? v : (v ?? 0) + 0.5));
    expect(attribute(time, chance, series)).toEqual([]);
  });

  it('is told with its run and the hour it hands over', () => {
    const s = attribute(time, blend, series);
    const text = sourceText(s, { AROME: T0 + 3 * 3600 }, 'UTC');
    expect(text).toBe('AROME (run\u00a022/12, 03\u00a0UTC) jusqu’à mar. 22, 19 h, puis ARPEGE Europe');
    expect(runText(null)).toBe('');
  });
});

describe('the models behind a calculation over a few hours', () => {
  const blend = time.map((_, i) => (i < 20 ? arome[i] : i < 23 ? 6.5 + i / 1000 : arpege[i]));
  const segments = attribute(time, blend, { meteofrance_arome_seamless: arome, meteofrance_arpege_europe: arpege });

  it('keeps only the models met between the two hours, cut to them', () => {
    expect(clipSegments(segments, time[2], time[10]).map((s) => [s.label, s.from, s.to])).toEqual([['AROME', time[2], time[10]]]);
    expect(clipSegments(segments, time[15], time[30]).map((s) => s.label)).toEqual(['AROME', 'ARPEGE Europe']);
    expect(clipSegments(segments, time[47] + 7200, time[47] + 9000)).toEqual([]);
  });

  /** A client answering the blend, the models one by one and the run of each data set. */
  const ctxWith = (fail = false) =>
    ({
      client: {
        get: async (url: string) => {
          if (fail) throw new Error('offline');
          if (url.includes('meta.json')) return { data: { last_run_initialisation_time: T0, last_run_availability_time: T0 + 3600 }, stale: false, fetchedAt: (T0 + 7200) * 1000 };
          if (url.includes('models=')) return { data: { hourly: { time, wind_speed_10m_meteofrance_arome_seamless: arome, wind_speed_10m_meteofrance_arpege_europe: arpege } }, stale: false, fetchedAt: (T0 + 7200) * 1000 };
          return { data: { hourly: { time, wind_speed_10m: blend } }, stale: false, fetchedAt: (T0 + 7200) * 1000 };
        }
      }
    }) as unknown as AppContext;

  it('names the model and run of a departure read in AROME', async () => {
    expect(await modelsAt(ctxWith(), { lat: 47.5, lon: -3 }, time[2], time[8], 'UTC')).toBe('AROME (run\u00a022/12, 00\u00a0UTC)');
  });

  it('names nobody when the place forecast cannot be read', async () => {
    expect(await modelsAt(ctxWith(true), { lat: 47.5, lon: -3 }, time[2], time[8], 'UTC')).toBeNull();
  });
});
