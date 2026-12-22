import { variableHasDirections } from '@openmeteo/weather-map-layer';
import { describe, expect, it } from 'vitest';
import { provides } from '../../src/data/availability';
import { DEFAULT_MODEL_BY_KIND } from '../../src/data/catalogue';
import { colorScalesFor } from '../../src/layers/palettes';
import { getLayer } from '../../src/layers/registry';
import { Store } from '../../src/state/store';
import { decodeState } from '../../src/state/url';
import { DEFAULT_UNITS } from '../../src/data/units';
import { layerNumber, layerPrefs } from '../../src/ui/layer-units';
import { directionText } from '../../src/ui/probe';

/** What the default sea models publish, read from their own index on 2026-12-22. */
const PUBLISHED: Record<string, string[]> = {
  mf_wave: ['swell_wave_direction', 'swell_wave_height', 'swell_wave_period', 'wave_direction', 'wave_height', 'wave_period', 'wind_wave_direction', 'wind_wave_height', 'wind_wave_period'],
  ecmwf_wam: ['wave_direction', 'wave_height', 'wave_peak_period', 'wave_period'],
  mf_currents: ['invert_barometer_height', 'ocean_u_current', 'ocean_v_current', 'sea_level_height_msl']
};

describe('sea layers with their default model', () => {
  it.each(['waves', 'swell', 'windwaves', 'waveperiod', 'currents'])('%s is published', (id) => {
    const layer = getLayer(id)!;
    const variable = layer.variable('surface');
    expect(provides(new Set(PUBLISHED[DEFAULT_MODEL_BY_KIND[layer.kind]]), variable)).toBe(true);
    if (id !== 'waveperiod') expect(variableHasDirections(variable)).toBe(true);
  });
});

describe('a sea layer whose current model cannot serve it', () => {
  it('takes the model that publishes it when the layer is chosen', () => {
    const store = new Store();
    store.update({ layer: 'sst' });
    expect(store.get().models.ocean).toBe('mf_sst');
    store.update({ layer: 'currents' });
    expect(store.get().models.ocean).toBe('mf_currents');
  });

  it('leaves WAM for the swell, which it does not split, and keeps it for the total sea', () => {
    const store = new Store();
    store.update({ layer: 'waves', models: { ...store.get().models, waves: 'ecmwf_wam' } });
    expect(store.get().models.waves).toBe('ecmwf_wam');
    store.update({ layer: 'swell' });
    expect(store.get().models.waves).toBe('mf_wave');
  });

  it('repairs links that carried the empty pair', () => {
    expect(decodeState('couche=sst&modele=mf_currents').state.models.ocean).toBe('mf_sst');
    expect(decodeState('couche=swell&modele=dwd_gwam').state.models.waves).toBe('dwd_gwam');
  });
});

describe('current', () => {
  it('has its own colours', () => {
    expect(colorScalesFor('default')).toHaveProperty('ocean_u_current');
  });

  it('is told by where it sets, unlike wind and waves', () => {
    expect(directionText('currents', 311)).toBe('vers SE');
    expect(directionText('wind', 311)).toBe('NO');
  });
});

describe('speed of a current', () => {
  const prefs = { ...DEFAULT_UNITS };
  it('keeps a decimal: half a knot matters to a boat', () => {
    expect(layerNumber(getLayer('currents')!, 0.23, prefs)).toBe('0,4');
    expect(layerNumber(getLayer('wind')!, 11.8, prefs)).toBe('23');
  });
  it('is never in Beaufort, a wind scale', () => {
    expect(layerPrefs(getLayer('currents')!, { ...prefs, speed: 'bft' }).speed).toBe('kt');
    expect(layerPrefs(getLayer('wind')!, { ...prefs, speed: 'bft' }).speed).toBe('bft');
  });
});
