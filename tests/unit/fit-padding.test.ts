import { describe, expect, it } from 'vitest';
import { paddingClearOf } from '../../src/map/fit-padding';

const desktop = { left: 0, top: 0, right: 1280, bottom: 800 };
const phone = { left: 0, top: 0, right: 390, bottom: 844 };

describe('paddingClearOf', () => {
  it('keeps the plain padding when no panel is there', () => {
    expect(paddingClearOf(desktop, null, 80)).toEqual({ top: 80, right: 80, bottom: 80, left: 80 });
  });

  it('keeps the plain padding when the panel is off the map', () => {
    expect(paddingClearOf(desktop, { left: 1300, top: 0, right: 1700, bottom: 800 }, 80)).toEqual({ top: 80, right: 80, bottom: 80, left: 80 });
  });

  it('clears a panel standing on the right', () => {
    const pad = paddingClearOf(desktop, { left: 900, top: 70, right: 1264, bottom: 780 }, 80);
    expect(pad).toEqual({ top: 80, right: 460, bottom: 80, left: 80 });
  });

  it('clears a panel standing on the left', () => {
    const pad = paddingClearOf(desktop, { left: 16, top: 70, right: 380, bottom: 780 }, 80);
    expect(pad).toEqual({ top: 80, right: 80, bottom: 80, left: 460 });
  });

  it('clears a sheet lying across the bottom of a phone', () => {
    const pad = paddingClearOf(phone, { left: 0, top: 500, right: 390, bottom: 844 }, 40);
    expect(pad).toEqual({ top: 40, right: 40, bottom: 384, left: 40 });
  });

  it('never gives a sheet more than its share of the map', () => {
    const pad = paddingClearOf(phone, { left: 0, top: 60, right: 390, bottom: 844 }, 40);
    expect(pad.bottom).toBe(Math.round(844 * 0.6 + 40));
    expect(844 - pad.top - pad.bottom).toBeGreaterThanOrEqual(40);
  });

  it('falls back to the plain padding on a map too small for both', () => {
    const tiny = { left: 0, top: 0, right: 300, bottom: 200 };
    const pad = paddingClearOf(tiny, { left: 100, top: 0, right: 300, bottom: 200 }, 80);
    expect(pad.left).toBe(80);
    expect(pad.right).toBe(80);
  });

  it('counts only the part of the panel that is over the map', () => {
    const map = { left: 200, top: 0, right: 1200, bottom: 800 };
    const pad = paddingClearOf(map, { left: 100, top: 0, right: 500, bottom: 800 }, 50);
    expect(pad.left).toBe(350);
  });
});
