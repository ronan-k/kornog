import { describe, expect, it } from 'vitest';
import type { Mark, MarkKind } from '../../src/layers/marks/marks';
import { MarkStore } from '../../src/layers/marks/store';
import { createGrid, WATER } from '../../src/tools/routing/land-grid';
import { cellIndex } from '../../src/tools/routing/land-grid';
import { hazardSentences, keepOuts, keepTable, readRouteHazards, routeHazards } from '../../src/tools/route-hazards';

const mark = (kind: MarkKind, lat: number, lon: number, name = '', info = ''): Mark => ({ kind, lat, lon, name, info, floating: false });
const M = 1 / 111_195;
/** A place given in metres east and north of 48 N 5 W. */
const off = (east: number, north: number) => ({ lat: 48 + north * M, lon: -5 + (east * M) / Math.cos((48 * Math.PI) / 180) });
const put = (kind: MarkKind, east: number, north: number, name = '') => mark(kind, off(east, north).lat, off(east, north).lon, name);

/* As in the data of 2026-12-22 */
const MENDUFA = mark('north', 48.26763, -4.65704, 'Mendufa');
const BIAN = mark('rock', 48.2642, -4.65743, 'Mendufa Bian', 'awash');
const PELEN = mark('south', 48.26086, -4.65956, 'Pelen');

describe('Camaret to Audierne, through the Mendufa shoal', () => {
  const route = [{ lat: 48.29, lon: -4.62 }, { lat: 48.285, lon: -4.6585 }, { lat: 48.24, lon: -4.6583 }, { lat: 48.05, lon: -4.75 }];
  const found = routeHazards(route, [PELEN, BIAN, MENDUFA]);

  it('names both cardinals passed on the wrong side and the rock between them, on their leg', () => {
    expect(found.map((h) => [h.mark.name, h.why])).toEqual([
      ['Mendufa', 'wrong-side'],
      ['Mendufa Bian', 'danger'],
      ['Pelen', 'wrong-side']
    ]);
    expect(found.every((h) => h.leg === 1)).toBe(true);
    expect(found[1].distanceM).toBeGreaterThan(50);
    expect(found[1].distanceM).toBeLessThan(90);
  });

  it('says it in words a skipper can act on', () => {
    const text = hazardSentences({ hazards: found, unread: false, outside: false }, ['1', '1a', '1b', '2']).join(' ');
    expect(text).toMatch(/1a → 1b/);
    expect(text).toContain('Mendufa Bian');
    expect(text).toContain('roche');
    expect(text).toMatch(/cardinale nord/);
    expect(text).toMatch(/au nord/);
    expect(text).toMatch(/48°15,/);
  });

  it('stays readable in a field of rocks: the worst first, the rest counted', () => {
    const rocks = Array.from({ length: 9 }, (_, i) => put('rock', i * 10, 20 * i, `R${i}`));
    const [first] = hazardSentences({ hazards: routeHazards([off(-3000, 0), off(3000, 0)], [...rocks, put('north', 900, 200, 'NORD')]), unread: false, outside: false }, ['1', '2']);
    expect(first.indexOf('NORD')).toBeLessThan(first.indexOf('R0'));
    expect(first).toContain('R2');
    expect(first).not.toContain('R3');
    expect(first).toContain('et 6 autres');
  });

  it('is silent for the same trip outside the shoal', () => {
    expect(routeHazards([route[0], { lat: 48.27, lon: -4.69 }, { lat: 48.24, lon: -4.69 }], [PELEN, BIAN, MENDUFA])).toEqual([]);
  });
});

describe('cardinals', () => {
  const sides: [MarkKind, number, number][] = [['north', 0, 1], ['south', 0, -1], ['east', 1, 0], ['west', -1, 0]];
  it.each(sides)('%s: safe on its own side, wrong on the other', (kind, x, y) => {
    const along = (side: number) => [off(300 * x * side - 2000 * y, 300 * y * side - 2000 * x), off(300 * x * side + 2000 * y, 300 * y * side + 2000 * x)];
    expect(routeHazards(along(1), [put(kind, 0, 0)])).toEqual([]);
    const [h] = routeHazards(along(-1), [put(kind, 0, 0)]);
    expect(h.why).toBe('wrong-side');
    expect(h.distanceM).toBeCloseTo(300, -1);
  });

  it('does not concern a boat far past it', () => {
    expect(routeHazards([off(-3000, -1500), off(3000, -1500)], [put('north', 0, 0)])).toEqual([]);
  });

  it('is left alone when another cardinal of the same shoal has the boat on its safe side', () => {
    const route = [off(-3000, -500), off(3000, -500)];
    expect(routeHazards(route, [put('north', 0, 0)])).toHaveLength(1);
    expect(routeHazards(route, [put('north', 0, 0), put('south', 0, -350)])).toEqual([]);
    // Between the two is over the shoal
    expect(routeHazards([off(-3000, -200), off(3000, -200)], [put('north', 0, 0), put('south', 0, -350)])).toHaveLength(2);
  });

  it('is not excused by a second mark of the same kind further on: each is passed on its own side', () => {
    // As Roc’h Zu and Rannic in the Chenal de l’Île de Batz: between them is south of the first
    const found = routeHazards([off(-3000, -250), off(3000, -250)], [put('north', 0, 0, 'Première'), put('north', 0, -487, 'Seconde')]);
    expect(found.map((h) => [h.mark.name, h.why])).toEqual([['Première', 'wrong-side']]);
  });

  it('is told when passed too close, even on its safe side', () => {
    expect(routeHazards([off(-2000, 30), off(2000, 30)], [put('north', 0, 0)])[0].why).toBe('mark-close');
  });
});

