import { describe, expect, it } from 'vitest';
import { liftDeg, meanDirection, shiftStats, twdFromHeading, twdFromTacks, tackOf } from '../../src/race/wind';

describe('wind from both close-hauled tacks', () => {
  it('is the bisector: 050 and 320 give a wind from 005', () => {
    const r = twdFromTacks(50, 320)!;
    expect(r.twd).toBeCloseTo(5, 6);
    expect(r.angle).toBeCloseTo(90, 6);
  });
  it('does not depend on the order, nor on which side of north', () => {
    expect(twdFromTacks(320, 50)!.twd).toBeCloseTo(5, 6);
    expect(twdFromTacks(355, 265)!.twd).toBeCloseTo(310, 6);
    expect(twdFromTacks(10, 280)!.twd).toBeCloseTo(325, 6);
    expect(twdFromTacks(200, 290)!.twd).toBeCloseTo(245, 6);
  });
  it('says which heading was which tack', () => {
    expect(twdFromTacks(50, 320)).toMatchObject({ starboard: 320, port: 50 });
  });
  it('refuses headings that cannot be two close-hauled tacks', () => {
    expect(twdFromTacks(50, 60)).toBeNull();
    expect(twdFromTacks(50, 230)).toBeNull();
    expect(twdFromTacks(0, 135)).toBeNull();
  });
});

describe('tacks and shifts', () => {
  it('wind on the right is starboard tack', () => {
    expect(tackOf(315, 0)).toBe('starboard');
    expect(tackOf(45, 0)).toBe('port');
    expect(tackOf(350, 35)).toBe('starboard');
  });
  it('wind from one heading and the tacking half-angle', () => {
    expect(twdFromHeading(320, 'starboard', 45)).toBeCloseTo(5, 6);
    expect(twdFromHeading(50, 'port', 45)).toBeCloseTo(5, 6);
  });
  it('mean across north', () => {
    expect(meanDirection([350, 10])).toBeCloseTo(0, 6);
    expect(meanDirection([355, 5, 15])).toBeCloseTo(5, 6);
    expect(meanDirection([])).toBeNull();
  });
  it('a veer lifts starboard tack and heads port tack', () => {
    expect(liftDeg('starboard', 10, 0)).toBeCloseTo(10);
    expect(liftDeg('port', 10, 0)).toBeCloseTo(-10);
    expect(liftDeg('starboard', 355, 5)).toBeCloseTo(-10);
  });
  it('range, and a steady rotation seen as a trend', () => {
    const H = 3_600_000;
    const s = shiftStats([0, 0.5, 1].map((h, i) => ({ t: h * H, twd: [355, 0, 5][i] })))!;
    expect(s.mean).toBeCloseTo(0, 6);
    expect(s.left).toBeCloseTo(355, 6);
    expect(s.right).toBeCloseTo(5, 6);
    expect(s.trendDegPerH).toBeCloseTo(10, 6);
    expect(shiftStats([{ t: 0, twd: 10 }])!.trendDegPerH).toBeNull();
  });
});
