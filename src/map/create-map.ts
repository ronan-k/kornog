/**
 * The interactive map: MapLibre with the weather basemap, flat or globe projection, camera mirrored
 * to the app state, and the value picker under the cursor.
 */
import { L } from '../i18n';
import * as maplibregl from 'maplibre-gl';
import type { Map as MapLibreMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre looks for its worker next to its own module, which no longer exists once bundled:
// ship the worker file as an asset and point MapLibre at it.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { omProtocol } from '@openmeteo/weather-map-layer';
import { detectGpuSupport } from '@openmeteo/weather-map-layer/gpu';
import { lightMode, smoothEdges } from '../boot-guard';
import { followPixelRatio, mapPixelRatio, watchFluidity } from './drawing-scale';
import type { Store } from '../state/store';
import { addChartProtocols } from '../layers/chart-tiles';
import { basemapView } from './chart-view';
import { rememberMapGlState } from './gl-state';
import { setWaterMap } from './water-tiles';
import { openBasemap, setPoleFade } from './basemap';
import { watchBasemapTiles } from './tile-fallback';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

let protocolAdded = false;

export function webgl2Available(): boolean {
  try {
    return detectGpuSupport().webgl2;
  } catch {
    return false;
  }
}

/** `late`: the map is there with our plain style; resolves when the real one can be put in its place (see openBasemap). */
export async function createMap(container: HTMLElement, store: Store, dark: boolean): Promise<{ map: MapLibreMap; late: Promise<void> | null }> {
  if (!protocolAdded) {
    maplibregl.addProtocol('om', omProtocol as Parameters<typeof maplibregl.addProtocol>[1]);
    addChartProtocols(maplibregl.addProtocol);
    protocolAdded = true;
  }
  const s = store.get();
  const { style, late } = await openBasemap(dark, basemapView(s));
  const map = new maplibregl.Map({
    container,
    style,
    center: [s.lon, s.lat],
    zoom: s.zoom,
    bearing: s.bearing,
    pitch: s.pitch,
    maxPitch: 75,
    attributionControl: false,
    // Our own keyboard handling announces moves; MapLibre's stays for arrows/+/-
    keyboard: true,
    locale: { 'Map.Title': L('Carte', 'Map'), 'Marker.Title': L('Repère', 'Marker'), 'AttributionControl.ToggleAttribution': L('Sources de la carte', 'Map sources') },
    dragRotate: true,
    renderWorldCopies: true,
    // High-DPR phones (3x) shade 2.25x more pixels than 2x for no visible gain on a weather field
    pixelRatio: mapPixelRatio(),
    canvasContextAttributes: { antialias: smoothEdges() },
    ...(lightMode() ? { maxTileCacheSize: 20 } : {})
  });
  followPixelRatio(map);
  watchFluidity(map);
  rememberMapGlState(map);
  watchBasemapTiles(map);
  setWaterMap(map);
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: L('Données météo <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a>', 'Weather data <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a>') }), 'bottom-left');
  // The panels of the tools stop above them, however many lines they take
  const credits = map.getContainer().querySelector<HTMLElement>('.maplibregl-ctrl-attrib');
  if (credits && typeof ResizeObserver !== 'undefined') new ResizeObserver(() => document.documentElement.style.setProperty('--credits-h', `${credits.offsetHeight}px`)).observe(credits);
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  // The style is enough to draw on. `load` also waits for every tile on screen, long on a weak network.
  await new Promise<void>((resolve) => map.once('style.load', () => resolve()));
  if (s.projection === 'globe') map.setProjection({ type: 'globe' });
  setPoleFade(map, s.projection === 'globe');
  bindCamera(map, store);
  return { map, late };
}

/** Keep the state's camera in sync with the map, both ways. */
function bindCamera(map: MapLibreMap, store: Store) {
  let fromMap = false;
  map.on('moveend', () => {
    const c = map.getCenter();
    fromMap = true;
    store.update({ lat: c.lat, lon: c.lng, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
    queueMicrotask(() => (fromMap = false));
  });
  store.on(['lat', 'lon', 'zoom', 'bearing', 'pitch'], (s) => {
    if (fromMap) return;
    const c = map.getCenter();
    if (Math.abs(c.lat - s.lat) > 1e-4 || Math.abs(c.lng - s.lon) > 1e-4 || Math.abs(map.getZoom() - s.zoom) > 0.01) {
      map.easeTo({ center: [s.lon, s.lat], zoom: s.zoom, bearing: s.bearing, pitch: s.pitch, duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600 });
    }
  });
  store.on(['projection'], (s) => {
    map.setProjection({ type: s.projection === 'globe' ? 'globe' : 'mercator' });
    setPoleFade(map, s.projection === 'globe');
  });
}