describe('dangers', () => {
  it('counts each once, on the leg that comes closest, in the order of the route', () => {
    const route = [off(-2000, 0), off(0, 100), off(2000, 0)];
    const found = routeHazards(route, [put('wreck', 1000, 0, 'b'), put('rock', -100, 0, 'a'), put('isolated', 0, 900, 'far')]);
    expect(found.map((h) => [h.mark.name, h.leg])).toEqual([['a', 0], ['b', 1]]);
    expect(found[0].alongKm).toBeLessThan(found[1].alongKm);
  });

  it('ignores lateral and special marks, whose side depends on the channel', () => {
    expect(routeHazards([off(-2000, 0), off(2000, 0)], [put('port', 0, 0), put('special', 100, 0), put('light', 0, 0)])).toEqual([]);
  });

  it('measures long legs along the great circle', () => {
    // Halfway from 48 N 5 W to 48 N 5 E the great circle is some 15 km north of the parallel
    const route = [{ lat: 48, lon: -5 }, { lat: 48, lon: 5 }];
    expect(routeHazards(route, [mark('rock', 48, 0)])).toEqual([]);
  });

  it('answers nothing for a route without a leg', () => {
    expect(routeHazards([off(0, 0)], [put('rock', 0, 0)])).toEqual([]);
  });
});

describe('what is not known', () => {
  const index = { date: '2026-12-22', areas: [[47, -6, 49, -4]], cells: ['48_-5'] };
  const file = { marks: [['r', 4826420, -465743, 0, 'Mendufa Bian']] };
  const near = [{ lat: 48.28, lon: -4.657 }, { lat: 48.25, lon: -4.657 }];

  it('is told apart from a clear route', async () => {
    const ok = new MarkStore({ index, fetch: async () => new Response(JSON.stringify(file)), url: (k) => k });
    expect(await readRouteHazards(near, ok)).toMatchObject({ unread: false, outside: false, hazards: [{ mark: { name: 'Mendufa Bian' } }] });
    const dead = new MarkStore({ index, fetch: async () => Promise.reject(new TypeError('no network')), url: (k) => k });
    const lost = await readRouteHazards(near, dead);
    expect(lost).toMatchObject({ unread: true, hazards: [] });
    expect(hazardSentences(lost, ['1', '2']).join(' ')).toMatch(/pas pu être lus/);
    expect(await readRouteHazards([{ lat: 40, lon: -60 }, { lat: 40.1, lon: -60 }], ok)).toMatchObject({ outside: true });
    expect(hazardSentences({ hazards: [], unread: false, outside: true }, ['1', '2']).join(' ')).toMatch(/hors de la zone/);
  });

  it('is never worded as a safe route', () => {
    expect(hazardSentences({ hazards: [], unread: false, outside: false }, ['1', '2']).join(' ')).toMatch(/ne prouve pas/);
  });
});

describe('for the search of a way round', () => {
  it('gives the ground to keep off: a disc round a danger, the wrong side of a cardinal', () => {
    const [rock, north] = keepOuts([put('rock', 0, 0), put('north', 0, 0), put('port', 0, 0)]);
    expect(rock.towards).toBeUndefined();
    expect(north.towards).toBe(180);
  });

  it('marks those cells as ground to keep off, the others unchanged', () => {
    const g = createGrid({ south: 47.98, north: 48.02, west: -5.03, east: -4.97 }, 2 ** 20);
    g.cells.fill(WATER);
    const keep = keepTable(g, keepOuts([put('north', 0, 0), put('rock', 1500, 0)]), 2);
    const cost = (e: number, n: number) => keep[cellIndex(g, off(e, n))];
    expect(cost(0, -300)).toBe(1);
    expect(cost(0, 300)).toBe(255);
    expect(cost(300, 0)).toBe(255);
    expect(cost(1600, 100)).toBe(1);
    expect(cost(1500, 600)).toBe(255);
  });
});
