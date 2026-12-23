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
      seamarks: true,
      split: { model: 'ecmwf_ifs', time: null }
    };
    const back = decodeState(encodeState(s)).state;
    expect(back).toEqual(s);
  });

  it('keeps the name of the place in a shared link', () => {
    const point = { lat: 47.58, lon: -3.02, tab: 'forecast' as const, name: 'La Trinité-sur-Mer' };
    expect(decodeState(encodeState({ ...DEFAULT_STATE, point })).state.point).toEqual(point);
    expect(decodeState('?pt=47.58,-3.02,forecast&lieu=%20').state.point).toEqual({ lat: 47.58, lon: -3.02, tab: 'forecast' });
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

describe('URL codec: seamarks and window tab', () => {
  it('shows the seamarks unless the link says balises=0, and still reads the older balises=1', () => {
    expect(DEFAULT_STATE.seamarks).toBe(true);
    expect(encodeState(DEFAULT_STATE)).not.toContain('balises');
    expect(decodeState('').state.seamarks).toBe(true);
    expect(encodeState({ ...DEFAULT_STATE, seamarks: false })).toContain('balises=0');
    expect(decodeState('balises=0').state.seamarks).toBe(false);
    expect(decodeState('balises=1').state.seamarks).toBe(true);
  });

  it('knows the window tab', () => {
    const d = decodeState('pt=48.38,-4.49,window');
    expect(d.invalid).toEqual([]);
    expect(d.state.point?.tab).toBe('window');
  });
});
