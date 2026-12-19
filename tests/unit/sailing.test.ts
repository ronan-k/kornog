import { describe, expect, it } from 'vitest';
import { pointOfSail, seaBulletin, tideExtremes, trueWindAngle } from '../../src/panels/sailing';

const H = 3600;

describe('tide turning points', () => {
  it('finds high and low water of a semi-diurnal tide within minutes', () => {
    // M2 tide: period 12.42 h, amplitude 2 m, high water at 3.3 h
    const time = Array.from({ length: 30 }, (_, i) => i * H);
    const level = time.map((t) => 2 * Math.cos((2 * Math.PI * (t / H - 3.3)) / 12.42));
    const ex = tideExtremes(time, level);
    expect(ex.map((e) => e.kind)).toEqual(['high', 'low', 'high', 'low', 'high']);
    expect(Math.abs(ex[0].t - 3.3 * H)).toBeLessThan(10 * 60);
    expect(ex[0].h).toBeCloseTo(2, 1);
    expect(Math.abs(ex[1].t - (3.3 + 6.21) * H)).toBeLessThan(10 * 60);
    expect(ex[1].h).toBeCloseTo(-2, 1);
  });

  it('skips gaps', () => {
    expect(tideExtremes([0, H, 2 * H], [1, null, 1])).toEqual([]);
  });
});

describe('sea bulletin', () => {
  it('summarises each local day with Beaufort force and the biggest swell', () => {
    const time = [0, 6, 12, 18, 24, 30].map((h) => h * H);
    const days = seaBulletin(
      {
        time,
        wind: [5, 8, 15, 6, 3, null],
        windDir: [270, 280, 260, 270, 90, null],
        gusts: [7, 11, 22, 8, 4, null],
        wave: [1, 1.5, 3, 2, 1, 1],
        swell: [0.8, 1.2, 2.1, 1.5, 0.7, 0.6],
        swellPeriod: [9, 10, 12, 11, 8, 8],
        swellDir: [280, 285, 290, 285, 280, 275]
      },
      0
    );
    expect(days).toHaveLength(2);
    expect(days[0]).toMatchObject({ day: '1970-01-01', windMin: 5, windMax: 15, gustMax: 22, force: 7, waveMax: 3, swellMax: 2.1, swellPeriod: 12, swellFrom: 290 });
    expect(days[0].windFrom).toBeGreaterThan(260);
    expect(days[0].windFrom).toBeLessThan(280);
    expect(days[1]).toMatchObject({ day: '1970-01-02', windMax: 3, force: 2 });
  });
});

describe('points of sail', () => {
  it('measures the wind angle from the heading on either tack', () => {
    expect(trueWindAngle(0, 0)).toBe(0);
    expect(trueWindAngle(0, 180)).toBe(180);
    expect(trueWindAngle(350, 30)).toBe(40);
    expect(trueWindAngle(30, 350)).toBe(40);
    expect(trueWindAngle(90, 270)).toBe(180);
  });

  it('names the point of sail', () => {
    expect(pointOfSail(20)).toBe('debout');
    expect(pointOfSail(50)).toBe('pres');
    expect(pointOfSail(90)).toBe('travers');
    expect(pointOfSail(130)).toBe('largue');
    expect(pointOfSail(170)).toBe('arriere');
  });
});
