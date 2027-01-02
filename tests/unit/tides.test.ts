import { describe, expect, it } from 'vitest';
import { TIDE_PORTS } from '../../src/data/tide-ports';
import { brestCoefficients, coefficientAt, enclosedWater, wavesOutside, nearestPort, placeTides, portExtremes, shownPort, tidalLevel } from '../../src/data/tides';

const paris = (local: string, summer = false) => Date.parse(`${local}:00${summer ? '+02:00' : '+01:00'}`) / 1000;
const port = (name: string) => TIDE_PORTS.find((p) => p.name === name)!;
const H = 3600;

/** Day, published coefficient(s) in order of high water (maree.info, 2026, after the Shom). */
const PUBLISHED: [string, number[]][] = [
  ['2026-01-05', [96, 95]],
  ['2026-01-12', [36]],
  ['2026-01-19', [76, 79]],
  ['2026-02-10', [33, 28]],
  ['2026-02-19', [96, 97]],
  ['2026-03-13', [23]],
  ['2026-03-20', [103, 104]],
  ['2026-04-11', [26]],
  ['2026-04-18', [104, 105]],
  ['2026-05-25', [50, 51]],
  ['2026-06-16', [94, 95]],
  ['2026-07-07', [59, 56]],
  ['2026-08-13', [97, 100]],
  ['2026-09-06', [40, 41]],
  ['2026-09-28', [99, 99]],
  ['2026-10-19', [25]],
  ['2026-11-18', [35, 37]],
  ['2026-12-24', [91, 95]]
];

describe('tidal coefficient', () => {
  it('stays within 4 points of the published ones, springs and neaps, over a year', () => {
    const errors: number[] = [];
    for (const [day, published] of PUBLISHED) {
      const start = Date.parse(`${day}T00:00:00${day > '2026-03-29' && day < '2026-10-25' ? '+02:00' : '+01:00'}`) / 1000;
      const found = brestCoefficients(start, start + 24 * H);
      expect(found, day).toHaveLength(published.length);
      found.forEach((c, i) => errors.push(c.value - published[i]));
    }
    expect(errors.length).toBeGreaterThan(30);
    expect(Math.max(...errors.map(Math.abs))).toBeLessThanOrEqual(4);
    expect(errors.reduce((a, b) => a + Math.abs(b), 0) / errors.length).toBeLessThan(1.5);
  });

  it('gives a port the coefficient of the same tide at Brest, hours away', () => {
    // Published for the high waters of 24 December 2026 at Dunkerque and the night after
    expect(Math.abs(coefficientAt(51.048, 2.367, paris('2026-12-24T12:31'))! - 91)).toBeLessThanOrEqual(3);
    expect(Math.abs(coefficientAt(51.048, 2.367, paris('2026-12-25T01:02'))! - 95)).toBeLessThanOrEqual(3);
    expect(Math.abs(coefficientAt(43.395, -1.682, paris('2026-12-24T04:05'))! - 91)).toBeLessThanOrEqual(3);
  });

  it('has no meaning away from the French Channel and Atlantic coast', () => {
    expect(coefficientAt(43.28, 5.35, paris('2026-12-24T12:00'))).toBeNull();
    expect(coefficientAt(40.7, -74, paris('2026-12-24T12:00'))).toBeNull();
  });
});

describe('high and low waters of a port', () => {
  const cases: [string, string, 'high' | 'low', number][] = [
    ['Brest', '2026-12-25T05:32', 'high', 7.31],
    ['Brest', '2026-12-25T11:57', 'low', 0.94],
    ['Saint-Malo', '2026-12-25T07:41', 'high', 12.39],
    ['Saint-Malo', '2026-12-25T14:47', 'low', 1.36],
    ['La Rochelle-Pallice', '2026-12-25T05:20', 'high', 6.31],
    ['La Rochelle-Pallice', '2026-12-25T11:24', 'low', 0.85],
    ['Le Havre', '2026-12-25T11:21', 'high', 8.13],
    ['Le Havre', '2026-12-25T18:39', 'low', 1.07],
    ['Saint-Jean-de-Luz', '2026-12-25T04:55', 'high', 4.55]
  ];
  it.each(cases)('%s %s %s', (name, local, kind, height) => {
    const p = port(name);
    const t = paris(local);
    const near = portExtremes(p, t - 3 * H, t + 3 * H).filter((e) => e.kind === kind);
    expect(near).toHaveLength(1);
    expect(Math.abs(near[0].t - t) / 60).toBeLessThanOrEqual(p.minutes);
    expect(Math.abs(near[0].h - height)).toBeLessThan(0.25);
  });

  it('counts heights from chart datum', () => {
    const p = port('Brest');
    const t = paris('2026-12-25T05:32');
    expect(portExtremes(p, t - H, t + H)[0].h).toBeCloseTo(tidalLevel(p, portExtremes(p, t - H, t + H)[0].t) + 4.14, 2);
  });
});

