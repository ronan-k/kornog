import { describe, expect, it } from 'vitest';
import { bulletinVerdict, pointOfSail, seaBulletin, tideExtremes, trueWindAngle, type SeaSeries } from '../../src/panels/sailing';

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
    expect(days[0].windDirs).toHaveLength(1);
    expect(days[0].windDirs[0]).toBeGreaterThan(260);
    expect(days[0].windDirs[0]).toBeLessThan(280);
    expect(days[1]).toMatchObject({ day: '1970-01-02', windMax: 3, force: 2 });
  });
});

describe('sea bulletin: the wind is the one of the day, a gale by night is not lost', () => {
  const time = Array.from({ length: 24 }, (_, i) => i * H);
  const none = time.map(() => null);
  const night = (i: number) => i < 8 || i >= 17;
  const s: SeaSeries = { time, wind: time.map((_, i) => (night(i) ? 16 : 3)), windDir: time.map((_, i) => (night(i) ? 90 : i < 13 ? 180 : 292)), gusts: time.map((_, i) => (night(i) ? 24 : 6)), wave: none, swell: none, swellPeriod: none, swellDir: none };

  it('gives range, direction and gusts by day, and keeps force 7 of the night for the warning', () => {
    const [d] = seaBulletin(s, 0, 0, (t) => !night(t / H));
    expect(d).toMatchObject({ windMin: 3, windMax: 3, gustDay: 6, gustNight: 24, forceDay: 2, force: 7, gustMax: 24 });
    expect(d.windDirs.map(Math.round)).toEqual([180, 292]);
    expect(bulletinVerdict([d]).kind).toBe('strong');
  });
});

describe('sea bulletin across local midnight and daylight saving', () => {
  const series = (time: number[], wind: (number | null)[]): SeaSeries => ({
    time,
    wind,
    windDir: wind.map(() => 270),
    gusts: wind,
    wave: wind.map(() => 1),
    swell: wind.map(() => null),
    swellPeriod: wind.map(() => null),
    swellDir: wind.map(() => null)
  });
  const at = (iso: string) => Date.parse(iso) / 1000;

  it('splits days at local midnight for offsets east and west of UTC', () => {
    const time = [at('2027-01-10T21:00:00Z'), at('2027-01-10T23:30:00Z')];
    expect(seaBulletin(series(time, [5, 15]), 3600).map((d) => d.day)).toEqual(['2027-01-10', '2027-01-11']);
    expect(seaBulletin(series(time, [5, 15]), -18000).map((d) => d.day)).toEqual(['2027-01-10']);
    expect(seaBulletin(series(time, [5, 15]), 43200).map((d) => d.day)).toEqual(['2027-01-11']);
  });

  it('keeps the gale on the right day after the spring clock change in Paris', () => {
    // 00:30 local on 29 March is 22:30 UTC on the 28th (UTC+2 since that morning)
    const time = [at('2027-03-28T12:00:00Z'), at('2027-03-28T22:30:00Z')];
    const days = seaBulletin(series(time, [5, 15]), 'Europe/Paris', 3600);
    expect(days.map((d) => [d.day, d.force])).toEqual([
      ['2027-03-28', 3],
      ['2027-03-29', 7]
    ]);
  });
});

describe('bulletin verdict', () => {
  const day = (d: string, force: number | null) => ({ day: d, force }) as Parameters<typeof bulletinVerdict>[0][number];

  it('never calls unknown wind calm', () => {
    expect(bulletinVerdict([day('a', null), day('b', null)])).toEqual({ kind: 'no-wind' });
    expect(bulletinVerdict([day('a', 4), day('b', null)])).toEqual({ kind: 'partial', unknown: ['b'] });
  });

  it('flags force 7 days and still lists the unknown ones', () => {
    expect(bulletinVerdict([day('a', 7), day('b', null), day('c', 3)])).toEqual({ kind: 'strong', days: ['a'], unknown: ['b'] });
  });

  it('says calm only when every day has a forecast below force 7', () => {
    expect(bulletinVerdict([day('a', 6), day('b', 2)])).toEqual({ kind: 'calm' });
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
