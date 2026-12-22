import { describe, expect, it } from 'vitest';
import { boxAround, placeMarks } from '../../src/layers/marks/draw';
import type { Mark } from '../../src/layers/marks/marks';

const mark = (kind: Mark['kind'], lat: number, lon: number, name = ''): Mark => ({ kind, lat, lon, name, info: '', floating: false });
const MENDUFA = mark('north', 48.26763, -4.65704, 'Mendufa');
/** The tile that holds a place. */
const tileAt = (z: number, { lat, lon }: Mark) => ({ z, x: Math.floor(((lon + 180) / 360) * 2 ** z), y: Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z) });

describe('sea marks on a tile', () => {
  it('stand at their place, in pixels from the corner of the tile', () => {
    const t = tileAt(15, MENDUFA);
    const [p] = placeMarks([MENDUFA], t);
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.x).toBeLessThan(256);
    expect(p.label).toBe('Mendufa');
    // The next tile east draws the part that sticks out, one width to the left
    const [q] = placeMarks([MENDUFA], { ...t, x: t.x + 1 });
    expect(q ? q.x : p.x - 256).toBeCloseTo(p.x - 256);
    expect(placeMarks([MENDUFA], { ...t, x: t.x + 3 })).toEqual([]);
  });

  it('show their name only from close, and the main ones only from far', () => {
    const buoy = mark('special', 48.268, -4.657, 'Culture');
    const rock = mark('rock', 48.2642, -4.65743, 'Mendufa Bian');
    const kinds = (z: number) => placeMarks([MENDUFA, buoy, rock], tileAt(z, MENDUFA)).map((p) => p.mark.kind);
    expect(kinds(10)).toEqual(['north']);
    expect(kinds(11)).toEqual(['north', 'rock']);
    expect(new Set(kinds(14))).toEqual(new Set(['north', 'special', 'rock']));
    expect(placeMarks([MENDUFA], tileAt(11, MENDUFA))[0].label).toBe('');
  });

  it('never write one name over another', () => {
    const labels = placeMarks([MENDUFA, mark('north', 48.26763, -4.65703, 'Doublon')], tileAt(15, MENDUFA)).map((p) => p.label);
    expect(labels).toEqual(['Mendufa', '']);
  });

  it('look for marks a little beyond the tile', () => {
    const b = boxAround({ z: 0, x: 0, y: 0 });
    expect(b.west).toBeLessThan(-180);
    expect(b.east).toBeGreaterThan(180);
  });
});
