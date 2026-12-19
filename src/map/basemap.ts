/**
 * OpenFreeMap basemap, adjusted for weather: the weather field goes above land and water fills but
 * under roads, borders and labels; a coastline line is added on top of the field so coasts stay
 * readable over any colour, and labels get a halo strong enough for vivid backgrounds.
 */
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';

export const BASEMAP_URLS = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark'
} as const;

/** Id of the layer the weather layers are inserted before. */
export const WEATHER_ANCHOR = 'zephyr-weather-anchor';
export const COASTLINE = 'zephyr-coastline';

const ABOVE_WEATHER = /^(tunnel|highway|railway|road|bridge|aeroway|boundary)/;

export function prepareStyle(style: StyleSpecification, dark: boolean): StyleSpecification {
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
      'line-color': dark ? 'rgb(255 255 255 / 0.55)' : 'rgb(15 23 42 / 0.55)',
      'line-width': ['interpolate', ['linear'], ['zoom'], 2, 0.5, 6, 0.9, 10, 1.2]
    }
  };

  const adjusted = layers.map((l): LayerSpecification => {
    if (l.type === 'symbol') {
      return {
        ...l,
        paint: {
          ...(l.paint ?? {}),
          'text-halo-color': dark ? 'rgb(11 17 32 / 0.85)' : 'rgb(255 255 255 / 0.9)',
          'text-halo-width': 1.6,
          'text-color': dark ? '#f1f5f9' : '#0f172a'
        }
      } as LayerSpecification;
    }
    if (l.type === 'line' && l.id.startsWith('boundary')) {
      return { ...l, paint: { ...(l.paint ?? {}), 'line-color': dark ? 'rgb(255 255 255 / 0.6)' : 'rgb(15 23 42 / 0.6)' } } as LayerSpecification;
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
