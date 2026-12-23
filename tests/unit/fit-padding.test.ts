import { describe, expect, it } from 'vitest';
import { visiblePadding } from '../../src/map/fit-padding';

const map = { left: 0, top: 0, right: 1400, bottom: 900 };
const panel = { left: 91, top: 68, right: 471, bottom: 832 };
const bar = { left: 915, top: 11, right: 1389, bottom: 73 };
const column = { left: 710, top: 63, right: 789, bottom: 448 };
const timeline = { left: 91, top: 774, right: 1389, bottom: 889 };

describe('visiblePadding', () => {
  it('counts each thing drawn over the map on the side where it stands', () => {
    expect(visiblePadding(map, [{ box: panel, side: 'left' }, { box: bar, side: 'top' }, { box: timeline, side: 'bottom' }], 40))
      .toEqual({ left: 511, top: 113, bottom: 166, right: 40 });
  });

  it('keeps clear of a column of tools on the right', () => {
    expect(visiblePadding({ left: 0, top: 0, right: 800, bottom: 800 }, [{ box: column, side: 'right' }], 40).right).toBe(130);
  });

  it('keeps a panel on its side even while it is short', () => {
    // Before the result the panel is wider than tall: it still hides the left of the map
    const pad = visiblePadding(map, [{ box: { ...panel, bottom: 270 }, side: 'left' }], 40);
    expect(pad).toEqual({ left: 511, top: 40, right: 40, bottom: 40 });
  });

  it('counts nothing for what is absent or off the map', () => {
    expect(visiblePadding(map, [{ box: { left: 0, top: 0, right: 0, bottom: 0 }, side: 'right' }, { box: { left: 1500, top: 0, right: 1800, bottom: 900 }, side: 'right' }], 40))
      .toEqual({ left: 40, top: 40, right: 40, bottom: 40 });
  });

  it('always leaves MapLibre something to fit into', () => {
    const small = { left: 0, top: 0, right: 500, bottom: 300 };
    const pad = visiblePadding(small, [{ box: { left: 0, top: 0, right: 380, bottom: 300 }, side: 'left' }, { box: { left: 420, top: 0, right: 500, bottom: 300 }, side: 'right' }, { box: { left: 0, top: 200, right: 500, bottom: 300 }, side: 'bottom' }], 80);
    expect(500 - pad.left - pad.right).toBeGreaterThanOrEqual(40);
    expect(300 - pad.top - pad.bottom).toBeGreaterThanOrEqual(40);
  });
});
