import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StyleSpecification } from 'maplibre-gl';
import { ChartOverlays, type DepthState } from '../../src/layers/chart-overlays';
import { SEAMARKS_LAYER } from '../../src/layers/seamarks';
import { CHART_DEPTHS, CHART_UNREAD, LAND_VEIL, SEAMARKS_ANCHOR, loadBasemap } from '../../src/map/basemap';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { CHART_WARNING, ChartKey, coastNote, depthNote } from '../../src/ui/chart-key';
import { depthLabel } from '../../src/ui/probe';

const raw = { version: 8, sources: { openmaptiles: { type: 'vector', url: 'x' } }, layers: [{ id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water' }] } as unknown as StyleSpecification;
const flush = () => new Promise((r) => setTimeout(r, 0));

function fakeMap(style: StyleSpecification) {
  const looks = new Map(style.layers.map((l) => [l.id, structuredClone(l) as { id: string; layout?: Record<string, unknown> }]));
  const order = style.layers.map((l) => l.id);
  const map = {
    style: {} as object | null,
    getLayer: (id: string) => looks.get(id),
    getSource: () => undefined,
    addSource: vi.fn(),
    removeSource: vi.fn(),
    addLayer: (l: { id: string }, before?: string) => {
      looks.set(l.id, l);
      order.splice(before ? order.indexOf(before) : order.length, 0, l.id);
    },
    removeLayer: (id: string) => {
      looks.delete(id);
      order.splice(order.indexOf(id), 1);
    },
    setPaintProperty: vi.fn(),
    setLayoutProperty: (id: string, k: string, v: unknown) => void ((looks.get(id)!.layout ??= {})[k] = v),
    setLayerZoomRange: vi.fn(),
    getZoom: () => 3,
    getPitch: () => 0,
    on: vi.fn(),
    off: vi.fn()
  };
  return { map, order, shown: (id: string) => looks.get(id)?.layout?.visibility !== 'none' };
}

async function build(layer: string) {
  const store = new Store({ ...DEFAULT_STATE, layer });
  const m = fakeMap(await loadBasemap(false, { chart: layer === 'chart' }));
  const overlays = new ChartOverlays({ store, settings: { dark: () => false } } as never, m.map as never);
  return { store, overlays, ...m };
}

describe('chart layers of a map', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(raw)))));
  afterEach(() => vi.unstubAllGlobals());

  it('turns the weather look into the chart look and back, with seamarks over the labels', async () => {
    const { store, order, shown } = await build('wind');
    expect(order.indexOf(SEAMARKS_LAYER)).toBe(order.indexOf(SEAMARKS_ANCHOR) - 1);
    store.update({ layer: 'chart' });
    await flush();
    expect([shown(CHART_DEPTHS), shown(LAND_VEIL)]).toEqual([true, false]);
    expect(order.indexOf(SEAMARKS_LAYER)).toBe(order.indexOf(SEAMARKS_ANCHOR) - 1);
    store.update({ layer: 'temp' });
    await flush();
    expect([shown(CHART_DEPTHS), shown(LAND_VEIL)]).toEqual([false, true]);
    expect(order).toContain(SEAMARKS_LAYER);
    store.update({ seamarks: false });
    await flush();
    expect(order).not.toContain(SEAMARKS_LAYER);
  });

  it('waits for the graphics context before it touches the map, then catches up', async () => {
    const { store, overlays, map, shown } = await build('wind');
    map.style = null;
    store.update({ layer: 'chart' });
    await flush();
    expect(shown(CHART_DEPTHS)).toBe(false);
    map.style = {};
    overlays.rebuild();
    expect(shown(CHART_DEPTHS)).toBe(true);
  });

  it('says why there are no depths when the view is too wide', async () => {
    const { overlays } = await build('chart');
    const seen: DepthState[] = [];
    overlays.subscribe((s) => seen.push(s));
    await flush();
    expect(seen.at(-1)!.kind).toBe('far');
  });
});

