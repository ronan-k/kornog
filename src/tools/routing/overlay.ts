/**
 * Map layers for the computed routes: the way round the coast (solid, with a dot on each waypoint
 * added; the user's straight dashed line then fades), the isochrones (thin, muted) and the optimised
 * route (dashed, accent token over a light casing). The route chosen is drawn bold, the other one
 * thin; a tap on a line says which route it is. Re-added after a basemap swap, like the waypoint layers.
 */
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { bearing, densify, type LatLon } from '../geo';
import { token } from '../../ui/dom';

const ISO = 'tool-route-iso';
const OPT = 'tool-route-opt';
const CASING = 'tool-route-opt-casing';
const HL = 'tool-route-hl';
const WAY = 'tool-route-way';
const WAY_DOTS = 'tool-route-way-dots';
/** The user's own straight legs, drawn by the waypoints. */
const DIRECT = 'tool-route-line';
const empty = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] });

/** Half a finger, px. */
const TAP_PX = 12;

export class RoutingOverlay {
  private chosen: 'short' | 'fast' = 'short';
  private route: LatLon[] = [];
  private fronts: LatLon[][] = [];
  private origin: LatLon | null = null;
  private hl: [LatLon, LatLon] | null = null;
  private way: { points: LatLon[]; added: LatLon[] } | null = null;
  private off: (() => void) | null = null;

  constructor(private map: MapLibreMap | null) {
    if (!map) return;
    const onStyle = () => {
      this.addLayers();
      // The waypoints put their own line back after this: fade it again then
      setTimeout(() => this.fadeDirect(), 0);
    };
    map.on('style.load', onStyle);
    this.off = () => map.off('style.load', onStyle);
    this.addLayers();
  }

  private addLayers() {
    const map = this.map;
    if (!map) return;
    for (const id of [WAY, ISO, OPT, HL]) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: empty() });
    // Under the waypoint dots, over everything else
    const before = map.getLayer('tool-route-points') ? 'tool-route-points' : undefined;
    if (!map.getLayer(WAY))
      map.addLayer({ id: WAY, type: 'line', source: WAY, filter: ['==', ['geometry-type'], 'LineString'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': token('--color-accent', '--color-text'), 'line-width': 3 } }, before);
    if (!map.getLayer(WAY_DOTS))
      map.addLayer({ id: WAY_DOTS, type: 'circle', source: WAY, filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 3.5, 'circle-color': token('--color-surface-solid', '--color-bg'), 'circle-stroke-color': token('--color-accent', '--color-text'), 'circle-stroke-width': 2 } }, before);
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

  /** Draw the way round the coast, or nothing when the straight legs are followed. */
  setWay(way: { points: LatLon[]; added: LatLon[] } | null) {
    this.way = way;
    this.render();
  }

  /** Which of the two routes is the one shown. */
  choose(id: 'short' | 'fast') {
    this.chosen = id;
    this.fadeDirect();
  }

  /** The route drawn under this point of the screen, if any. */
  hit(p: { x: number; y: number }): 'short' | 'fast' | null {
    const map = this.map;
    if (!map) return null;
    const under = (ids: string[]) => {
      const layers = ids.filter((id) => map.getLayer(id));
      return layers.length > 0 && map.queryRenderedFeatures([[p.x - TAP_PX, p.y - TAP_PX], [p.x + TAP_PX, p.y + TAP_PX]], { layers }).length > 0;
    };
    // Where the two run together, the tap is for the one not shown yet
    const found = [under([OPT]) ? ('fast' as const) : null, under([this.way ? WAY : DIRECT]) ? ('short' as const) : null].filter((x) => x !== null);
    return found.find((x) => x !== this.chosen) ?? found[0] ?? null;
  }

  private fadeDirect() {
    const map = this.map;
    if (!map) return;
    const fast = this.chosen === 'fast' && this.route.length > 1;
    const set = (id: string, paint: 'line-opacity' | 'line-width', v: number) => {
      if (map.getLayer(id)) map.setPaintProperty(id, paint, v);
    };
    set(DIRECT, 'line-opacity', this.way ? 0.3 : fast ? 0.6 : 1);
    set(DIRECT, 'line-width', this.way || fast ? 2 : 4);
    set(WAY, 'line-opacity', fast ? 0.6 : 1);
    set(WAY, 'line-width', fast ? 2 : 5);
    set(OPT, 'line-opacity', fast ? 1 : 0.7);
    set(OPT, 'line-width', fast ? 5 : 2.5);
    set(CASING, 'line-opacity', fast ? 0.85 : 0);
    set(ISO, 'line-opacity', fast ? 0.7 : 0);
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
    const line = (points: LatLon[], per: number): GeoJSON.Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: densify(points, per).map((p) => [p.lon, p.lat]) } });
    const way = map.getSource(WAY) as GeoJSONSource | undefined;
    way?.setData(this.way ? { type: 'FeatureCollection', features: [line(this.way.points, 16), ...this.way.added.map((p): GeoJSON.Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }))] } : empty());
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
    this.fadeDirect();
  }

  destroy() {
    this.off?.();
    this.off = null;
    const map = this.map;
    if (!map) return;
    for (const id of [HL, OPT, CASING, ISO, WAY_DOTS, WAY]) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of [HL, OPT, ISO, WAY]) if (map.getSource(id)) map.removeSource(id);
  }
}
