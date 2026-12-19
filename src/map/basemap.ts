/**
 * OpenFreeMap basemap, adjusted for weather: the weather field goes above land and water fills but
 * under roads, borders and labels; a coastline line is added on top of the field so coasts stay
 * readable over any colour, and labels get a halo strong enough for vivid backgrounds.
 */
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { token } from '../ui/dom';

export const BASEMAP_URLS = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark'
} as const;

/** Id of the layer the weather layers are inserted before. */
export const WEATHER_ANCHOR = 'kornog-weather-anchor';
export const COASTLINE = 'kornog-coastline';

const ABOVE_WEATHER = /^(tunnel|highway|railway|road|bridge|aeroway|boundary)/;

/**
 * Map colours are design tokens (--map-coast, --map-label, --map-halo in tokens.css), read when the
 * style is prepared, so the theme attribute must already be set. `_dark` is kept for callers.
 */
export function prepareStyle(style: StyleSpecification, _dark = false): StyleSpecification {
  const coast = token('--map-coast');
  const label = token('--map-label');
  const halo = token('--map-halo');
  const casing = token('--map-coast-casing');
  const boundary = token('--map-boundary');
  const cap = token('--map-cap');
  const layers = style.layers.filter((l) => !/^(building|road_oneway)/.test(l.id));
  let firstAbove = layers.findIndex((l) => ABOVE_WEATHER.test(l.id) || l.type === 'symbol');
  if (firstAbove < 0) firstAbove = layers.length;
  const vectorSource = Object.keys(style.sources).find((k) => style.sources[k].type === 'vector') ?? 'openmaptiles';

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
  const coastCasing = {
    id: `${COASTLINE}-casing`,
    type: 'line',
    source: vectorSource,
    'source-layer': 'water',
    filter: waterEdge,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': casing, 'line-blur': 0.6, 'line-width': width([1.6, 2.6, 3.6, 4.4], [1, 1.8, 2.6, 3.2]) }
  } as unknown as LayerSpecification;
  const coastline = {
    id: COASTLINE,
    type: 'line',
    source: vectorSource,
    'source-layer': 'water',
    filter: waterEdge,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': coast, 'line-width': width([0.6, 1, 1.5, 2], [0.4, 0.7, 1, 1.4]) }
  } as unknown as LayerSpecification;

  const adjusted = layers.map((l): LayerSpecification => {
    if (l.type === 'background') {
      return { ...l, paint: { ...(l.paint ?? {}), 'background-color': cap } } as LayerSpecification;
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
      // Roads stay as faint context on top of the field
      return { ...l, minzoom: Math.max(l.minzoom ?? 0, 6), paint: { ...(l.paint ?? {}), 'line-opacity': 0.45 } } as LayerSpecification;
    }
    return l;
  });

  return {
    ...style,
    layers: [...adjusted.slice(0, firstAbove), anchor, coastCasing, coastline, ...adjusted.slice(firstAbove)]
  };
}

const cache = new Map<string, StyleSpecification>();

export async function loadBasemap(dark: boolean): Promise<StyleSpecification> {
  const key = dark ? 'dark' : 'light';
  let style = cache.get(key);
  if (!style) {
    const r = await fetch(BASEMAP_URLS[key]);
    if (!r.ok) throw new Error(`Fond de carte indisponible (${r.status})`);
    style = (await r.json()) as StyleSpecification;
    cache.set(key, style);
  }
  return prepareStyle(structuredClone(style), dark);
}
