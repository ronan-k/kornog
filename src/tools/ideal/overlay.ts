/**
 * On the map: the track as sailed (solid), the ideal route (dashed), the places both go through, and
 * the stretch where time was lost. Added again whenever the basemap is replaced.
 */
import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { h, token } from '../../ui/dom';
import type { LatLon } from '../geo';

const SOURCE = 'ideal-race';
const LAYERS = ['ideal-halo', 'ideal-lost', 'ideal-mine', 'ideal-best'] as const;

export interface Drawn {
  mine: LatLon[];
  best: LatLon[];
  /** Start, marks, finish. */
  places: { at: LatLon; label: string; name: string }[];
}

export class IdealOverlay {
  private drawn: Drawn = { mine: [], best: [], places: [] };
  private lost: LatLon[] = [];
  private markers: maplibregl.Marker[] = [];
  private on = false;
  private readonly onStyle = () => this.addLayers();

  constructor(private map: MapLibreMap | null) {}

  show(d: Drawn): void {
    const { map } = this;
    if (!map) return;
    if (!this.on) map.on('style.load', this.onStyle);
    this.on = true;
    this.drawn = d;
    this.lost = [];
    this.addLayers();
    for (const m of this.markers) m.remove();
    this.markers = d.places.map((p) => new maplibregl.Marker({ element: h('div.ideal-mark', { role: 'img', 'aria-label': p.name }, p.label) }).setLngLat([p.at.lon, p.at.lat]).addTo(map));
  }

  /** The stretch of a loss, or none. */
  point(lost: LatLon[]): void {
    this.lost = lost;
    this.render();
  }

  hide(): void {
    const { map } = this;
    if (!map || !this.on) return;
    this.on = false;
    map.off('style.load', this.onStyle);
    for (const m of this.markers) m.remove();
    this.markers = [];
    for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(SOURCE)) map.removeSource(SOURCE);
  }

  private addLayers(): void {
    const { map } = this;
    if (!map || !this.on) return;
    const add = (id: (typeof LAYERS)[number], roles: string[], paint: Record<string, unknown>) => {
      if (map.getLayer(id)) return;
      map.addLayer({ id, type: 'line', source: SOURCE, filter: ['in', ['get', 'role'], ['literal', roles]], layout: { 'line-cap': id === 'ideal-best' ? 'butt' : 'round', 'line-join': 'round' }, paint } as Parameters<MapLibreMap['addLayer']>[0]);
    };
    try {
      if (!map.getSource(SOURCE)) map.addSource(SOURCE, { type: 'geojson', data: this.data() });
      add('ideal-halo', ['mine', 'best'], { 'line-color': token('--color-surface-solid'), 'line-width': 7, 'line-opacity': 0.8 });
      add('ideal-lost', ['lost'], { 'line-color': token('--color-danger'), 'line-width': 11, 'line-opacity': 0.5 });
      add('ideal-mine', ['mine'], { 'line-color': token('--color-text'), 'line-width': 3 });
      add('ideal-best', ['best'], { 'line-color': token('--color-accent'), 'line-width': 4, 'line-dasharray': [2.5, 1.2] });
    } catch {
      // The style is being replaced: « style.load » follows
      return;
    }
    this.render();
  }

  private data(): GeoJSON.FeatureCollection {
    const line = (role: string, points: LatLon[]): GeoJSON.Feature[] => (points.length > 1 ? [{ type: 'Feature', properties: { role }, geometry: { type: 'LineString', coordinates: points.map((p) => [p.lon, p.lat]) } }] : []);
    return { type: 'FeatureCollection', features: [...line('mine', this.drawn.mine), ...line('best', this.drawn.best), ...line('lost', this.lost)] };
  }

  private render(): void {
    (this.map?.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(this.data());
  }
}
