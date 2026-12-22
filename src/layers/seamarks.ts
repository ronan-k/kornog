/**
 * OpenSeaMap seamarks (buoys, lights, beacons) as a transparent raster overlay. It sits over
 * every label: a place name must not hide a buoy. The tiles go through the app's own painter
 * (chart-tiles.ts), which puts a pale edge around the marks. Nothing is fetched below zoom 9.
 */
import type { LayerSpecification, Map as MapLibreMap, RasterSourceSpecification } from 'maplibre-gl';

export const SEAMARKS_SOURCE = 'kornog-seamarks-src';
export const SEAMARKS_LAYER = 'kornog-seamarks';
export const SEAMARKS_TILES = 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png';
/** Scheme of the tiles once repainted. */
export const SEAMARKS_PROTOCOL = 'kornog-seamarks';
export const SEAMARKS_MIN_ZOOM = 9;

export function seamarkSource(dark = false): RasterSourceSpecification {
  return {
    type: 'raster',
    tiles: [`${SEAMARKS_PROTOCOL}://${dark ? 'dark' : 'light'}/{z}/{x}/{y}`],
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

  constructor(
    private map: MapLibreMap,
    private beforeId: string,
    private dark: () => boolean = () => false
  ) {}

  /** Switch the overlay on or off. */
  set(on: boolean): void {
    this.on = on;
    if (on) this.add();
    else this.remove();
  }

  /** Re-add the overlay after the basemap style was replaced, in the edge colour of the theme. */
  rebuild(): void {
    if (!this.on) return;
    this.remove();
    this.add();
  }

  private add(): void {
    const map = this.map;
    if (!map.getSource(SEAMARKS_SOURCE)) map.addSource(SEAMARKS_SOURCE, seamarkSource(this.dark()));
    if (map.getLayer(SEAMARKS_LAYER)) return;
    map.addLayer(seamarkLayer(), map.getLayer(this.beforeId) ? this.beforeId : undefined);
  }

  private remove(): void {
    const map = this.map;
    if (map.getLayer(SEAMARKS_LAYER)) map.removeLayer(SEAMARKS_LAYER);
    if (map.getSource(SEAMARKS_SOURCE)) map.removeSource(SEAMARKS_SOURCE);
  }
}
