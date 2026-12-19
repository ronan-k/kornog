import { describe, expect, it } from 'vitest';
import { colorScalesFor, labDistance, paletteIds, paletteStops, simulateDeuteranopia } from '../../src/layers/palettes';
import { LAYERS } from '../../src/layers/registry';

describe('palettes', () => {
  it('every layer points to an existing palette', () => {
    const ids = new Set(paletteIds());
    for (const l of LAYERS) expect(ids.has(l.palette), l.id).toBe(true);
  });

  it('stops are strictly increasing', () => {
    for (const id of paletteIds()) {
      const v = paletteStops(id, 'default').map((s) => s.value);
      for (let i = 1; i < v.length; i++) expect(v[i], `${id}[${i}]`).toBeGreaterThan(v[i - 1]);
    }
  });

  it('colour-blind-safe palettes keep adjacent opaque stops distinguishable under deuteranopia', () => {
    for (const id of paletteIds()) {
      const stops = paletteStops(id, 'cvd').filter((s) => s.alpha >= 0.5);
      for (let i = 1; i < stops.length; i++) {
        const d = labDistance(simulateDeuteranopia(stops[i - 1].rgb), simulateDeuteranopia(stops[i].rgb));
        expect(d, `${id} stops ${i - 1}/${i}`).toBeGreaterThan(3);
      }
    }
  });

  it('registers scales under the variable names the map reads', () => {
    const scales = colorScalesFor('default');
    for (const v of ['wind_speed', 'temperature', 'precipitation', 'pressure_msl', 'wave_height', 'pm2_5', 'geopotential_height']) expect(scales[v], v).toBeDefined();
    expect(scales.temperature.breakpoints.length).toBe(scales.temperature.colors.length);
  });
});
