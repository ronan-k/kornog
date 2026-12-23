import { describe, expect, it } from 'vitest';
import { courseLegs, courseOptions, parseCourse, pointOfSail, sailHint, template, trackRounding, type Course, type Rounding } from '../../src/race/course';
import { fromLocal, toLocal } from '../../src/race/plane';
import type { LineEnd } from '../../src/race/line';

const O = { lat: 47.55, lon: -3.0 };
const end = (x: number, y: number): LineEnd => ({ ...fromLocal(O, { x, y }), acc: 3, at: 0, by: 'gps' });
const line = { pin: end(-50, 0), committee: end(50, 0) };
const xy = (p: { lat: number; lon: number } | null) => toLocal(O, p!);

describe('course templates', () => {
  it('banane, two laps: windward, gate, windward, finish on the start line', () => {
    const c = template('banane', { line, twd: 0, beatM: 1000, laps: 2 });
    expect(c.marks.map((m) => m.kind)).toEqual(['windward', 'gate', 'windward', 'finish']);
    expect(xy(c.marks[0].at).x).toBeCloseTo(0, 0);
    expect(xy(c.marks[0].at).y).toBeCloseTo(1000, 0);
    // The gate is square to the wind, left end first, and set above the line
    expect(xy(c.marks[1].at).x).toBeLessThan(0);
    expect(xy(c.marks[1].at2 ?? null).x).toBeGreaterThan(0);
    expect(xy(c.marks[1].at).y).toBeGreaterThan(0);
    // Both ends of the finish are the start line's
    expect(xy(c.marks[3].at).x).toBeCloseTo(-50, 0);
    expect(xy(c.marks[3].at2 ?? null).x).toBeCloseTo(50, 0);
  });

  it('triangle: the reach mark is on the left, 45 degrees down from the windward mark', () => {
    const c = template('triangle', { line, twd: 0, beatM: 1000, laps: 1 });
    expect(c.marks.map((m) => m.kind)).toEqual(['windward', 'reach', 'leeward', 'windward', 'finish']);
    expect(xy(c.marks[1].at).x).toBeCloseTo(-500, 0);
    expect(xy(c.marks[1].at).y).toBeCloseTo(500, -1);
  });

  it('triangle: sails the laps asked, and one when one is', () => {
    const c = template('triangle', { line, twd: 0, beatM: 1000, laps: 2 });
    expect(c.marks.map((m) => m.kind)).toEqual(['windward', 'reach', 'leeward', 'windward', 'reach', 'leeward', 'windward', 'finish']);
  });

  it('turns with the wind', () => {
    const c = template('banane', { line, twd: 90, beatM: 1000, laps: 1 });
    expect(xy(c.marks[0].at).x).toBeCloseTo(1000, 0);
  });
});

describe('legs', () => {
  it('bearing, distance, wind angle and point of sail of each leg', () => {
    const c = template('triangle', { line, twd: 0, beatM: 1000, laps: 1 });
    const legs = courseLegs(c, line, 0);
    expect(legs[0]).toMatchObject({ point: 'près' });
    expect(legs[0].distM).toBeCloseTo(1000, 0);
    expect(legs[0].bearing % 360).toBeCloseTo(0, 0);
    // From the windward mark to the reach mark: course 225, wind 0 → 135 degrees
    expect(legs[1].bearing).toBeCloseTo(225, 0);
    expect(Math.abs(legs[1].twa!)).toBeCloseTo(135, 0);
    expect(legs[1].point).toBe('largue');
    // Wind on the right side: starboard tack
    expect(legs[1].twa!).toBeGreaterThan(0);
  });

  it('skips marks not placed yet, and has no wind angle without wind', () => {
    const c: Course = { name: 'x', marks: [{ id: 'a', kind: 'windward', side: 'port', at: null }, { id: 'b', kind: 'finish', side: 'port', at: fromLocal(O, { x: 0, y: 500 }) }] };
    const legs = courseLegs(c, line, null);
    expect(legs[0].distM).toBeNaN();
    expect(legs[1].distM).toBeCloseTo(500, 0);
    expect(legs[1].twa).toBeNull();
  });

  it('names the points of sail', () => {
    expect([30, 60, 90, 125, 150, 175].map(pointOfSail)).toEqual(['près', 'bon plein', 'travers', 'largue', 'grand largue', 'vent arrière']);
  });

  it('hints at sails from the wind angle and strength', () => {
    expect(sailHint(40, 12)).toMatch(/génois/i);
    expect(sailHint(140, 12)).toMatch(/spi/i);
    expect(sailHint(140, 30)).toMatch(/sans spi/i);
    expect(sailHint(40, 24)).toMatch(/ris/i);
  });
});

describe('saved courses', () => {
  it('reads back what was written and refuses rubbish', () => {
    const c = template('banane', { line, twd: 0, beatM: 800, laps: 1 });
    expect(parseCourse(JSON.parse(JSON.stringify(c)))).toEqual(c);
    expect(parseCourse({ name: 'x', marks: 'no' })).toBeNull();
    expect(parseCourse({ name: 'x', marks: [{ id: 'a', kind: 'moon', side: 'port', at: null }] })).toBeNull();
    expect(parseCourse({ name: 'x', marks: [{ id: 'a', kind: 'reach', side: 'port', at: { lat: 100, lon: 0 } }] })).toBeNull();
  });
});

describe('rounding a mark', () => {
  const run = (ds: number[]) => {
    let r: Rounding = { minM: Infinity, rounded: false };
    for (const d of ds) r = trackRounding(r, d, 60);
    return r.rounded;
  };
  it('counts once the boat was close and is leaving', () => {
    expect(run([200, 100, 40, 15, 20, 45])).toBe(true);
  });
  it('not on the way in, nor for a pass too far away, nor on GPS noise at the mark', () => {
    expect(run([200, 100, 40, 15])).toBe(false);
    expect(run([200, 90, 120, 200])).toBe(false);
    expect(run([200, 40, 15, 20, 24])).toBe(false);
  });
});

it('gate: the leg can go to either end, the closer one is named', () => {
  const c = template('banane', { line, twd: 0, beatM: 1000, laps: 1 });
  expect(courseOptions(c.marks.find((m) => m.kind === 'gate') ?? c.marks[0]).length).toBeGreaterThan(0);
  const gate = template('banane', { line, twd: 0, beatM: 1000, laps: 2 }).marks[1];
  expect(courseOptions(gate)).toHaveLength(2);
});

describe('the sail line of a leg', () => {
  it('a mark dead upwind is a beat, not a course at 0° to the wind (persona re-test)', async () => {
    const { legSail } = await import('../../src/race/ui-course');
    expect(legSail(0, 10)).toBe('Génois léger ou medium, au près en tirant des bords (marque à 0° du vent)');
    expect(legSail(-90, 10)).toBe('Code 0, ou génois (90° du vent)');
  });
});
