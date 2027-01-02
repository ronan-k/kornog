import { describe, expect, it } from 'vitest';
import { BUILTIN_POLARS, DEFAULT_SAIL } from '../../src/tools/polars';
import { newMark, parseCourse, patchMark, template } from '../../src/race/course';
import { RaceSession } from '../../src/race/session';
import { fromLocal } from '../../src/race/plane';

const O = { lat: 47.55, lon: -3.0 };
const at = (x: number, y: number) => fromLocal(O, { x, y });
const banane = () => template('banane', { line: { pin: at(-50, 0), committee: at(50, 0) }, twd: 0, beatM: 1000, laps: 2 });
const session = () => new RaceSession({ storage: undefined, now: () => Date.UTC(2026, 6, 14), boat: () => ({ polar: BUILTIN_POLARS[1], sail: DEFAULT_SAIL }) });

describe('a buoy rounded on each lap', () => {
  it('moves on the later laps too, and only there', () => {
    const { marks } = banane();
    const windward = marks.filter((m) => m.kind === 'windward');
    const moved = at(200, 900);
    const first = patchMark(marks, windward[0].id, { at: moved }).filter((m) => m.kind === 'windward');
    expect(first.map((m) => m.at)).toEqual([moved, moved]);
    const second = patchMark(marks, windward[1].id, { at: moved }).filter((m) => m.kind === 'windward');
    expect(second.map((m) => m.at)).toEqual([windward[0].at, moved]);
  });

  it('is unknown on both laps once only its bearing is told', () => {
    const { marks } = banane();
    const id = marks.find((m) => m.kind === 'windward')!.id;
    const told = patchMark(marks, id, { at: null, brg: 20 });
    expect(told.filter((m) => m.kind === 'windward').map((m) => m.at)).toEqual([null, null]);
    const placed = patchMark(told, id, { at: at(100, 900) });
    expect(placed.filter((m) => m.kind === 'windward').map((m) => m.at)).toEqual([at(100, 900), at(100, 900)]);
    expect(placed.some((m) => m.brg !== undefined)).toBe(false);
  });

  it('does not join marks added by hand that have no position yet', () => {
    const marks = [newMark('waypoint'), newMark('waypoint')];
    expect(patchMark(marks, marks[0].id, { at: at(0, 500) })[1].at).toBeNull();
  });
});

describe('the next mark, given when it is known', () => {
  it('is added without ending the course, and can be taken back', () => {
    const s = session();
    s.setNextMark({ at: at(0, 500) });
    expect(s.data.course.marks).toMatchObject([{ kind: 'waypoint', open: true }]);
    s.undoNextMark();
    expect(s.data.course.marks).toEqual([]);
  });

  it('keeps a bearing alone, with no distance made up', () => {
    const s = session();
    s.setNextMark({ brg: 240 });
    expect(s.data.course.marks[0]).toMatchObject({ at: null, brg: 240 });
    expect(parseCourse(JSON.parse(JSON.stringify(s.data.course)))!.marks[0]).toMatchObject({ brg: 240, open: true });
  });

  it('leads past it to a next one not given yet', () => {
    const s = session();
    s.setNextMark({ at: at(0, 500) });
    s.moveLeg(1);
    expect(s.data.leg).toBe(1);
    s.setNextMark({ at: at(0, 0) });
    expect(s.data.course.marks).toHaveLength(2);
    expect(s.data.leg).toBe(1);
  });
});
