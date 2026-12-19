/**
 * OpenSeaMap seamarks (buoys, lights, beacons) as a transparent raster overlay. It sits at the top
 * of the weather stack, just under the basemap anchor, so labels and roads stay above it.
 *
 * Tiles are shown with a plain image request: MapLibre needs no CORS for display (the server
 * sends `access-control-allow-origin: *` anyway). Nothing is fetched below zoom 9.
 */
import type { LayerSpecification, Map as MapLibreMap, RasterSourceSpecification } from 'maplibre-gl';
import type { AppContext } from '../app';

export const SEAMARKS_SOURCE = 'kornog-seamarks-src';
export const SEAMARKS_LAYER = 'kornog-seamarks';
export const SEAMARKS_TILES = 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png';
export const SEAMARKS_MIN_ZOOM = 9;

export function seamarkSource(): RasterSourceSpecification {
  return {
    type: 'raster',
    tiles: [SEAMARKS_TILES],
    tileSize: 256,
    maxzoom: 18,
    attribution: '© <a href="https://www.openseamap.org/" target="_blank" rel="noopener">OpenSeaMap contributors</a>'
  };
}

export function seamarkLayer(): LayerSpecification {
  return { id: SEAMARKS_LAYER, type: 'raster', source: SEAMARKS_SOURCE, minzoom: SEAMARKS_MIN_ZOOM, paint: { 'raster-fade-duration': 150 } };
}

export class SeamarksOverlay {
  private on = false;

  constructor(private map: MapLibreMap, private beforeId: string) {}

  /** Switch the overlay on or off. */
  set(on: boolean): void {
    this.on = on;
    if (on) this.add();
    else this.remove();
  }

  /** Re-add the overlay after the basemap style was replaced, above the weather layers rebuilt meanwhile. */
  rebuild(): void {
    if (!this.on) return;
    this.remove();
    this.add();
  }

  private add(): void {
    const map = this.map;
    if (!map.getSource(SEAMARKS_SOURCE)) map.addSource(SEAMARKS_SOURCE, seamarkSource());
    if (map.getLayer(SEAMARKS_LAYER)) return;
    map.addLayer(seamarkLayer(), map.getLayer(this.beforeId) ? this.beforeId : undefined);
  }

  private remove(): void {
    const map = this.map;
    if (map.getLayer(SEAMARKS_LAYER)) map.removeLayer(SEAMARKS_LAYER);
    if (map.getSource(SEAMARKS_SOURCE)) map.removeSource(SEAMARKS_SOURCE);
  }
}

/** Keep the overlay in step with the `seamarks` state. */
export function bindSeamarks(ctx: AppContext, map: MapLibreMap, beforeId: string): SeamarksOverlay {
  const overlay = new SeamarksOverlay(map, beforeId);
  overlay.set(ctx.store.get().seamarks);
  ctx.store.on(['seamarks'], (s) => overlay.set(s.seamarks));
  return overlay;
}
