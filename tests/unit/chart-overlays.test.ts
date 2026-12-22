import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StyleSpecification } from 'maplibre-gl';
import { ChartOverlays, type DepthState } from '../../src/layers/chart-overlays';
import { SEAMARKS_LAYER } from '../../src/layers/seamarks';
import { CHART_DEPTHS, LAND_VEIL, SEAMARKS_ANCHOR, loadBasemap } from '../../src/map/basemap';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { ChartKey, depthNote } from '../../src/ui/chart-key';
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
    expect(order).not.toContain(SEAMARKS_LAYER);
    store.update({ layer: 'chart' });
    await flush();
    expect([shown(CHART_DEPTHS), shown(LAND_VEIL)]).toEqual([true, false]);
    expect(order.indexOf(SEAMARKS_LAYER)).toBe(order.indexOf(SEAMARKS_ANCHOR) - 1);
    store.update({ layer: 'temp' });
    await flush();
    expect([shown(CHART_DEPTHS), shown(LAND_VEIL)]).toEqual([false, true]);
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
