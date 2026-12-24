import { describe, expect, it } from 'vitest';
import { bottomDepth, checkInput, FORCE_7_MS, leastReading, lineLength, planAnchor, realRatio, scopeRatio, stayEnd, stayTide, stayWind, swingRadius, tideOver, type Boat } from '../../src/tools/anchor-scope';

// Every expected figure below is worked out by hand in the comment beside it.
const KN = 1852 / 3600;
const H = 3600;
const paris = (local: string) => Date.parse(`${local}:00+01:00`) / 1000;
const boat: Boat = { lengthM: 10, draughtM: 1.8, bowM: 1.2, line: 'chain', aboardM: 60, sounder: 'surface', sensorM: null };

describe('depth of the water, from what the sounder shows', () => {
  it('from the surface: as read', () => expect(bottomDepth(4.2, boat)).toBeCloseTo(4.2));
  it('under the keel: the draught is added', () => expect(bottomDepth(2.4, { ...boat, sounder: 'keel' })).toBeCloseTo(4.2)); // 2.4 + 1.8
  it('under the sensor: its depth below the surface is added', () => expect(bottomDepth(3.7, { ...boat, sounder: 'sensor', sensorM: 0.5 })).toBeCloseTo(4.2));
  it('unknown when the offset is unknown: never taken as zero', () => {
    expect(bottomDepth(2.4, { ...boat, sounder: 'keel', draughtM: null })).toBeNull();
    expect(bottomDepth(2.4, { ...boat, sounder: 'sensor', sensorM: null })).toBeNull();
  });
});

describe('ratio for the strength of the gusts', () => {
  it.each([
    [5, 'chain', 4], [22, 'chain', 5], [27, 'chain', 5], [28, 'chain', 7], [33, 'chain', 7], [47, 'chain', 7],
    [5, 'mixed', 7], [27, 'mixed', 7], [28, 'mixed', 10]
  ] as const)('%s kn, %s: %s to 1', (kn, line, ratio) => expect(scopeRatio(kn * KN, line)).toBe(ratio));
  it('never shortens as the wind rises', () => {
    let last = 0;
    for (let kn = 0; kn < 70; kn++) {
      const { lengthM } = lineLength({ heightM: 8, gustMs: kn * KN, line: 'chain', boatM: 10 });
      expect(lengthM).toBeGreaterThanOrEqual(last);
      last = lengthM;
    }
  });
  it('says when the wind is beyond what the table covers', () => {
    expect(lineLength({ heightM: 5, gustMs: 47 * KN, line: 'chain', boatM: 10 }).beyond).toBe(false); // F9
    expect(lineLength({ heightM: 5, gustMs: 48 * KN, line: 'chain', boatM: 10 }).beyond).toBe(true); // F10
  });
});

describe('length to veer', () => {
  it('ratio times the height from the bottom to the bow, rounded up', () => {
    // 8.3 m x 5 = 41.5, up to 42; wind rule 21 + 10 = 31, shorter
    expect(lineLength({ heightM: 8.3, gustMs: 21 * KN, line: 'chain', boatM: 10 })).toMatchObject({ lengthM: 42, ratio: 5, by: 'ratio' });
  });
  it('does not add a metre to a whole number', () => expect(lineLength({ heightM: 8.4, gustMs: 21 * KN, line: 'chain', boatM: 10 }).lengthM).toBe(42)); // 8.4 x 5
  it('in shallow water, gusts in knots + length of the boat when that is longer', () => {
    // The two examples of the article: 16 kn and 10 m: 26 m; 33 kn and 10 m: 43 m
    expect(lineLength({ heightM: 5, gustMs: 16 * KN, line: 'chain', boatM: 10 })).toMatchObject({ lengthM: 26, by: 'wind' }); // 5 x 5 = 25
    expect(lineLength({ heightM: 5, gustMs: 33 * KN, line: 'chain', boatM: 10 })).toMatchObject({ lengthM: 43, by: 'wind' }); // 5 x 7 = 35
  });
  it('past 10 m, one and a half times the wind; past 15 m, twice', () => {
    expect(lineLength({ heightM: 11, gustMs: 40 * KN, line: 'chain', boatM: 10 }).lengthM).toBe(77); // 11 x 7 = 77 > 70
    expect(lineLength({ heightM: 11, gustMs: 27 * KN, line: 'chain', boatM: 16 }).lengthM).toBe(57); // 40.5 + 16 = 56.5 > 55
    expect(lineLength({ heightM: 15.2, gustMs: 27 * KN, line: 'chain', boatM: 24 }).lengthM).toBe(78); // 54 + 24 = 78 > 76
  });
  it('rope takes more than chain', () => expect(lineLength({ heightM: 8, gustMs: 20 * KN, line: 'mixed', boatM: 10 }).lengthM).toBe(56)); // 8 x 7
  it('the ratio really obtained is rounded down', () => expect(realRatio(30, 8.3)).toBe(3.6)); // 3.614
  it('3.66 is 3.6, not 3.7', () => expect(realRatio(30, 8.2)).toBe(3.6)); // 3.659
});

