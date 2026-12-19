import { describe, expect, it } from 'vitest';
import { haversine } from '../../src/tools/geo';
import { insertBetween, movePoint, removePoint, toRouteHandoff, takeHandoff } from '../../src/tools/waypoint-ops';

const A = { lat: 47, lon: -4 };
const B = { lat: 47.5, lon: -3.5 };
const C = { lat: 48, lon: -3 };

describe('movePoint', () => {
  it('moves a point down and reports its new index', () => {
    const r = movePoint([A, B, C], 1, 1);
    expect(r.points).toEqual([A, C, B]);
    expect(r.index).toBe(2);
  });
  it('moves a point up', () => {
    const r = movePoint([A, B, C], 1, -1);
    expect(r.points).toEqual([B, A, C]);
    expect(r.index).toBe(0);
  });
  it('does nothing at the ends and keeps the same array contents', () => {
    expect(movePoint([A, B, C], 0, -1)).toEqual({ points: [A, B, C], index: 0 });
    expect(movePoint([A, B, C], 2, 1)).toEqual({ points: [A, B, C], index: 2 });
  });
  it('does not mutate its input', () => {
    const src = [A, B, C];
    movePoint(src, 0, 1);
    expect(src).toEqual([A, B, C]);
  });
});

describe('insertBetween', () => {
  it('adds a point halfway on the great circle between i and i+1', () => {
    const r = insertBetween([A, C], 0);
    expect(r.points).toHaveLength(3);
    expect(r.index).toBe(1);
    const d = haversine(A, C);
    expect(haversine(A, r.points[1])).toBeCloseTo(d / 2, 3);
    expect(haversine(r.points[1], C)).toBeCloseTo(d / 2, 3);
  });
  it('is a no-op when there is no next point', () => {
    expect(insertBetween([A, B], 1).points).toEqual([A, B]);
  });
});

describe('removePoint', () => {
  it('removes and keeps the order of the others', () => {
    expect(removePoint([A, B, C], 1)).toEqual([A, C]);
    expect(removePoint([A, B, C], 7)).toEqual([A, B, C]);
  });
});

describe('measure <-> route hand-off', () => {
  it('passes a copy of the points once, then forgets them', () => {
    const src = [A, B, C];
    toRouteHandoff('route', src);
    src[0] = C;
    expect(takeHandoff('route')).toEqual([A, B, C]);
    expect(takeHandoff('route')).toBeNull();
  });
  it('only gives the points to the tool they were meant for', () => {
    toRouteHandoff('measure', [A, B]);
    expect(takeHandoff('route')).toBeNull();
    expect(takeHandoff('measure')).toEqual([A, B]);
  });
});
