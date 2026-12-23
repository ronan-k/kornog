import { describe, expect, it } from 'vitest';
import { newMark } from '../../src/race/course';
import { courseCodeOf, courseUrl, decodeCourse, encodeCourse, MAX_CODE, type SharedCourse } from '../../src/race/link';
import { distanceM } from '../../src/race/plane';

const at = (lat: number, lon: number) => ({ lat, lon });
const course: SharedCourse = {
  name: 'Banane du samedi',
  notes: 'VHF 72. Réclamations avant 18 h ⛵',
  sequence: '5410',
  startAt: Date.UTC(2026, 11, 26, 13, 0),
  line: { pin: at(47.53, -3.0208), committee: at(47.53, -3.0192) },
  marks: [
    { ...newMark('windward', at(47.5433, -3.02)), side: 'port' },
    { ...newMark('gate', at(47.5313, -3.0205), at(47.5313, -3.0195)) },
    { ...newMark('waypoint', at(47.54, -3.01)), side: 'starboard' },
    newMark('reach'),
    { ...newMark('finish', at(47.53, -3.0208), null) }
  ],
  writtenAt: Date.UTC(2026, 11, 25, 17, 12),
  rev: 3
};
const read = (code: string) => {
  const r = decodeCourse(code);
  if (!r.ok) throw new Error(r.error);
  return r.course;
};

describe('a course in a link', () => {
  it('comes back whole: marks in order, sides, line, start, notes, date and version', () => {
    const c = read(encodeCourse(course));
    expect(c).toMatchObject({ name: course.name, notes: course.notes, sequence: '5410', startAt: course.startAt, writtenAt: course.writtenAt, rev: 3 });
    expect(c.marks.map((m) => [m.kind, m.side])).toEqual(course.marks.map((m) => [m.kind, m.side]));
    c.marks.forEach((m, i) => {
      const o = course.marks[i];
      expect(Boolean(m.at)).toBe(Boolean(o.at));
      if (m.at) expect(distanceM(m.at, o.at!)).toBeLessThan(1);
    });
    expect(distanceM(c.marks[1].at2!, course.marks[1].at2!)).toBeLessThan(1);
    expect(distanceM(c.line!.committee, course.line!.committee)).toBeLessThan(1);
    expect(new Set(c.marks.map((m) => m.id)).size).toBe(5);
  });

  it('stays short, and everything of it is after the # that no server sees', () => {
    const url = courseUrl(encodeCourse(course), 'https://example.org/kornog/?c=47.5,-3,9#old');
    expect(url.length).toBeLessThan(220);
    expect(url).toMatch(/^https:\/\/example\.org\/kornog\/#regate=[\w-]+$/);
    expect(courseCodeOf(new URL(url).hash)).toBe(encodeCourse(course));
    expect(courseCodeOf('#other')).toBeNull();
    expect(courseCodeOf('')).toBeNull();
  });

  it('without a line or a start says so, across the date line as well', () => {
    const c = read(encodeCourse({ ...course, line: null, startAt: null, marks: [newMark('waypoint', at(-18, 179.9999)), newMark('waypoint', at(-18, -179.9999))] }));
    expect(c.line).toBeNull();
    expect(c.startAt).toBeNull();
    expect(distanceM(c.marks[0].at!, c.marks[1].at!)).toBeLessThan(30);
  });
});

describe('a link that cannot be trusted', () => {
  const code = encodeCourse(course);
  it('cut, changed or lengthened anywhere, it is refused', () => {
    for (let i = 0; i < code.length; i++) {
      expect(decodeCourse(code.slice(0, i)).ok, `cut at ${i}`).toBe(false);
      const other = code[i] === 'A' ? 'B' : 'A';
      const changed = decodeCourse(code.slice(0, i) + other + code.slice(i + 1));
      // The last character may hold bits that carry nothing
      if (changed.ok) expect(i).toBe(code.length - 1);
    }
    expect(decodeCourse(`${code}AAAA`).ok).toBe(false);
  });
  it('random or huge text never throws and is never a course', () => {
    let seed = 7;
    const next = () => (seed = (Math.imul(seed, 48271) >>> 0) % 2147483647);
    for (let k = 0; k < 2000; k++) expect(decodeCourse(Array.from({ length: next() % 200 }, () => 'ABCDEFabcdef0123456789-_%<'[next() % 27]).join('')).ok).toBe(false);
    const t = performance.now();
    expect(decodeCourse('A'.repeat(5_000_000)).ok).toBe(false);
    expect(performance.now() - t).toBeLessThan(50);
    expect(MAX_CODE).toBeLessThan(4000);
  });
  it('well formed but impossible, it is refused: places off the globe, too many marks', () => {
    expect(decodeCourse(encodeCourse({ ...course, marks: [newMark('waypoint', at(95, 0))] })).ok).toBe(false);
    expect(decodeCourse(encodeCourse({ ...course, marks: Array.from({ length: 60 }, () => newMark('waypoint')) })).ok).toBe(false);
    expect(decodeCourse(encodeCourse({ ...course, marks: [] })).ok).toBe(false);
  });
  it('its texts are cut to length and cleaned of control and direction characters', () => {
    const c = read(encodeCourse({ ...course, name: `a\u202Eb\u0000c${'x'.repeat(100)}`, notes: `ligne 1\nligne 2\u2066${'é'.repeat(400)}` }));
    expect(c.name).toMatch(/^abcx+$/);
    expect(c.name.length).toBeLessThanOrEqual(40);
    expect(c.notes.startsWith('ligne 1\nligne 2é')).toBe(true);
    expect(c.notes.length).toBeLessThanOrEqual(280);
  });
  it('written by a later format, it asks for a newer Kornog', () => {
    const bytes = Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (x) => x.charCodeAt(0));
    bytes[0] = 9;
    const r = decodeCourse(btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('plus récente') });
  });
});