describe('rise and fall during the stay', () => {
  /** 6 m of range, high water at 0 h, 12 h period. */
  const level = (t: number) => 3 * Math.cos((2 * Math.PI * t) / (12 * H));
  it('rising tide: from low water up to the next high water', () => {
    const t = tideOver(level, 6 * H, 18 * H, 0, 0);
    expect(t.riseM).toBeCloseTo(6, 2);
    expect(t.fallM).toBeCloseTo(0, 2);
    expect(t.highAt).toBe(12 * H);
  });
  it('falling tide: nothing to gain before leaving, all to lose', () => {
    const t = tideOver(level, 0, 6 * H, 0, 0);
    expect(t.riseM).toBeCloseTo(0, 2);
    expect(t.fallM).toBeCloseTo(6, 2);
    expect(t.lowAt).toBe(6 * H);
  });
  it('mid-tide, leaving before high water: the level at the end counts', () => {
    // 9 h: 0 m; 11 h: 3 cos 30° = 2.598
    const t = tideOver(level, 9 * H, 11 * H, 0, 0);
    expect(t.riseM).toBeCloseTo(2.598, 2);
    expect(t.highAt).toBe(11 * H);
  });
  it('a clock error costs what the sea does meanwhile, and the height error comes on top, both ways', () => {
    // Mid-tide 9 h, 10 min early or late: 3 sin 5° = 0.261 m lower or higher. High water 3 m, low 3 m under.
    const t = tideOver(level, 9 * H, 21 * H, 10, 0.3);
    expect(t.riseM).toBeCloseTo(3 + 0.261 + 0.3, 2);
    expect(t.fallM).toBeCloseTo(3 + 0.261 + 0.3, 2);
    expect(t.marginM).toBeCloseTo(0.561, 2);
  });

  it('springs at Brest, night across midnight: against the published heights', () => {
    // Published: high 7.31 m on the 25th at 05:32, low 0.94 m at 11:57 the same day (coefficient 95 or so)
    const t = stayTide(48.383, -4.495, null, paris('2026-12-25T11:57'), paris('2026-12-25T18:30'));
    if (t.kind !== 'port') throw new Error(t.kind);
    expect(t.port).toBe('Brest');
    expect(t.riseM - t.marginM).toBeGreaterThan(5.8);
    expect(t.riseM - t.marginM).toBeLessThan(6.8);
    const night = stayTide(48.383, -4.495, null, paris('2026-12-24T23:20'), paris('2026-12-25T09:00'));
    if (night.kind !== 'port') throw new Error(night.kind);
    expect(Math.abs(night.highAt - paris('2026-12-25T05:32'))).toBeLessThanOrEqual(600);
    expect(night.riseM).toBeGreaterThan(6);
    expect(night.marginM).toBeGreaterThanOrEqual(0.3);
  });
  it('further from the port the error grows', () => {
    const [a, b] = [48.383, 48.3].map((lat) => stayTide(lat, -4.495, null, paris('2026-12-24T23:20'), paris('2026-12-25T09:00')));
    if (a.kind !== 'port' || b.kind !== 'port') throw new Error('port');
    expect(b.km).toBeGreaterThan(8);
    expect(b.heightErrorM).toBeCloseTo(0.5); // 30 cm + 2 cm x 9.2 km, to the next 10 cm
    expect(b.minutes).toBe(20); // 10 + 9.2, to the next 5
    expect(a.heightErrorM).toBeCloseTo(0.3);
  });

  const hours = Array.from({ length: 24 * 15 }, (_, i) => i * H);
  it('small tide in the model for the whole stay: negligible, its range still counted', () => {
    const t = stayTide(43.28, 5.35, { time: hours, level: hours.map((x) => 0.1 * Math.cos((2 * Math.PI * x) / (12.42 * H))) }, 10 * H, 20 * H);
    expect(t.kind).toBe('small');
    if (t.kind === 'small') expect(t.rangeM).toBeCloseTo(0.2, 1);
  });
  it('no sea level, or not for the whole stay: asks, never « no tide »', () => {
    expect(stayTide(43.28, 5.35, null, 0, 10 * H).kind).toBe('ask');
    const cut = hours.map((x) => (x > 15 * H ? null : 0.1));
    expect(stayTide(43.28, 5.35, { time: hours, level: cut }, 10 * H, 20 * H).kind).toBe('ask');
  });
  it('a real tide without a port, and enclosed waters: asks by hand', () => {
    expect(stayTide(36, -20, { time: hours, level: hours.map((x) => 2 * Math.cos(x / 7000)) }, 10 * H, 20 * H).kind).toBe('ask');
    expect(stayTide(47.638, -2.76, { time: hours, level: hours.map(() => 0) }, 0, 10 * H)).toMatchObject({ kind: 'ask', why: expect.stringMatching(/Morbihan/) });
  });
});

