/**
 * OpenFreeMap basemap, adjusted for weather: the weather field goes above land and water fills but
 * under roads, borders and labels; a coastline line is added on top of the field so coasts stay
 * readable over any colour, and labels get a halo strong enough for vivid backgrounds.
 */
import { L } from '../i18n';
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import type { BasemapRecord } from '../offline/regions';
import { DEPTH_MAX_ZOOM, DEPTH_MIN_ZOOM } from '../layers/depth/grid';
import { token } from '../ui/dom';

export const BASEMAP_URLS = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark'
} as const;

export const DEPTH_ATTRIBUTION = `${L('Profondeurs', 'Depths')} © <a href="https://emodnet.ec.europa.eu/en/bathymetry" target="_blank" rel="noopener">EMODnet Bathymetry Consortium</a>`;

/** Id of the layer the weather layers are inserted before. */
export const WEATHER_ANCHOR = 'kornog-weather-anchor';
export const COASTLINE = 'kornog-coastline';
/**
 * The same tiles, no deeper than zoom 5, for the coast between zooms 6 and 7: at zoom 6 the service cuts
 * the sea in two along the middle of about twenty tiles, and the cut would be drawn as a shore.
 */
export const COAST_SOURCE = 'kornog-coast-5';
export const POLE_FADE = 'kornog-pole-fade';
/** Land drawn over the weather field, so that the coast separates two surfaces and not two halves of one colour. */
export const LAND_VEIL = 'kornog-land';
/** Depth colours and figures of the chart view. */
export const CHART_DEPTHS = 'kornog-depth';
export const CHART_SOUNDINGS = 'kornog-soundings';
/** Parts of the chart with no tile to draw: neither land nor water. */
export const CHART_UNREAD = 'kornog-unread';
/** Seamarks go before this last layer: over every label, under what the tools draw. */
export const SEAMARKS_ANCHOR = 'kornog-seamarks-anchor';
/** The land veil: light on wide views, where the weather over land is read too, then nearly opaque close in. */
export const VEIL_ZOOMS = [10, 11.5] as const;
export const VEIL_OPACITY = [0.6, 0.86] as const;
/** Wide views of rain and temperature: they are read over land as much as at sea, so the veil hides less of them. */
export const VEIL_OPACITY_SOFT = 0.3;
/** The `raster-opacity` of the land veil. */
export function veilOpacity(soft = false): ExpressionSpecification {
  return ['interpolate', ['linear'], ['zoom'], VEIL_ZOOMS[0], soft ? VEIL_OPACITY_SOFT : VEIL_OPACITY[0], VEIL_ZOOMS[1], VEIL_OPACITY[1]];
}
/** Where the weather field stops (Web Mercator limit): the polar cap starts here. */
const MERCATOR_LIMIT = 85.0511;
/** The blend into the cap starts this far south of the limit, in degrees of latitude. */
const POLE_FADE_SPAN = 6;
const POLE_FADE_BANDS = 30;

const ABOVE_WEATHER = /^(tunnel|highway|railway|road|bridge|aeroway|boundary)/;

/**
 * Map colours are design tokens (--map-coast, --map-label, --map-halo in tokens.css), read when the
 * style is prepared, so the theme attribute must already be set. `dark` only names the tiles drawn here.
 */
export interface BasemapView {
  /** The chart look: land, water and depths, no weather. */
  chart?: boolean;
  depths?: boolean;
}

const isRoad = (id: string) => /^(highway|tunnel|railway|bridge|road|aeroway)/.test(id);
const shownIf = (on: boolean) => ({ visibility: on ? ('visible' as const) : ('none' as const) });

