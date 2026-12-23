import { describe, expect, it } from 'vitest';
import { briefingRequest, buildBriefing, modelsFromResponse, type ModelWind } from '../../src/race/briefing';
import { TackWatch } from '../../src/race/tack-watch';

const H = 3600;
const model = (label: string, dirs: number[], speeds = dirs.map(() => 12)): ModelWind => ({ label, time: dirs.map((_, i) => i * H), dir: dirs, speed: speeds, gust: speeds.map((s) => s * 1.3) });

describe('briefing of the race window', () => {
  it('rotation across north, mean wind and gusts of each model', () => {
    const b = buildBriefing([model('AROME', [350, 0, 10], [10, 12, 14])], 0, 2 * H)!;
    expect(b.models[0].rotationDeg).toBeCloseTo(20, 1);
    expect(b.models[0].meanKn).toBeCloseTo(12, 1);
    expect(b.models[0].gustKn).toBeCloseTo(18.2, 1);
    expect(b.twd).toBeCloseTo(0, 0);
  });

  it('interpolates inside the hours and keeps only the window', () => {
    const b = buildBriefing([model('A', [0, 20, 90])], H / 2, H)!;
    expect(b.models[0].fromDir).toBeCloseTo(10, 0);
    expect(b.models[0].toDir).toBeCloseTo(20, 0);
  });

  it('the wind for the start is the models at the start, not the mean of the race', () => {
    // Persona re-test: models veering 230 to 310 over two hours gave 270 « for 09:00 »
    const b = buildBriefing([model('A', [230, 270, 310], [8, 10, 12]), model('B', [240, 280, 320], [10, 12, 14])], 0, 2 * H)!;
    expect(b.twd).toBeGreaterThan(270);
    expect(b.start.twd).toBeCloseTo(235, 0);
    expect(b.start.twsKn).toBeCloseTo(9, 5);
    expect(b.start.spreadDeg).toBeCloseTo(5, 0);
  });

  it('spread: how far the models are from their common mean', () => {
    const b = buildBriefing([model('A', [350, 350]), model('B', [10, 10]), model('C', [0, 0])], 0, H)!;
    expect(b.spreadDeg).toBeCloseTo(10, 0);
    expect(b.spreadKn).toBeCloseTo(0, 5);
  });

  it('says in which direction the models agree to turn', () => {
    expect(buildBriefing([model('A', [0, 12]), model('B', [0, 15])], 0, H)!.rotation).toBe('right');
    expect(buildBriefing([model('A', [0, -12]), model('B', [0, -9])], 0, H)!.rotation).toBe('left');
    expect(buildBriefing([model('A', [0, 12]), model('B', [0, -12])], 0, H)!.rotation).toBe('split');
    expect(buildBriefing([model('A', [0, 2]), model('B', [0, -1])], 0, H)!.rotation).toBe('steady');
  });

  it('leaves out a model with no data in the window', () => {
    const empty: ModelWind = { label: 'X', time: [0, H], dir: [null, null], speed: [null, null], gust: [null, null] };
    expect(buildBriefing([empty, model('A', [0, 0])], 0, H)!.models.map((m) => m.label)).toEqual(['A']);
    expect(buildBriefing([empty], 0, H)).toBeNull();
  });

  it('asks AROME and ARPEGE where they exist, global models everywhere', () => {
    expect(briefingRequest(47.5, -3, 0, H, 0).url).toContain('meteofrance_arome_france_hd');
    const far = briefingRequest(-34, 151, 0, H, 0);
    expect(far.url).not.toContain('arome');
    expect(far.url).toContain('ecmwf_ifs');
  });

  it('asks for the day after when the race ends in the last hour of the day', () => {
    const days = (toH: number) => Number(/forecast_days=(\d+)/.exec(briefingRequest(16, -61.5, 21 * H, toH * H, 20 * H).url)![1]);
    expect(days(23)).toBe(1);
    expect(days(23.5)).toBe(2);
    expect(days(25)).toBe(2);
  });

  it('reads the per-model columns of the answer', () => {
    const m = modelsFromResponse({ hourly: { time: [0, H], wind_speed_10m_a: [1, 2], wind_direction_10m_a: [3, 4], wind_gusts_10m_a: [5, null] } }, [{ api: 'a', label: 'A' }]);
    expect(m[0]).toEqual({ label: 'A', time: [0, H], speed: [1, 2], dir: [3, 4], gust: [5, null] });
  });
});