describe('wind of the stay', () => {
  const time = [0, 1, 2, 3, 4, 5].map((i) => i * H);
  it('the strongest gust of the stay, not of the day', () => {
    expect(stayWind({ time, speed: [5, 5, 5, 5, 5, 5], gust: [20, 8, 9, 10, 9, 30] }, 1.5 * H, 3.5 * H)).toEqual({ gustMs: 10, at: 3 * H, complete: true });
  });
  it('a missing hour makes it incomplete, no data makes it unknown', () => {
    expect(stayWind({ time, speed: [5, 5, 5, 5, 5, 5], gust: [8, 8, null, 9, 9, 9] }, H, 4 * H)).toMatchObject({ gustMs: 9, complete: false });
    expect(stayWind({ time, speed: [], gust: [] }, H, 4 * H)).toEqual({ gustMs: null, at: null, complete: false });
    expect(stayWind(null, H, 4 * H).gustMs).toBeNull();
  });
  it('a stay longer than the forecast is incomplete', () => expect(stayWind({ time, speed: [5, 5, 5, 5, 5, 5], gust: [8, 8, 8, 8, 8, 8] }, H, 10 * H).complete).toBe(false));
});

describe('swinging circle', () => {
  it('chain laid straight on a slope, plus the boat', () => {
    // sqrt(41² - 9²) = 40; + 10 m
    expect(swingRadius(41, 9, 10)).toBe(50);
  });
  it('rounded up', () => expect(swingRadius(30, 5, 10)).toBe(40)); // 29.58 + 10 = 39.58
  it('a chain shorter than the height does not reach the bottom', () => expect(swingRadius(5, 9, 10)).toBeNull());
});