/** The chart look of a basemap layer. Same layers as the weather look: a switch only repaints them. */
function chartLook(l: LayerSpecification): LayerSpecification {
  // A pattern would be drawn instead of the colour
  const { 'fill-pattern': _pattern, ...kept } = (l.paint ?? {}) as Record<string, unknown>;
  const paint = (p: Record<string, unknown>) => ({ ...l, paint: { ...kept, ...p } }) as LayerSpecification;
  if (l.type === 'background') return paint({ 'background-color': token('--chart-land') });
  if (l.type === 'fill') {
    if (l.id === 'water') return paint({ 'fill-color': token('--chart-water') });
    if (l.id === 'building') return paint({ 'fill-color': token('--chart-building'), 'fill-outline-color': token('--chart-building') });
    if (l.id === 'road_area_pier') return paint({ 'fill-color': token('--chart-coast') });
    if (/residential/.test(l.id)) return paint({ 'fill-color': token('--chart-built'), 'fill-opacity': 1 });
    if (/wood|park/.test(l.id)) return paint({ 'fill-color': token('--chart-wood'), 'fill-opacity': 1 });
    return l;
  }
  if (l.type === 'symbol') {
    const water = /^water/.test(l.id);
    return paint({ 'text-color': token(water ? '--chart-water-label' : '--chart-label'), 'text-halo-color': token(water ? '--chart-water-halo' : '--chart-halo'), 'text-halo-width': 1.4 });
  }
  if (l.type !== 'line') return l;
  // River centrelines run on into the estuaries, where they would pass for a leading line
  if (l.id === 'waterway') return paint({ 'line-opacity': 0 });
  if (l.id === 'road_pier') return paint({ 'line-color': token('--chart-coast'), 'line-opacity': 1 });
  if (l.id.startsWith('boundary')) return paint({ 'line-color': token('--chart-road'), 'line-opacity': 0.7 });
  // Roads are landmarks at most: one thin tone, and no casing that would read as a coastline
  if (isRoad(l.id)) return { ...paint({ 'line-color': token('--chart-road'), 'line-opacity': /casing/.test(l.id) ? 0 : /minor|path|service/.test(l.id) ? 0.45 : 0.85 }), minzoom: Math.max(l.minzoom ?? 0, 7) } as LayerSpecification;
  return l;
}

/** Names in the reader's language, else the local one in Latin letters. Road numbers and the like are left as they are. */
const PLACE_NAME = ['coalesce', ['get', L('name:fr', 'name:en')], ['get', 'name:latin'], ['get', 'name']];
const MAP_CREDITS =
  `<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a>, ${L('données', 'data')} <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>`;

