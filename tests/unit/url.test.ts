import { describe, expect, it } from 'vitest';
import { DEFAULT_STATE, Store, type AppState } from '../../src/state/store';
import { decodeState, encodeState } from '../../src/state/url';

describe('URL codec', () => {
  it('round-trips a full state', () => {
    const s: AppState = {
      ...structuredClone(DEFAULT_STATE),
      layer: 'temp',
      level: '850hPa',
      models: { ...DEFAULT_STATE.models, atmosphere: 'gfs' },
      time: '2026-12-21T12:00:00.000Z',
      lat: 45.75,
      lon: 4.85,
      zoom: 7.25,
      bearing: 20,
      pitch: 40,
      projection: 'globe',
      point: { lat: 45.76, lon: 4.84, tab: 'ensembles' },
      particles: false,
      isolines: 'pressure',
      palette: 'cvd',
      obs: 'radar',
      split: { model: 'ecmwf_ifs', time: null }
    };
    const back = decodeState(encodeState(s)).state;
    expect(back).toEqual(s);
  });

  it('falls back per field and names what it fixed', () => {
    const { state, invalid } = decodeState('?couche=foo&c=200,0,99');
    expect(state.layer).toBe(DEFAULT_STATE.layer);
    expect(state.lat).toBe(DEFAULT_STATE.lat);
    expect(state.zoom).toBe(18);
    expect(invalid).toEqual(['couche', 'c']);
  });

  it('rejects a model of the wrong kind for the layer', () => {
    const { state, invalid } = decodeState('?couche=waves&modele=gfs');
    expect(state.models.waves).toBe(DEFAULT_STATE.models.waves);
    expect(invalid).toContain('modele');
  });
});

describe('Store', () => {
  it('notifies once per batch of changes with the changed keys', async () => {
    const store = new Store();
    const calls: string[][] = [];
    store.subscribe((_, changed) => calls.push([...changed]));
    store.update({ layer: 'temp' });
    store.update({ zoom: 6, layer: 'temp' });
    await Promise.resolve();
    expect(calls).toEqual([['layer', 'zoom']]);
  });
  it('ignores updates that change nothing', async () => {
    const store = new Store();
    let n = 0;
    store.subscribe(() => n++);
    store.update({ layer: DEFAULT_STATE.layer, models: { ...DEFAULT_STATE.models } });
    await Promise.resolve();
    expect(n).toBe(0);
  });
});

describe('wind arrows in the URL', () => {
  it('keeps the arrows option in a shared link', () => {
    const s: AppState = { ...structuredClone(DEFAULT_STATE), arrows: true };
    expect(encodeState(s)).toContain('fleches=1');
    expect(decodeState(encodeState(s)).state.arrows).toBe(true);
    expect(decodeState('?c=47,-4,6').state.arrows).toBe(false);
  });
});
