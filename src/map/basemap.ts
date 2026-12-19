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
  const layers = style.layers.filter((l) => !/^(building|road_oneway)/.test(l.id));
  let firstAbove = layers.findIndex((l) => ABOVE_WEATHER.test(l.id) || l.type === 'symbol');
  if (firstAbove < 0) firstAbove = layers.length;
  const vectorSource = Object.keys(style.sources).find((k) => style.sources[k].type === 'vector') ?? 'openmaptiles';

  // An invisible anchor marks where weather layers go.
  const anchor: LayerSpecification = { id: WEATHER_ANCHOR, type: 'background', layout: { visibility: 'none' }, paint: {} };
  const coastline: LayerSpecification = {
    id: COASTLINE,
    type: 'line',
    source: vectorSource,
    'source-layer': 'water',
    filter: ['!=', ['get', 'class'], 'swimming_pool'],
    paint: {
      'line-color': coast,
      'line-width': ['interpolate', ['linear'], ['zoom'], 2, 0.5, 6, 0.9, 10, 1.2]
    }
  };

  const adjusted = layers.map((l): LayerSpecification => {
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
      return { ...l, paint: { ...(l.paint ?? {}), 'line-color': coast } } as LayerSpecification;
    }
    if (l.type === 'line' && /^(highway|tunnel|railway|bridge)/.test(l.id)) {
      // Roads stay as faint context on top of the field
      return { ...l, minzoom: Math.max(l.minzoom ?? 0, 6), paint: { ...(l.paint ?? {}), 'line-opacity': 0.45 } } as LayerSpecification;
    }
    return l;
  });

  return {
    ...style,
    layers: [...adjusted.slice(0, firstAbove), anchor, coastline, ...adjusted.slice(firstAbove)]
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