describe('end of the stay', () => {
  const at = (iso: string) => Date.parse(iso) / 1000;
  it('tomorrow morning is 9 h by the clock of the place, across midnight', () => {
    expect(stayEnd('morning', at('2026-12-23T18:00:00+01:00'), 'Europe/Paris')).toBe(at('2026-12-24T09:00:00+01:00'));
    expect(stayEnd('morning', at('2026-12-23T18:00:00+01:00'), 'Europe/London')).toBe(at('2026-12-24T09:00:00Z'));
    expect(stayEnd('morning', at('2026-12-24T01:00:00+01:00'), 'Europe/Paris')).toBe(at('2026-12-24T09:00:00+01:00'));
    expect(stayEnd('morning', at('2026-12-24T08:00:00+01:00'), 'Europe/Paris')).toBe(at('2026-12-25T09:00:00+01:00'));
  });
  it('follows the change of clocks', () => expect(stayEnd('morning', at('2026-10-24T20:00:00+02:00'), 'Europe/Paris')).toBe(at('2026-10-25T09:00:00+01:00')));
  it('hours count from now', () => expect(stayEnd('4h', 1000, 'Europe/Paris')).toBe(1000 + 4 * H));
});

describe('what is typed', () => {
  it('takes a comma, a point, a unit', () => {
    expect(checkInput('depth', '4,2')).toEqual({ value: 4.2 });
    expect(checkInput('depth', ' 4.2 m ')).toEqual({ value: 4.2 });
  });
  it.each(['0', '-3', '300', 'abc', '4,2,1'])('refuses a depth of « %s » and says why', (text) => expect(checkInput('depth', text)).toEqual({ error: expect.stringMatching(/\d|chiffres/) }));
  it('empty is unknown, not zero', () => expect(checkInput('depth', '')).toEqual({ value: null }));
  it('a tide can add nothing, a bow is never at 40 m', () => {
    expect(checkInput('rise', '0')).toEqual({ value: 0 });
    expect(checkInput('bow', '40')).toHaveProperty('error');
  });
});

