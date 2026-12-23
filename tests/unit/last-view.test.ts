import { describe, expect, it } from 'vitest';
import { DEFAULT_STATE } from '../../src/state/store';
import { openingView, saveView } from '../../src/state/last-view';
import { encodeState } from '../../src/state/url';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const view = { ...DEFAULT_STATE, layer: 'waves', lat: 47.5, lon: -3.1, zoom: 9, arrows: true, time: '2026-12-20T09:00:00.000Z', point: { lat: 47, lon: -3, tab: 'sea' as const, name: 'Ici' }, split: { model: 'mfwam', time: null } };
const home = { name: 'Brest', lat: 48.38, lon: -4.49 };

describe('what the app opens on', () => {
  it('restores layer, model and camera when the address says nothing', () => {
    const s = memory();
    saveView(view, s);
    const { state } = openingView('', s, null);
    expect([state.layer, state.lat, state.lon, state.zoom, state.arrows]).toEqual(['waves', 47.5, -3.1, 9, true]);
  });
  it('never restores an old hour, a place left open or a comparison', () => {
    const s = memory();
    saveView(view, s);
    const { state } = openingView('', s, null);
    expect([state.time, state.point, state.split]).toEqual([null, null, null]);
  });
  it('restores the chart view', () => {
    const s = memory();
    saveView({ ...DEFAULT_STATE, layer: 'chart' }, s);
    expect(openingView('?utm_source=x', s, null).state.layer).toBe('chart');
  });
  it('lets the address win, whole: nothing of the last view is mixed in', () => {
    const s = memory();
    saveView(view, s);
    const o = openingView('?c=43.3,5.3,8', s, home);
    expect([o.state.layer, o.state.lat, o.state.arrows, o.home]).toEqual(['wind', 43.3, false, false]);
  });
  it('starts at the home port, on the last layer', () => {
    const s = memory();
    saveView(view, s);
    const o = openingView('', s, home);
    expect([o.home, o.centred, o.state.layer, o.state.lat, o.state.lon, o.state.zoom]).toEqual([true, true, 'waves', 48.38, -4.49, 9]);
  });
  it('answers for the home port again when the phone reopens the tab, and leaves the camera', () => {
    const s = memory();
    const plain = { ...view, point: null, split: null };
    saveView(plain, s);
    const o = openingView(`?${encodeState(plain)}`, s, home);
    expect([o.home, o.centred, o.state.lat]).toEqual([true, false, 47.5]);
  });
  it('never puts the home card over a place of the address', () => {
    const s = memory();
    saveView(view, s);
    expect(openingView(`?${encodeState(view)}`, s, home).home).toBe(false);
  });
  it('starts as before with nothing stored, or something unreadable', () => {
    const s = memory();
    expect(openingView('', s, null).state).toEqual(DEFAULT_STATE);
    for (const raw of ['{', '{"q":"couche=nope&c=1","models":{"waves":"nope","atmosphere":3}}']) {
      s.setItem('kornog.view.v1', raw);
      const o = openingView('', s, null);
      expect(o.state).toEqual(DEFAULT_STATE);
      expect(o.invalid).toEqual([]);
    }
  });
  it('keeps the model of each kind of layer, also those out of sight', () => {
    const s = memory();
    saveView({ ...DEFAULT_STATE, layer: 'chart', models: { ...DEFAULT_STATE.models, atmosphere: 'gfs', waves: 'dwd_gwam' } }, s);
    const { models } = openingView('', s, null).state;
    expect([models.atmosphere, models.waves]).toEqual(['gfs', 'dwd_gwam']);
  });
});