describe('sea marks in the key', () => {
  const key = (marks: DepthState['marks']) =>
    new ChartKey({ store: new Store({ ...DEFAULT_STATE, layer: 'chart' }), announce: () => undefined } as never, { subscribe: (l: (s: DepthState) => void) => (l({ kind: 'ok', spacingM: 115, marks }), () => undefined) } as never).el.querySelector<HTMLElement>('.chart-key__marks')!;

  it('says when they are drawn from the device, and when they are missing', () => {
    expect(key('live').hidden).toBe(true);
    expect(key('saved').hidden).toBe(false);
    expect(key('saved').textContent).toMatch(/enregistrées.*OpenStreetMap.*2026/);
    expect(key('missing').textContent).toMatch(/^Balises, phares et dangers manquants ici/);
  });
});

describe('depth key', () => {
  it('always says what the depths are, or why there are none', () => {
    expect(depthNote({ kind: 'ok', spacingM: 115 })).toMatch(/115 m/);
    expect(depthNote({ kind: 'ok', spacingM: 1850 })).toMatch(/1,9 km|1,85 km/);
    for (const kind of ['far', 'close', 'none', 'error', 'off', 'loading'] as const) expect(depthNote({ kind, spacingM: 115 }).length).toBeGreaterThan(10);
  });

  it('shows the safety wording and the zero of the depths, and toggles the wind', async () => {
    const store = new Store({ ...DEFAULT_STATE, layer: 'chart' });
    const key = new ChartKey({ store, announce: () => undefined } as never, { subscribe: (l: (s: DepthState) => void) => (l({ kind: 'ok', spacingM: 115 }), () => undefined) } as never);
    expect(key.el.textContent).toContain('pas une carte marine officielle');
    expect(key.el.textContent).toMatch(/marée non comprise/i);
    const wind = key.el.querySelector<HTMLInputElement>('input[role="switch"]')!;
    wind.checked = true;
    wind.dispatchEvent(new Event('change'));
    expect(store.get().arrows).toBe(true);
  });
});

describe('depth under the pointer', () => {
  it('is rounded to the shallow side and never invented', () => {
    expect(depthLabel(7.9)).toBe('fond env. 7 m');
    expect(depthLabel(0.6)).toBe('fond de moins de 1 m');
    expect(depthLabel(-1.2)).toBe('découvre à basse mer');
    expect(depthLabel(NaN)).toBe('profondeur inconnue');
    expect(depthLabel(-20)).toBe('profondeur inconnue');
  });
});