describe('the whole answer', () => {
  const base = { readingM: 4, boat, riseM: 3.1, fallM: 1, gustMs: 21 * KN as number | null, windComplete: true };
  it('depth + rise + bow, times the ratio', () => {
    const p = planAnchor(base)!;
    expect(p.heightM).toBeCloseTo(8.3); // 4 + 3.1 + 1.2
    expect(p.advised.lengthM).toBe(42); // 41.5
    expect(p.basis).toBe('forecast');
    expect(p.shortM).toBe(0);
  });
  it('and if it blows force 7: 33 knots', () => {
    const p = planAnchor(base)!;
    expect(FORCE_7_MS / KN).toBeCloseTo(33);
    expect(p.stronger).toMatchObject({ force: 7, lengthM: 59 }); // 8.3 x 7 = 58.1
  });
  it('already force 7: looks one force up; at force 9 the table ends', () => {
    expect(planAnchor({ ...base, gustMs: 30 * KN })!.stronger?.force).toBe(8);
    expect(planAnchor({ ...base, gustMs: 45 * KN })!.stronger).toBeNull();
  });
  it('wind unknown: counted for force 7, never as calm', () => {
    expect(planAnchor({ ...base, gustMs: null, windComplete: false })).toMatchObject({ basis: 'unknown-wind', advised: { lengthM: 59 }, stronger: null });
  });
  it('wind known for a part of the stay: at least force 7', () => {
    expect(planAnchor({ ...base, windComplete: false })).toMatchObject({ basis: 'partial-wind', advised: { lengthM: 59 } });
    // 40 kn, 8.3 m: 7 x 8.3 = 58.1; the stronger known gust is kept
    expect(planAnchor({ ...base, gustMs: 40 * KN, windComplete: false })!.gustMs / KN).toBeCloseTo(40);
  });
  it('not enough chain: what is missing and the ratio it really makes', () => {
    const p = planAnchor({ ...base, boat: { ...boat, aboardM: 30 } })!;
    expect(p.shortM).toBe(12); // 42 - 30
    expect(p.outM).toBe(30);
    expect(p.outRatio).toBe(3.6); // 30 / 8.3
  });
  it('the circle is drawn for low water, when the chain lies flattest', () => {
    // sqrt(42² - (3 + 1.2)²) = 41.79; + 10 = 51.79
    expect(planAnchor(base)!.radiusM).toBe(52);
  });
  it('least depth and margin under the keel', () => {
    expect(planAnchor(base)!.low).toMatchObject({ depthM: expect.closeTo(3), keelM: expect.closeTo(1.2), level: 'clear' }); // 4 - 1; 3 - 1.8
    expect(planAnchor({ ...base, fallM: 2 })!.low).toMatchObject({ keelM: expect.closeTo(0.2), level: 'thin' });
    expect(planAnchor({ ...base, fallM: 2.2 })!.low).toMatchObject({ level: 'aground' }); // exactly 0
    expect(planAnchor({ ...base, fallM: 5 })!.low).toMatchObject({ keelM: expect.closeTo(-2.8), level: 'aground' });
  });
  it('unknown fall or draught: the margin is unknown, not good', () => {
    expect(planAnchor({ ...base, fallM: null })!.low).toBeNull();
    expect(planAnchor({ ...base, boat: { ...boat, draughtM: null } })!.low).toMatchObject({ keelM: null, level: 'unknown' });
    // No boat floats there: the draught need not be known
    expect(planAnchor({ ...base, fallM: 4, boat: { ...boat, draughtM: null } })!.low).toMatchObject({ keelM: null, level: 'aground' });
    expect(planAnchor({ ...base, fallM: 3.8, boat: { ...boat, draughtM: null } })!.low).toMatchObject({ level: 'aground' });
    expect(planAnchor({ ...base, fallM: 3.5, boat: { ...boat, draughtM: null } })!.low).toMatchObject({ level: 'unknown' });
  });
  it('sounder under the keel: 2.2 m read is 4 m of water, same answer', () => {
    const p = planAnchor({ ...base, readingM: 2.2, boat: { ...boat, sounder: 'keel' } })!;
    expect(p.advised.lengthM).toBe(42);
    expect(p.low!.keelM).toBeCloseTo(1.2);
  });
  it('no answer while depth, rise, bow height or boat length is unknown', () => {
    expect(planAnchor({ ...base, riseM: null })).toBeNull();
    expect(planAnchor({ ...base, readingM: null })).toBeNull();
    expect(planAnchor({ ...base, boat: { ...boat, bowM: null } })).toBeNull();
    expect(planAnchor({ ...base, boat: { ...boat, lengthM: null } })).toBeNull();
  });
});

describe('a boat that touches', () => {
  // A tide of 6 h down: 3 m at 0 h, -3 m at 6 h, exact
  const level = (t: number) => 3 * Math.cos((Math.PI * t) / (6 * 3600));
  const span = (minutes: number, err: number) => tideOver(level, 0, 12 * 3600, minutes, err);
  it('the first moment the water left is under the draught, errors against the boat', () => {
    // 3 m may go: mid-tide, 3 h
    expect(span(0, 0).touchAt(3)! / 3600).toBeCloseTo(3, 1);
    // 10 min early and 0.3 m lower: sooner
    expect(span(10, 0.3).touchAt(3)! / 3600).toBeLessThan(2.8);
    expect(span(0, 0).touchAt(7)).toBeNull();
    expect(span(0, 0).touchAt(-1)).toBe(0);
  });
  it('the smallest reading to look for: draught, fall, and 50 cm under the keel, as the sounder counts', () => {
    const b = { ...boat, draughtM: 1.9 };
    expect(leastReading(b, 4.2)).toBeCloseTo(6.6);
    expect(leastReading({ ...b, sounder: 'keel' }, 4.2)).toBeCloseTo(4.7);
    expect(leastReading({ ...b, sounder: 'sensor', sensorM: 0.4 }, 4.2)).toBeCloseTo(6.2);
    expect(leastReading({ ...b, draughtM: null }, 4.2)).toBeNull();
  });
});