describe('wind read from the tacks being sailed', () => {
  const feed = (w: TackWatch, from: number, seconds: number, cog: number, kn = 5) => {
    const out = [];
    for (let i = 0; i < seconds; i++) {
      // ±3 degrees of helm
      const r = w.add((from + i) * 1000, cog + (i % 2 ? 3 : -3), kn, 0);
      if (r) out.push(r);
    }
    return out;
  };

  it('gives the bisector once both tacks have been steady', () => {
    const w = new TackWatch();
    expect(feed(w, 0, 60, 325)).toEqual([]);
    feed(w, 60, 8, 0, 2);
    const r = feed(w, 68, 40, 55);
    expect(r).toHaveLength(1);
    expect(r[0].twd).toBeCloseTo(10, 0);
    expect(r[0].angle).toBeCloseTo(90, 0);
  });

  it('is not fooled by a gybe or a bear-away', () => {
    const w = new TackWatch();
    feed(w, 0, 60, 210);
    expect(feed(w, 60, 60, 150)).toEqual([]);
    const v = new TackWatch();
    feed(v, 0, 60, 315);
    expect(feed(v, 60, 60, 225)).toEqual([]);
  });

  it('is not fooled by reaching along the line before the start', () => {
    // 328 then 089: 121 degrees apart, a bisector near the wind, but nobody tacks through 121 degrees
    const w = new TackWatch();
    feed(w, 0, 60, 328);
    expect(feed(w, 60, 60, 89)).toEqual([]);
  });

  it('forgets a first tack that is too old', () => {
    const w = new TackWatch();
    feed(w, 0, 60, 315);
    expect(feed(w, 400, 60, 45)).toEqual([]);
  });
});

it('keeps the swings that start and end hide', () => {
  const b = buildBriefing([model('AROME', [281, 318, 320, 312, 297]), model('B', [300, 300, 300, 300, 300])], 0, 4 * H)!;
  expect(b.models[0].leftDir).toBeCloseTo(281, 0);
  expect(b.models[0].rightDir).toBeCloseTo(320, 0);
  expect(b.swingDeg).toBeCloseTo(39, 0);
  // Across north, and with hours that do not fall on the even steps of the window
  const n = buildBriefing([model('A', [350, 340, 355, 15, 5, 0])], 0, 5 * H)!.models[0];
  expect([n.leftDir, n.rightDir].map(Math.round)).toEqual([340, 15]);
});

describe('the direction hour by hour', () => {
  it('gives the start, each full hour and the end, with the range of the models', () => {
    const b = buildBriefing([model('A', [350, 0, 10, 20]), model('B', [0, 10, 20, 30])], H / 2, 2.5 * H)!;
    expect(b.hours.map((x) => x.t / H)).toEqual([0.5, 1, 2, 2.5]);
    expect(b.hours[1].dir).toBeCloseTo(5, 0);
    expect([b.hours[1].leftDir, b.hours[1].rightDir].map(Math.round)).toEqual([0, 10]);
    expect(b.hours[1].kn).toBeCloseTo(12, 5);
    expect(b.hours[1].gustKn).toBeCloseTo(15.6, 5);
  });
  it('an hour no model gives a gust for has none, not zero', () => {
    const m = { ...model('A', [0, 0, 0]), gust: [null, null, null] };
    expect(buildBriefing([m], 0, 2 * H)!.hours.every((x) => x.gustKn === null)).toBe(true);
  });
});

it('a steady veer is a rotation, not oscillations; there and back is', () => {
  const veer = buildBriefing([model('A', [220, 245, 280, 306])], 0, 3 * H)!;
  expect(veer.rotation).toBe('right');
  expect(veer.rotationDeg).toBeCloseTo(86, 0);
  expect(veer.backDeg).toBeCloseTo(0, 0);
  const back = buildBriefing([model('A', [281, 318, 320, 312, 297])], 0, 4 * H)!;
  expect(back.backDeg).toBeCloseTo(23, 0);
});