describe('coast of the chart when basemap tiles fail', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(raw)))));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** A chart of Belle-Île at zoom 10 whose tile events are fired by hand. */
  async function chart(layer = 'chart') {
    const built = await build(layer);
    const drawn: { features: unknown[] }[] = [];
    const reloads: unknown[] = [];
    const basemap = { type: 'vector', url: 'x', maxzoom: 14 };
    Object.assign(built.map, {
      getZoom: () => 10,
      refreshTiles: (id: string, tiles: unknown[]) => reloads.push([id, tiles.length]),
      getBounds: () => ({ getWest: () => -3.3, getEast: () => -3.2, getSouth: () => 47.3, getNorth: () => 47.35 }),
      getSource: (id: string) => (id === 'openmaptiles' ? basemap : id === CHART_UNREAD ? { setData: (d: { features: unknown[] }) => drawn.push(d) } : undefined)
    });
    const listeners = (type: string) => (built.map.on as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === type).map((c) => c[1] as (e: unknown) => void);
    const tile = (type: 'error' | 'sourcedata', state: string, levelsUp: number, sourceId = 'openmaptiles') =>
      listeners(type).forEach((l) => l({ sourceId, tile: { state, tileID: { canonical: { z: 10 - levelsUp, x: 502 >> levelsUp, y: 358 >> levelsUp } } } }));
    const states: DepthState[] = [];
    built.overlays.subscribe((s) => states.push(s));
    return { ...built, drawn, reloads, tile, last: () => states.at(-1)! };
  }

  it('says a coarse coast once the climb ends on a far ancestor, and nothing before', async () => {
    vi.useFakeTimers();
    const { tile, last, drawn } = await chart();
    for (const up of [0, 1, 2]) tile('error', 'errored', up);
    vi.advanceTimersByTime(500);
    expect(last().coast).toBeUndefined();
    tile('sourcedata', 'loaded', 3);
    vi.advanceTimersByTime(500);
    expect(last().coast).toBe('coarse');
    expect(drawn).toEqual([]);
    expect(coastNote(last())).toMatch(/approximatif/);
  });

  it('paints the tiles with nothing to draw, and takes the paint away when one loads', async () => {
    vi.useFakeTimers();
    const { tile, last, drawn } = await chart();
    for (let up = 0; up <= 10; up++) tile('error', 'errored', up);
    vi.advanceTimersByTime(500);
    expect(last().coast).toBe('none');
    expect(drawn.at(-1)!.features).toHaveLength(1);
    expect(coastNote(last())).toMatch(/ni la terre ni la mer/);
    tile('sourcedata', 'loaded', 0);
    vi.advanceTimersByTime(500);
    expect(last().coast).toBeUndefined();
    expect(drawn.at(-1)!.features).toHaveLength(0);
  });

  it('ignores the tiles of the other sources, and paints no grey under the weather', async () => {
    vi.useFakeTimers();
    const other = await chart();
    for (let up = 0; up <= 10; up++) other.tile('error', 'errored', up, 'kornog-depth');
    vi.advanceTimersByTime(500);
    expect(other.last().coast).toBeUndefined();
    const weather = await chart('wind');
    for (let up = 0; up <= 10; up++) weather.tile('error', 'errored', up);
    vi.advanceTimersByTime(500);
    // Said, for the weather note, but not painted over the field
    expect(weather.last().coast).toBe('none');
    expect(weather.drawn).toEqual([]);
  });

  /**
   * Tilted to 60°: the foreground is drawn four times larger than the middle of the screen, the
   * distance four times smaller. The middle is at latitude 47.325, row 400 of an 800 px map.
   */
  function tilt(map: object) {
    const scale = (y: number) => 0.0005 * 4 ** ((400 - y) / 300); // degrees of longitude per pixel
    Object.assign(map, {
      getPitch: () => 60,
      getCenter: () => ({ lng: -3.25, lat: 47.325 }),
      getContainer: () => ({ clientWidth: 400, clientHeight: 800 }),
      unproject: ([x, y]: [number, number]) => ({ lng: -3.25 + (x - 200) * scale(y), lat: 47.325 + (400 - y) * 0.00002 }),
      project: (at: [number, number] | { lng: number; lat: number }) => {
        const [lng, lat] = Array.isArray(at) ? at : [at.lng, at.lat];
        const y = 400 - (lat - 47.325) / 0.00002;
        return { x: 200 + (lng + 3.25) / scale(y), y };
      }
    });
  }

  it('judges a tilted chart where the boat is, not at the middle of the screen', async () => {
    vi.useFakeTimers();
    const { map, tile, last, overlays } = await chart();
    tilt(map);
    // One level short at the middle of the screen (zoom 10), three short where the boat is drawn (zoom 12)
    tile('error', 'errored', 0);
    tile('sourcedata', 'loaded', 1);
    overlays.boat = () => ({ lat: 47.319, lon: -3.25 });
    vi.advanceTimersByTime(500);
    expect(last().coast).toBe('coarse');
  });

  it('takes the foreground of a tilted chart when no boat is on screen', async () => {
    vi.useFakeTimers();
    const { map, tile, last } = await chart();
    tilt(map);
    tile('error', 'errored', 0);
    tile('sourcedata', 'loaded', 1);
    vi.advanceTimersByTime(500);
    expect(last().coast).toBe('coarse');
  });

  it('says nothing of a tilted chart drawn as finely as the foreground asks, or of a flat one', async () => {
    vi.useFakeTimers();
    const fine = await chart();
    tilt(fine.map);
    // The tiles the foreground asks for are there; a failure elsewhere does not speak for them
    fine.overlays.boat = () => ({ lat: 47.319, lon: -3.25 });
    const n = (z: number, lat: number, lon: number) => ({ z, x: Math.floor(((lon + 180) / 360) * 2 ** z), y: Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z) });
    const fire = (type: 'error' | 'sourcedata', state: string, canonical: object) =>
      (fine.map.on as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === type).forEach((c) => (c[1] as (e: unknown) => void)({ sourceId: 'openmaptiles', tile: { state, tileID: { canonical } } }));
    fire('sourcedata', 'loaded', n(12, 47.319, -3.25));
    fire('sourcedata', 'loaded', n(11, 47.317, -3.25));
    fire('error', 'errored', n(12, 47.4, -3.0));
    vi.advanceTimersByTime(500);
    expect(fine.last().coast).toBeUndefined();

    const flat = await chart();
    flat.tile('error', 'errored', 0);
    flat.tile('sourcedata', 'loaded', 1);
    vi.advanceTimersByTime(500);
    expect(flat.last().coast).toBeUndefined();
  });

  it('says so when a region saved at a lower zoom is stretched, with no tile failing', async () => {
    vi.useFakeTimers();
    const { map, tile, last } = await chart();
    Object.assign(map, { getZoom: () => 13, getSource: (id: string) => (id === 'openmaptiles' ? { type: 'vector', tiles: ['x'], maxzoom: 10 } : undefined) });
    tile('sourcedata', 'loaded', 0);
    vi.advanceTimersByTime(500);
    expect(last().coast).toBe('coarse');
  });

  it('asks again for the tiles that failed when the network returns, and keeps what it says until they load', async () => {
    vi.useFakeTimers();
    let online: (s: string) => void = () => undefined;
    const store = new Store({ ...DEFAULT_STATE, layer: 'chart' });
    const m = fakeMap(await loadBasemap(false, { chart: true }));
    const reloads: unknown[] = [];
    Object.assign(m.map, {
      getZoom: () => 10,
      getBounds: () => ({ getWest: () => -3.3, getEast: () => -3.2, getSouth: () => 47.3, getNorth: () => 47.35 }),
      getSource: (id: string) => (id === 'openmaptiles' ? { type: 'vector', url: 'x' } : undefined),
      refreshTiles: (id: string, tiles: unknown[]) => reloads.push([id, tiles])
    });
    const connectivity = { subscribe: (l: (s: string) => void) => ((online = l), () => undefined), onConfirmed: () => () => undefined, confirmedOffline: false, state: 'online', reportSuccess: () => undefined, reportFailure: () => undefined };
    const overlays = new ChartOverlays({ store, settings: { dark: () => false }, connectivity } as never, m.map as never);
    const states: DepthState[] = [];
    overlays.subscribe((s) => states.push(s));
    online('online');
    expect(reloads).toEqual([]);
    const fire = (state: string, up: number) =>
      (m.map.on as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === 'error' || c[0] === 'sourcedata').forEach((c) => (c[1] as (e: unknown) => void)({ sourceId: 'openmaptiles', tile: { state, tileID: { canonical: { z: 10 - up, x: 502 >> up, y: 358 >> up } } } }));
    for (let up = 0; up <= 10; up++) fire('errored', up);
    vi.advanceTimersByTime(500);
    expect(states.at(-1)!.coast).toBe('none');
    online('online');
    expect(reloads).toHaveLength(1);
    expect((reloads[0] as [string, unknown[]])[0]).toBe('openmaptiles');
    expect((reloads[0] as [string, unknown[]])[1]).toHaveLength(11);
    // Still grey until a tile answers
    expect(states.at(-1)!.coast).toBe('none');
    fire('loaded', 0);
    vi.advanceTimersByTime(500);
    expect(states.at(-1)!.coast).toBeUndefined();
  });

  it('says that the basemap has not come when no tile of it has answered, and paints all of the chart as unknown', async () => {
    vi.useFakeTimers();
    const { map, tile, last } = await chart();
    const setData = vi.fn();
    Object.assign(map, { getSource: (id: string) => (id === 'openmaptiles' ? { type: 'vector' } : id === CHART_UNREAD ? { setData } : undefined) });
    vi.advanceTimersByTime(1000);
    expect(last().coast).toBeUndefined();
    vi.advanceTimersByTime(3000);
    expect(last().coast).toBe('late');
    const [[west]] = setData.mock.calls.at(-1)![0].features[0].geometry.coordinates;
    expect(west[0]).toBe(-180);
    expect(coastNote(last())).toContain('ni la terre ni la mer');
    tile('sourcedata', 'loaded', 0);
    vi.advanceTimersByTime(500);
    expect(last().coast).toBeUndefined();
    expect(setData.mock.calls.at(-1)![0].features).toEqual([]);
  });

  it('asks again for the address of the tiles when the network returns', async () => {
    let online: (s: string) => void = () => undefined;
    const store = new Store({ ...DEFAULT_STATE, layer: 'chart' });
    const m = fakeMap(await loadBasemap(false, { chart: true }));
    const setUrl = vi.fn();
    Object.assign(m.map, { getStyle: () => ({ sources: { openmaptiles: { type: 'vector', url: 'x' } } }), getSource: (id: string) => (id === 'openmaptiles' ? { type: 'vector', url: 'x', setUrl } : undefined) });
    const connectivity = { subscribe: (l: (s: string) => void) => ((online = l), () => undefined), onConfirmed: () => () => undefined, confirmedOffline: false, state: 'online', reportSuccess: () => undefined, reportFailure: () => undefined };
    new ChartOverlays({ store, settings: { dark: () => false }, connectivity } as never, m.map as never);
    online('online');
    expect(setUrl).toHaveBeenCalledWith('x');
  });
});

