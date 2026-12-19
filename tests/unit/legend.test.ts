import { describe, expect, it } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { legendTicks, tickLabels } from '../../src/ui/legend';

const stops = [0, 10, 20, 30, 45].map((value) => ({ value })); // m/s, as in the map files

describe('legend tick labels', () => {
  it('converts wind stops from m/s exactly once', () => {
    expect(tickLabels(stops, 'speed', { ...DEFAULT_UNITS, speed: 'kt' }).map((t) => t.label)).toEqual(['0', '19', '39', '58', '87']);
    expect(tickLabels(stops, 'speed', { ...DEFAULT_UNITS, speed: 'kmh' }).map((t) => t.label)).toEqual(['0', '36', '72', '108', '162']);
    expect(tickLabels(stops, 'speed', { ...DEFAULT_UNITS, speed: 'ms' }).map((t) => t.label)).toEqual(['0,0', '10', '20', '30', '45']);
  });

  it('labels at most five evenly spread stops, ends included', () => {
    expect(legendTicks([0, 1, 2, 3, 4, 5, 6, 7, 8])).toEqual([0, 2, 4, 6, 8]);
    expect(legendTicks([0, 1, 2])).toEqual([0, 1, 2]);
  });
});
