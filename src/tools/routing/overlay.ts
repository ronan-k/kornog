/**
 * Map layers for the optimised route: the isochrones (thin, muted) and the route itself (dashed,
 * accent token over a light casing). Re-added after a basemap swap, like the waypoint layers.
 */
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { bearing, densify, type LatLon } from '../geo';
import { token } from '../../ui/dom';

const ISO = 'tool-route-iso';
const OPT = 'tool-route-opt';
const CASING = 'tool-route-opt-casing';
const HL = 'tool-route-hl';
const empty = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] });

export class RoutingOverlay {
  private route: LatLon[] = [];
  private fronts: LatLon[][] = [];
  private origin: LatLon | null = null;
  private hl: [LatLon, LatLon] | null = null;
  private off: (() => void) | null = null;

  constructor(private map: MapLibreMap | null) {
    if (!map) return;
    const onStyle = () => this.addLayers();
    map.on('style.load', onStyle);
    this.off = () => map.off('style.load', onStyle);
    this.addLayers();
  }

  private addLayers() {
    const map = this.map;
    if (!map) return;
    for (const id of [ISO, OPT, HL]) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: empty() });
    // Under the waypoint dots, over everything else
    const before = map.getLayer('tool-route-points') ? 'tool-route-points' : undefined;
    if (!map.getLayer(ISO))
      map.addLayer({ id: ISO, type: 'line', source: ISO, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': token('--color-text-muted', '--color-text'), 'line-width': 0.8, 'line-opacity': 0.7 } }, before);
    if (!map.getLayer(CASING))
      map.addLayer({ id: CASING, type: 'line', source: OPT, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': token('--color-surface-solid', '--color-bg'), 'line-width': 7, 'line-opacity': 0.85 } }, before);
    if (!map.getLayer(OPT))
      map.addLayer({ id: OPT, type: 'line', source: OPT, layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': token('--color-accent', '--color-text'), 'line-width': 4, 'line-dasharray': [3, 1.5] } }, before);
    if (!map.getLayer(HL))
      map.addLayer({ id: HL, type: 'line', source: HL, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': token('--color-chart-now', '--color-accent'), 'line-width': 7, 'line-opacity': 0.9 } }, before);
    this.render();
  }

  /** Emphasise one leg (chosen in the plan table), or none. */
  highlight(from: LatLon | null, to?: LatLon) {
    this.hl = from && to ? [from, to] : null;
    this.render();
  }

  /** Draw the optimised route and the isochrones (each front ordered by bearing from the start). */
  set(route: LatLon[], isochrones: LatLon[][], start: LatLon) {
    this.route = route;
    this.fronts = isochrones;
    this.origin = start;
    this.render();
  }

  clear() {
    this.route = [];
    this.fronts = [];
    this.origin = null;
    this.hl = null;
    this.render();
  }

  private render() {
    const map = this.map;
    if (!map) return;
    const hl = map.getSource(HL) as GeoJSONSource | undefined;
    hl?.setData(this.hl ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: densify(this.hl, 16).map((p) => [p.lon, p.lat]) } }] } : empty());
    const opt = map.getSource(OPT) as GeoJSONSource | undefined;
    const iso = map.getSource(ISO) as GeoJSONSource | undefined;
    opt?.setData(
      this.route.length > 1
        ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: densify(this.route, 4).map((p) => [p.lon, p.lat]) } }] }
        : empty()
    );
    const origin = this.origin;
    const rhumb = origin && this.route.length ? bearing(origin, this.route[this.route.length - 1]) : 0;
    iso?.setData(
      origin && this.fronts.length
        ? {
            type: 'FeatureCollection',
            features: this.fronts
              .filter((f) => f.length > 1)
              .map((f) => {
                // Relative to the rhumb line, so a northbound route does not split at 0°/360°
                const rel = (p: LatLon) => ((((bearing(origin, p) - rhumb + 180) % 360) + 360) % 360) - 180;
                const sorted = f.slice().sort((a, b) => rel(a) - rel(b));
                return { type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: sorted.map((p) => [p.lon, p.lat]) } };
              })
          }
        : empty()
    );
  }

  destroy() {
    this.off?.();
    this.off = null;
    const map = this.map;
    if (!map) return;
    for (const id of [HL, OPT, CASING, ISO]) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of [HL, OPT, ISO]) if (map.getSource(id)) map.removeSource(id);
  }
}