describe('the key folds', () => {
  const root = document.documentElement;
  const build = () => new ChartKey({ store: new Store({ ...DEFAULT_STATE, layer: 'chart' }), announce: () => undefined } as never, { subscribe: (l: (s: DepthState) => void) => (l({ kind: 'ok', spacingM: 115 }), () => undefined) } as never).el;
  const toggle = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('[data-testid="chart-key-toggle"]')!;
  afterEach(() => {
    root.removeAttribute('data-compact');
    root.style.fontSize = '';
  });

  it('starts open on a computer, folded on a phone and in large text', () => {
    expect(toggle(build()).getAttribute('aria-expanded')).toBe('true');
    root.setAttribute('data-compact', '');
    expect(toggle(build()).getAttribute('aria-expanded')).toBe('false');
    root.removeAttribute('data-compact');
    root.style.fontSize = '32px';
    expect(toggle(build()).getAttribute('aria-expanded')).toBe('false');
  });

  it('says once that it is no official chart, folded or open, and the whole warning when open', () => {
    root.setAttribute('data-compact', '');
    const el = build();
    const said = () => el.textContent!.split('pas une carte marine officielle').length - 1;
    expect(said()).toBe(1);
    expect(el.querySelector<HTMLElement>('.chart-key__more')!.hidden).toBe(true);
    toggle(el).click();
    expect(toggle(el).getAttribute('aria-expanded')).toBe('true');
    expect(el.querySelector<HTMLElement>('.chart-key__more')!.hidden).toBe(false);
    expect(said()).toBe(1);
    expect(el.querySelector('.chart-key__warning')!.textContent).toBe(CHART_WARNING);
  });
});
