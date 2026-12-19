import { describe, expect, it } from 'vitest';
import { offsetToReveal } from '../../src/map/point-marker';

const map = { width: 1400, height: 900 };
// Desktop: right-hand panel 440 wide, 12 px from the right edge
const panelRight = { left: 948, top: 68, width: 440, height: 700 };
// Phone: bottom sheet over the lower 80 %
const phone = { width: 390, height: 844 };
const sheet = { left: 0, top: 169, width: 390, height: 675 };

describe('offsetToReveal', () => {
  it('does nothing when the point is already in the free area', () => {
    expect(offsetToReveal({ x: 400, y: 400 }, map, panelRight)).toBeNull();
  });
  it('moves a point hidden under the right panel into the free area on its left', () => {
    const o = offsetToReveal({ x: 1100, y: 400 }, map, panelRight)!;
    expect(o).not.toBeNull();
    // Offset is where the point should land relative to the map centre: left of centre, clear of the panel
    expect(700 + o[0]).toBeLessThan(panelRight.left);
    expect(700 + o[0]).toBeGreaterThan(0);
  });
  it('also brings a point at the map centre out from under the panel when the panel would cover it', () => {
    expect(offsetToReveal({ x: 700, y: 400 }, map, { left: 600, top: 68, width: 440, height: 700 })).not.toBeNull();
  });
  it('lifts a point hidden under the bottom sheet into the strip above it', () => {
    const o = offsetToReveal({ x: 195, y: 600 }, phone, sheet)!;
    expect(o).not.toBeNull();
    expect(phone.height / 2 + o[1]).toBeLessThan(sheet.top);
    expect(phone.height / 2 + o[1]).toBeGreaterThan(0);
  });
  it('keeps the point visible when it is off-screen', () => {
    expect(offsetToReveal({ x: -50, y: 300 }, map, panelRight)).not.toBeNull();
  });
  it('returns null without a panel', () => {
    expect(offsetToReveal({ x: 1200, y: 400 }, map, null)).toBeNull();
  });
});