describe('which tide a place gets', () => {
  it('takes the gauge nearby, and says how far', () => {
    const n = nearestPort(48.35, -4.6)!;
    expect(n.port.name).toBe('Brest');
    expect(n.km).toBeGreaterThan(5);
    expect(n.km).toBeLessThan(12);
    expect(nearestPort(48.82, -3.45)).toBeNull();
  });

  it('never lends a sea gauge to a gulf or a dammed river, where high water comes much later', () => {
    expect(enclosedWater(47.638, -2.76)).toMatch(/Morbihan/);
    expect(enclosedWater(48.53, -1.98)).toMatch(/Rance/);
    expect(enclosedWater(47.54, -2.91)).toBeNull();
    expect(placeTides(47.638, -2.76, [0, H, 2 * H], [0, 1, 0], 0, 2 * H).kind).toBe('none');
  });

  it('shifts the model series by half an hour: each value is the mean of the hour that follows', () => {
    const period = 12.42 * H;
    const time = Array.from({ length: 24 * 15 }, (_, i) => i * H);
    // High water at 5.0 h; the API stamps the mean of [T, T + 1 h] at T
    const level = time.map((t) => -0.4 + 2 * Math.cos((2 * Math.PI * (t + H / 2 - 5 * H)) / period));
    const tides = placeTides(36, -20, time, level, 0, 24 * H);
    if (tides.kind !== 'model') throw new Error(tides.kind);
    const high = tides.extremes.find((e) => e.kind === 'high')!;
    expect(Math.abs(high.t - 5 * H)).toBeLessThan(3 * 60);
    // The model's zero is not the local mean level: heights are told from the series' own mean
    expect(high.h).toBeCloseTo(2, 1);
    expect(Math.abs((tides.level[5] as number) - 2)).toBeLessThan(0.1);
  });

  it('says when the tide is too small to matter', () => {
    const time = Array.from({ length: 24 * 15 }, (_, i) => i * H);
    const level = time.map((t) => 0.1 * Math.cos((2 * Math.PI * t) / (12.42 * H)));
    // Minorca: no gauge, the model answers
    expect(placeTides(39.9, 4.3, time, level, 0, 24 * H)).toMatchObject({ kind: 'model', small: true });
    // Marseille has its own constants, and they say the same
    expect(placeTides(43.28, 5.35, time, level, 0, 24 * H)).toMatchObject({ kind: 'port', small: true });
  });

  it('shows the tide of an unverified port without letting it judge a depth', () => {
    expect(nearestPort(43.28, 5.35)).toBeNull();
    expect(shownPort(43.28, 5.35)!.port).toMatchObject({ name: 'Marseille', computed: true });
    expect(placeTides(43.28, 5.35, [], null, 0, 24 * H, nearestPort)).toMatchObject({ kind: 'none' });
    // A verified port in reach wins over a nearer unverified one
    expect(shownPort(43.389, -1.663)!.port.name).toBe('Saint-Jean-de-Luz');
  });

  it('gives a port tide even when the model has no sea level', () => {
    const t0 = paris('2026-12-24T00:00');
    const time = Array.from({ length: 48 }, (_, i) => t0 + i * H);
    const tides = placeTides(48.383, -4.495, time, null, t0, t0 + 48 * H);
    expect(tides.kind).toBe('port');
    expect(placeTides(36, -20, time, null, t0, t0 + 48 * H).kind).toBe('none');
  });
});

describe('wavesOutside: waters the wave model does not enter', () => {
  it('the roads of Brest, Arcachon, Thau, Berre, the Morbihan and the Rance', () => {
    for (const [lat, lon] of [[48.39, -4.49], [48.33, -4.42], [48.29, -4.27], [44.68, -1.15], [44.66, -1.17], [43.4, 3.62], [43.45, 5.1], [47.5687, -2.875], [48.53, -1.98]]) expect(wavesOutside(lat, lon), `${lat},${lon}`).toMatch(/large/);
  });
  it('not the sea in front of them', () => {
    for (const [lat, lon] of [[48.28, -4.6], [48.33, -4.75], [48.22, -4.49], [44.62, -1.27], [44.7, -1.27], [44.58, -1.24], [43.36, 3.66], [43.3, 3.55], [43.32, 5.1], [43.38, 4.93], [48.65, -2.03], [47.54, -2.91]]) expect(wavesOutside(lat, lon), `${lat},${lon}`).toBeNull();
  });
  it('the tide of Brest is still that of its gauge', () => expect(enclosedWater(48.39, -4.49)).toBeNull());
});
