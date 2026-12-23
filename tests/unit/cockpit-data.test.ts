import { describe, expect, it } from 'vitest';
import { beaufortName, indexAt, pressureTrend, quantisePlace, windStrip, modelText } from '../../src/ui/cockpit-data';

const H = 3600;
const T0 = 1_766_000_000; // any hour boundary
const hours = (n: number) => Array.from({ length: n }, (_, i) => T0 + i * H);

describe('indexAt', () => {
  it('finds the hour nearest to a time', () => {
    const t = hours(10);
    expect(indexAt(t, T0 + 3 * H + 600)).toBe(3);
    expect(indexAt(t, T0 + 3 * H + 2400)).toBe(4);
  });
  it('clamps before the start and after the end, and is -1 for no data', () => {
    expect(indexAt(hours(5), T0 - 10 * H)).toBe(0);
    expect(indexAt(hours(5), T0 + 99 * H)).toBe(4);
    expect(indexAt([], T0)).toBe(-1);
  });
});

describe('pressureTrend', () => {
  const p = [1010, 1011, 1012, 1013, 1014, 1015];
  it('compares with 3 h earlier and names a rise', () => {
    const r = pressureTrend(hours(6), p, T0 + 4 * H);
    expect(r.delta).toBeCloseTo(3, 6); // 1014 - 1011
    expect(r.label).toBe('en hausse');
  });
  it('names a fall, and a fast one from 4 hPa in 3 h', () => {
    const fall = [1020, 1019, 1018, 1015, 1014, 1013];
    expect(pressureTrend(hours(6), fall, T0 + 3 * H).label).toBe('en baisse rapide');
    expect(pressureTrend(hours(6), [1014, 1013, 1012, 1011.5, 1011, 1010.5], T0 + 3 * H).label).toBe('en baisse');
  });
  it('is stable under 1 hPa in 3 h', () => {
    expect(pressureTrend(hours(6), [1012, 1012.2, 1012.3, 1012.4, 1012.5, 1012.6], T0 + 4 * H).label).toBe('stable');
  });
  it('is unknown when there is no value 3 h earlier', () => {
    const r = pressureTrend(hours(6), p, T0 + 1 * H);
    expect(r.delta).toBeNull();
    expect(r.label).toBe('tendance inconnue');
  });
  it('is unknown with holes in the data', () => {
    expect(pressureTrend(hours(6), [1010, null, 1012, null, 1014, 1015], T0 + 3 * H).delta).toBeNull();
  });
});

describe('windStrip', () => {
  const time = hours(12);
  const speed = time.map((_, i) => i);
  const gust = time.map((_, i) => i * 1.5);
  const dir = time.map(() => 270);
  it('gives the next 6 hours starting at the current one', () => {
    const cells = windStrip({ time, windSpeed: speed, windGusts: gust, windDirection: dir }, T0 + 2 * H, 6);
    expect(cells).toHaveLength(6);
    expect(cells[0]).toMatchObject({ t: T0 + 2 * H, speed: 2, gust: 3, direction: 270 });
    expect(cells[5].t).toBe(T0 + 7 * H);
  });
  it('is shorter near the end of the data and empty with none', () => {
    expect(windStrip({ time, windSpeed: speed, windGusts: gust, windDirection: dir }, T0 + 10 * H, 6)).toHaveLength(2);
    expect(windStrip({ time: [], windSpeed: [], windGusts: [], windDirection: [] }, T0, 6)).toEqual([]);
  });
  it('keeps nulls as nulls', () => {
    const cells = windStrip({ time, windSpeed: [null, ...speed.slice(1)], windGusts: gust, windDirection: dir }, T0, 2);
    expect(cells[0].speed).toBeNull();
  });
});

describe('beaufortName', () => {
  it('names the scale in French', () => {
    expect(beaufortName(0)).toBe('Calme');
    expect(beaufortName(5)).toBe('Bonne brise');
    expect(beaufortName(7)).toBe('Grand frais');
    expect(beaufortName(12)).toBe('Ouragan');
    expect(beaufortName(99)).toBe('Ouragan');
  });
});

describe('quantisePlace', () => {
  it('snaps a moving GPS fix to a 0.05° cell so a request is reused for about 5 km', () => {
    expect(quantisePlace(48.3801, -4.4912)).toEqual({ lat: 48.4, lon: -4.5 });
    expect(quantisePlace(48.3799, -4.4799)).toEqual({ lat: 48.4, lon: -4.5 });
    expect(quantisePlace(48.3801, -4.4912)).toEqual(quantisePlace(48.3999, -4.4801));
  });
});

describe('modelText', () => {
  const sources = { segments: [{ label: 'AROME', from: 0, to: 7200 }, { label: 'ARPEGE Europe', from: 10800, to: 36000 }], runs: { AROME: Date.UTC(2026, 11, 22, 6) / 1000 } };
  it('names the model of the hour shown, with its run when known', () => {
    expect(modelText(sources, 3600)).toBe('AROME (run\u00a022/12, 06\u00a0UTC)');
    expect(modelText(sources, 20000)).toBe('ARPEGE Europe');
  });
  it('says it when the model is not known, or not yet', () => {
    expect(modelText(undefined, 0)).toBe('en cours d’identification');
    expect(modelText(null, 0)).toBe('mélange automatique d’Open-Meteo');
    expect(modelText(sources, 99999)).toBe('mélange automatique d’Open-Meteo');
  });
});

describe('a cockpit readout', () => {
  it('never parts a figure from its unit', async () => {
    const { keepTogether } = await import('../../src/ui/cockpit');
    expect(keepTogether('1 013 hPa')).toBe('1\u00a0013\u00a0hPa');
    expect(keepTogether('12')).toBe('12');
  });
});