function inLanguage(l: LayerSpecification): LayerSpecification {
  if (l.type !== 'symbol' || !/"name/.test(JSON.stringify(l.layout?.['text-field'] ?? ''))) return l;
  return { ...l, layout: { ...l.layout, 'text-field': PLACE_NAME } } as LayerSpecification;
}

export function prepareStyle(style: StyleSpecification, dark = false, view: BasemapView = {}): StyleSpecification {
  const chart = Boolean(view.chart);
  const coast = token(chart ? '--chart-coast' : '--map-coast');
  const label = token('--map-label');
  const halo = token('--map-halo');
  const casing = token(chart ? '--chart-coast-casing' : '--map-coast-casing');
  const boundary = token('--map-boundary');
  const cap = token('--map-cap');
  const layers = style.layers.filter((l) => !/^road_oneway/.test(l.id)).map(inLanguage);
  let firstAbove = layers.findIndex((l) => ABOVE_WEATHER.test(l.id) || l.type === 'symbol');
  if (firstAbove < 0) firstAbove = layers.length;
  const vectorSource = Object.keys(style.sources).find((k) => style.sources[k].type === 'vector') ?? 'openmaptiles';

  const sources = Object.fromEntries(Object.entries(style.sources).map(([id, s]) => [id, s.type === 'vector' ? { ...s, attribution: s.attribution ?? MAP_CREDITS } : s]));

  // An invisible anchor marks where weather layers go.
  const anchor: LayerSpecification = { id: WEATHER_ANCHOR, type: 'background', layout: { visibility: 'none' }, paint: {} };
  // The OpenFreeMap `water` layer is OSM's water polygons, full detail up to z14 (the only water source
  // layer the tiles offer, so no separate high-zoom source is needed). Sea and ocean edges get the full
  // line; lakes, rivers and docks a finer one. A pale (or dark, in the dark theme) casing underneath keeps
  // the line readable over any weather colour.
  const waterEdge = ['!=', ['get', 'class'], 'swimming_pool'] as const;
  const isSea = ['in', ['get', 'class'], ['literal', ['ocean', 'sea']]];
  const width = (sea: number[], inland: number[]) =>
    ['interpolate', ['linear'], ['zoom'], 2, ['case', isSea, sea[0], inland[0]], 6, ['case', isSea, sea[1], inland[1]], 10, ['case', isSea, sea[2], inland[2]], 14, ['case', isSea, sea[3], inland[3]]];
  const base = sources[vectorSource] as { minzoom?: number; maxzoom?: number } | undefined;
  const uncut = !!base && (base.minzoom ?? 0) <= 5 && (base.maxzoom ?? 14) >= 6;
  const hiddenAt6 = uncut ? { 'line-opacity': ['step', ['zoom'], 1, 6, 0, 7, 1] } : {};
  const at6 = (l: LayerSpecification): LayerSpecification[] =>
    uncut ? [{ ...l, id: `${l.id}-6`, source: COAST_SOURCE, minzoom: 6, maxzoom: 7, paint: { ...l.paint, 'line-opacity': 1 } } as LayerSpecification, l] : [l];
  const coastCasing = {
    id: `${COASTLINE}-casing`,
    type: 'line',
    source: vectorSource,
    'source-layer': 'water',
    filter: waterEdge,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': casing, 'line-blur': 0.6, 'line-width': width([1.6, 2.6, 3.6, 4.4], [1, 1.8, 2.6, 3.2]), ...hiddenAt6 }
  } as unknown as LayerSpecification;
  const coastline = {
    id: COASTLINE,
    type: 'line',
    source: vectorSource,
    'source-layer': 'water',
    filter: waterEdge,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': coast, 'line-width': width([0.6, 1, 1.5, 2], [0.4, 0.7, 1, 1.4]), ...hiddenAt6 }
  } as unknown as LayerSpecification;

  // Past 85 degrees the field stops and the cap colour starts: a hard edge on the globe. Thin rings of the cap
  // colour whose opacity rises (smoothstep) toward the limit blend the field into it. Globe only: see setPoleFade.
  const south = MERCATOR_LIMIT - POLE_FADE_SPAN;
  const ring = (a: number, b: number) => [[[-180, a], [-90, a], [0, a], [90, a], [180, a], [180, b], [90, b], [0, b], [-90, b], [-180, b], [-180, a]]];
  const poleFade = {
    id: POLE_FADE,
    type: 'fill',
    source: POLE_FADE,
    layout: { visibility: 'none' },
    paint: { 'fill-color': cap, 'fill-opacity': ['get', 'a'], 'fill-antialias': false }
  } as unknown as LayerSpecification;
  const poleFadeSource = {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: Array.from({ length: POLE_FADE_BANDS }, (_, i) => {
        const a = south + (POLE_FADE_SPAN * i) / POLE_FADE_BANDS;
        const b = i === POLE_FADE_BANDS - 1 ? MERCATOR_LIMIT : south + (POLE_FADE_SPAN * (i + 1)) / POLE_FADE_BANDS;
        const t = (i + 1) / POLE_FADE_BANDS;
        return { type: 'Feature', properties: { a: +(t * t * (3 - 2 * t)).toFixed(3) }, geometry: { type: 'Polygon', coordinates: ring(a, b) } };
      })
    }
  };

  const theme = dark ? 'dark' : 'light';
  const veil = {
    id: LAND_VEIL,
    type: 'raster',
    source: LAND_VEIL,
    layout: shownIf(!chart),
    paint: { 'raster-opacity': veilOpacity(), 'raster-fade-duration': 0 }
  } as unknown as LayerSpecification;
  const depths = chart && view.depths !== false;
  const depthShade = {
    id: CHART_DEPTHS,
    type: 'raster',
    source: CHART_DEPTHS,
    minzoom: DEPTH_MIN_ZOOM,
    maxzoom: DEPTH_MAX_ZOOM,
    layout: shownIf(depths),
    paint: { 'raster-fade-duration': 0 }
  } as unknown as LayerSpecification;
  const soundings = {
    id: CHART_SOUNDINGS,
    type: 'symbol',
    source: CHART_SOUNDINGS,
    minzoom: 10,
    maxzoom: DEPTH_MAX_ZOOM,
    layout: { ...shownIf(depths), 'text-field': ['get', 'd'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-padding': 6 },
    paint: { 'text-color': token('--chart-sounding'), 'text-halo-color': token('--chart-water-halo'), 'text-halo-width': 1 }
  } as unknown as LayerSpecification;
  const unread = {
    id: CHART_UNREAD,
    type: 'fill',
    source: CHART_UNREAD,
    layout: shownIf(chart),
    paint: { 'fill-color': token('--chart-unknown'), 'fill-antialias': false }
  } as unknown as LayerSpecification;
  const drawn = (name: string, zooms: { minzoom: number; maxzoom: number }, attribution?: string) => ({ type: 'raster', tiles: [`${name}://${theme}/{z}/{x}/{y}`], tileSize: 512, ...zooms, ...(attribution ? { attribution } : {}) });
  const chartSources = {
    [LAND_VEIL]: drawn(LAND_VEIL, { minzoom: 0, maxzoom: 16 }),
    [CHART_DEPTHS]: drawn(CHART_DEPTHS, { minzoom: DEPTH_MIN_ZOOM, maxzoom: DEPTH_MAX_ZOOM - 1 }, DEPTH_ATTRIBUTION),
    [CHART_SOUNDINGS]: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    [CHART_UNREAD]: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } }
  } as unknown as StyleSpecification['sources'];

  const adjusted = layers.map((l): LayerSpecification => {
    if (l.id === 'building') return { ...(chart ? chartLook(l) : l), minzoom: Math.max(l.minzoom ?? 0, 14), layout: { ...(l.layout ?? {}), ...shownIf(chart) } } as LayerSpecification;
    if (chart) return chartLook(l);
    if (l.type === 'background') {
      return { ...l, paint: { ...(l.paint ?? {}), 'background-color': ['interpolate', ['linear'], ['zoom'], 4, cap, 5, token('--map-land')] } } as unknown as LayerSpecification;
    }
    if (l.type === 'fill' && l.id === 'water') {
      // In globe view the polar caps (past the Mercator limit of 85 degrees) are filled with this water
      // colour; it is the sea token so the caps blend with the ocean instead of showing as a grey or black disc
      return { ...l, paint: { ...(l.paint ?? {}), 'fill-color': cap } } as LayerSpecification;
    }
    if (l.type === 'symbol') {
      return {
        ...l,
        paint: {
          ...(l.paint ?? {}),
          'text-halo-color': halo,
          'text-halo-width': 1.6,
          'text-color': label
        }
      } as LayerSpecification;
    }
    if (l.type === 'line' && l.id.startsWith('boundary')) {
      return { ...l, paint: { ...(l.paint ?? {}), 'line-color': boundary } } as LayerSpecification;
    }
    if (l.type === 'line' && /^(highway|tunnel|railway|bridge)/.test(l.id)) {
      // Roads stay as faint context on top of the field, fainter still where they would compete with the coast
      return { ...l, minzoom: Math.max(l.minzoom ?? 0, 6), paint: { ...(l.paint ?? {}), 'line-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.45, 12, 0.22] } } as unknown as LayerSpecification;
    }
    return l;
  });

  const seamarksAnchor: LayerSpecification = { id: SEAMARKS_ANCHOR, type: 'background', layout: { visibility: 'none' }, paint: {} };
  const under = adjusted.slice(0, firstAbove);
  const water = under.findIndex((l) => l.id === 'water');
  // Over the land and water fills, under the depths (none where there is no tile) and every line and name
  under.splice(water < 0 ? under.length : water + 1, 0, unread, depthShade);

  return {
    ...style,
    sources: { ...sources, ...(uncut ? { [COAST_SOURCE]: { ...base, maxzoom: 5 } as unknown as StyleSpecification['sources'][string] } : {}), ...chartSources, [POLE_FADE]: poleFadeSource as unknown as StyleSpecification['sources'][string] },
    layers: [...under, veil, anchor, ...at6(coastCasing), ...at6(coastline), poleFade, soundings, ...adjusted.slice(firstAbove), seamarksAnchor]
  };
}

/** What `restyle` needs of a map. */
export interface Restylable {
  getLayer(id: string): unknown;
  setPaintProperty(id: string, name: never, value: never): unknown;
  setLayoutProperty(id: string, name: never, value: never): unknown;
  setLayerZoomRange(id: string, minzoom: number, maxzoom: number): unknown;
}

/** Take a map from one look to another without loading its style again: same layers, other colours. */
export function restyle(map: Restylable, from: StyleSpecification, to: StyleSpecification): void {
  const before = new Map(from.layers.map((l) => [l.id, l]));
  const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  for (const next of to.layers) {
    const prev = before.get(next.id);
    if (!prev || !map.getLayer(next.id)) continue;
    for (const part of ['paint', 'layout'] as const) {
      const a = (prev[part] ?? {}) as Record<string, unknown>;
      const b = (next[part] ?? {}) as Record<string, unknown>;
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (!differs(a[key], b[key])) continue;
        if (part === 'paint') map.setPaintProperty(next.id, key as never, b[key] as never);
        else map.setLayoutProperty(next.id, key as never, b[key] as never);
      }
    }
    if (prev.minzoom !== next.minzoom || prev.maxzoom !== next.maxzoom) map.setLayerZoomRange(next.id, next.minzoom ?? 0, next.maxzoom ?? 24);
  }
}

/** Show the weather or the chart look on a map whose basemap is loaded. */
export function setBasemapView(map: Restylable, dark: boolean, from: BasemapView, to: BasemapView): void {
  const raw = cache.get(dark ? 'dark' : 'light') ?? PLAIN_STYLE;
  restyle(map, prepareStyle(structuredClone(raw), dark, from), prepareStyle(structuredClone(raw), dark, to));
}

type Source = StyleSpecification['sources'][string];

/**
 * A copy of the style that draws from the tiles stored for a region. The vector source takes the
 * recorded tile template instead of its TileJSON `url`, so a newer tile version cannot point at tiles
 * never stored; `maxzoom` makes MapLibre overzoom the deepest stored tile rather than request more.
 */
export function pinStyle(style: StyleSpecification, region: BasemapRecord): StyleSpecification {
  const pinned = structuredClone(style);
  for (const [id, source] of Object.entries(pinned.sources)) {
    if (source.type === 'vector') {
      const { url: _url, ...rest } = source;
      pinned.sources[id] = { ...rest, tiles: [region.tileTemplate], maxzoom: region.maxZoom, attribution: region.attribution } satisfies Source;
    } else if (source.type === 'raster') {
      source.maxzoom = Math.min(source.maxzoom ?? region.rasterMaxZoom, region.rasterMaxZoom);
    }
  }
  return pinned;
}

/** Answers with the region whose tiles the basemap must use now, or null to load it live. */
export type BasemapRegionProvider = () => BasemapRecord | null;

const noRegion: BasemapRegionProvider = () => null;
let regionProvider = noRegion;

/** Called without an argument, goes back to the default: no region. */
export function setBasemapRegionProvider(provider: BasemapRegionProvider = noRegion): void {
  regionProvider = provider;
}

/** Unpinned styles as fetched: pinning is decided again at every load. */
const cache = new Map<string, StyleSpecification>();

/** A request without an answer: on a poor mobile network it can hang for minutes, and the whole map waits for it. */
class Stalled extends Error {}
const STALLED_MS = 15_000;

async function fetchStyle(url: string, patience = STALLED_MS, give = new AbortController()): Promise<StyleSpecification> {
  const timer = setTimeout(() => give.abort(new Stalled(L('Le fond de carte ne répond pas', 'The base map does not answer'))), patience);
  try {
    const r = await fetch(url, { signal: give.signal });
    if (!r.ok) throw new Error(L(`Fond de carte indisponible (${r.status})`, `Base map unavailable (${r.status})`));
    return (await r.json()) as StyleSpecification;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadBasemap(dark: boolean, view: BasemapView = {}): Promise<StyleSpecification> {
  const key = dark ? 'dark' : 'light';
  let style = cache.get(key);
  if (!style) {
    style = await fetchStyle(BASEMAP_URLS[key]).catch((e: unknown) => {
      if (!(e instanceof Stalled)) throw e;
      return fetchStyle(BASEMAP_URLS[key]);
    });
    cache.set(key, style);
  }
  return dress(style, dark, view);
}

function dress(raw: StyleSpecification, dark: boolean, view: BasemapView): StyleSpecification {
  const region = regionProvider();
  return prepareStyle(region ? pinStyle(raw, region) : structuredClone(raw), dark, view);
}

/**
 * What the map opens on while the basemap service has not answered: our own colours, and the water of
 * its tiles, which a saved region or the browser may hold. Same source and layer names as the real
 * style. No name of a place: names need glyphs of the same service, and a tile waits for them.
 */
const PLAIN_STYLE: StyleSpecification = {
  version: 8,
  // For the depth figures, on a source of their own
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
  layers: [
    { id: 'background', type: 'background', paint: {} },
    { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water', paint: { 'fill-antialias': true } }
  ]
};

/** The map does not wait longer than this for its real style. */
export const OPEN_WAIT_MS = 1200;
/** One request of the search that goes on behind: a weak signal can take a minute and still answer. */
const PATIENT_MS = 60_000;
const RETRY_FIRST_MS = 5000;
const RETRY_MAX_MS = 60_000;

const searches = new Map<string, Promise<void>>();
/** Told when a request ends without a style: the map opens at once then. */
const refused = new Set<(key: string) => void>();

/** Resolves once the style is there, however long it takes. */
function searchStyle(key: 'light' | 'dark'): Promise<void> {
  let search = searches.get(key);
  if (!search) {
    search = keepAsking(key).finally(() => searches.delete(key));
    searches.set(key, search);
  }
  return search;
}

async function keepAsking(key: 'light' | 'dark'): Promise<void> {
  for (let wait = RETRY_FIRST_MS; !cache.has(key); wait = Math.min(2 * wait, RETRY_MAX_MS)) {
    let back = () => {};
    // A request made before the network came back may hang on the dead connection
    const online = new Promise<void>((resolve) => (back = resolve));
    const give = new AbortController();
    const onOnline = () => (give.abort(new Stalled('online')), back());
    addEventListener('online', onOnline);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      cache.set(key, await fetchStyle(BASEMAP_URLS[key], PATIENT_MS, give));
    } catch {
      for (const l of refused) l(key);
      await Promise.race([online, new Promise((resolve) => (timer = setTimeout(resolve, wait)))]);
    } finally {
      clearTimeout(timer);
      removeEventListener('online', onOnline);
    }
  }
}

export interface OpenedBasemap {
  style: StyleSpecification;
  /** The style is the plain one: resolves when `loadBasemap` can give the real one. Null when it is the real one. */
  late: Promise<void> | null;
}

/** A style to draw on now. Never fails and never waits long: nothing at sea may hang on the basemap service. */
export async function openBasemap(dark: boolean, view: BasemapView = {}): Promise<OpenedBasemap> {
  const key = dark ? 'dark' : 'light';
  let late: Promise<void> | null = null;
  if (!cache.has(key)) {
    late = searchStyle(key);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onRefused: (k: string) => void = () => {};
    await Promise.race([
      late,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, OPEN_WAIT_MS);
        refused.add((onRefused = (k) => k === key && resolve()));
      })
    ]);
    clearTimeout(timer);
    refused.delete(onRefused);
  }
  const real = cache.get(key);
  return { style: dress(real ?? PLAIN_STYLE, dark, view), late: real ? null : late };
}

/** The polar blend belongs to the globe only: in Mercator the field simply ends at the map edge. */
export function setPoleFade(map: { getLayer(id: string): unknown; setLayoutProperty(id: string, name: string, value: string): unknown }, globe: boolean): void {
  if (map.getLayer(POLE_FADE)) map.setLayoutProperty(POLE_FADE, 'visibility', globe ? 'visible' : 'none');
}
