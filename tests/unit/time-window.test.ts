import { describe, expect, it, vi } from 'vitest';
import { clampSpan, MIN_SPAN, panSpan, pinchSpan, presetSpan, TimeWindow, zoomSpan } from '../../src/panels/time-window';

const H = 3600;
const D = 24 * H;
// Midnight in Paris on 22 December 2026
const MIDNIGHT = Date.parse('2026-12-21T23:00:00Z') / 1000;
const NOW = MIDNIGHT + 9.6 * H;
const FULL = { min: MIDNIGHT, max: MIDNIGHT + 16 * D };

describe('time span arithmetic', () => {
  it('zooms around the anchor, which stays at the same place on screen', () => {
    const s = zoomSpan({ min: MIDNIGHT, max: MIDNIGHT + 8 * D }, 2, MIDNIGHT + 2 * D, FULL);
    expect(s.max - s.min).toBe(4 * D);
    // the anchor was at 25 % and still is
    expect((MIDNIGHT + 2 * D - s.min) / (s.max - s.min)).toBeCloseTo(0.25, 9);
  });
  it('never zooms closer than the minimum span nor wider than the data', () => {
    const near = zoomSpan({ min: MIDNIGHT, max: MIDNIGHT + 6 * H }, 100, MIDNIGHT + 3 * H, FULL);
    expect(near.max - near.min).toBe(MIN_SPAN);
    expect(zoomSpan(near, 1e-6, NOW, FULL)).toEqual(FULL);
  });
  it('pans without changing the span and stops at the ends of the data', () => {
    expect(panSpan({ min: MIDNIGHT, max: MIDNIGHT + D }, 5 * H, FULL)).toEqual({ min: MIDNIGHT + 5 * H, max: MIDNIGHT + D + 5 * H });
    expect(panSpan({ min: MIDNIGHT, max: MIDNIGHT + D }, -5 * H, FULL)).toEqual({ min: MIDNIGHT, max: MIDNIGHT + D });
    expect(panSpan({ min: MIDNIGHT, max: MIDNIGHT + D }, 99 * D, FULL)).toEqual({ min: FULL.max - D, max: FULL.max });
  });
  it('shows everything when the data is shorter than the minimum span', () => {
    const short = { min: MIDNIGHT, max: MIDNIGHT + H };
    expect(clampSpan({ min: 0, max: 10 }, short)).toEqual(short);
  });
  it('pinching the fingers twice as far apart halves the span around their middle', () => {
    const s = pinchSpan({ min: MIDNIGHT, max: MIDNIGHT + 4 * D }, { ax: 100, ay: 0, bx: 200, by: 0 }, { ax: 50, ay: 0, bx: 250, by: 0 }, 300, FULL);
    expect(s.max - s.min).toBeCloseTo(2 * D, 6);
    expect((MIDNIGHT + 2 * D - s.min) / (s.max - s.min)).toBeCloseTo(0.5, 6);
  });
});

describe('presets', () => {
  it('« Aujourd’hui » is the local calendar day of the place', () => {
    expect(presetSpan('today', NOW, FULL, 'Europe/Paris')).toEqual({ min: MIDNIGHT, max: MIDNIGHT + D });
  });
  it('follows a 23-hour day when the clocks change', () => {
    const start = Date.parse('2026-03-28T23:00:00Z') / 1000;
    const s = presetSpan('today', start + 10 * H, { min: start, max: start + 9 * D }, 'Europe/Paris');
    expect(s.max - s.min).toBe(23 * H);
  });
  it('« 48 h » is two days that contain the current hour near the start', () => {
    const s = presetSpan('48h', NOW, FULL, 'Europe/Paris');
    expect(s.max - s.min).toBe(48 * H);
    expect(NOW - s.min).toBeLessThan(3 * H);
    expect(NOW).toBeGreaterThan(s.min);
  });
  it('« Tout » is the whole forecast', () => {
    expect(presetSpan('all', NOW, FULL, 'Europe/Paris')).toEqual(FULL);
  });
  it('an old cached forecast that ended before now still shows its data', () => {
    const old = { min: MIDNIGHT - 9 * D, max: MIDNIGHT - 5 * D };
    const s = presetSpan('today', NOW, old, 'Europe/Paris');
    expect(s.min).toBeGreaterThanOrEqual(old.min);
    expect(s.max).toBeLessThanOrEqual(old.max);
    expect(s.max).toBeGreaterThan(s.min);
  });
});

describe('TimeWindow', () => {
  const make = (initial: 'today' | '48h' | 'all' = '48h') => new TimeWindow(initial, () => NOW);
  it('opens on its preset once the data range is known, and tells its listeners', () => {
    const w = make();
    const seen = vi.fn();
    w.subscribe(seen);
    w.include(FULL.min, FULL.max, 'Europe/Paris');
    expect(w.preset).toBe('48h');
    expect(w.span!.max - w.span!.min).toBe(48 * H);
    expect(seen).toHaveBeenCalledTimes(1);
  });
  it('keeps the user’s zoom when a longer series joins, but drops the preset name', () => {
    const w = make();
    w.include(FULL.min, FULL.min + 7 * D, 'Europe/Paris');
    w.zoom(2);
    const zoomed = { ...w.span! };
    expect(w.preset).toBeNull();
    w.include(FULL.min, FULL.max, 'Europe/Paris');
    expect(w.span).toEqual(zoomed);
    w.setPreset('all');
    expect(w.span).toEqual(FULL);
  });
  it('steps by a quarter of what is shown with the arrow keys', () => {
    const w = make();
    w.include(FULL.min, FULL.max, 'Europe/Paris');
    const before = w.span!.min;
    expect(w.key('ArrowRight')).toBe(true);
    expect(w.span!.min - before).toBe(12 * H);
    expect(w.key('+')).toBe(true);
    expect(w.span!.max - w.span!.min).toBeLessThan(48 * H);
    expect(w.key('0')).toBe(true);
    expect(w.preset).toBe('all');
    expect(w.key('a')).toBe(false);
  });
  it('does not notify when nothing moved', () => {
    const w = make('all');
    w.include(FULL.min, FULL.max, 'Europe/Paris');
    const seen = vi.fn();
    w.subscribe(seen);
    w.pan(5 * H);
    expect(seen).not.toHaveBeenCalled();
  });
  it('shows a given day', () => {
    const w = make();
    w.include(FULL.min, FULL.max, 'Europe/Paris');
    w.showDay(MIDNIGHT + 3 * D + 5 * H);
    expect(w.span).toEqual({ min: MIDNIGHT + 3 * D, max: MIDNIGHT + 4 * D });
  });
});
