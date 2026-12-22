/**
 * What the race draws on the map: line, course, laylines with their uncertainty, tracks and replay
 * boats. Lines are GeoJSON layers, added again whenever the style is replaced (theme change, lost
 * WebGL context); marks are DOM markers, which outlive the style.
 */
import { L } from '../i18n';
import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, Map as MapLibreMap, MapMouseEvent } from 'maplibre-gl';
import type { LatLon } from '../tools/geo';
import type { TrackPoint } from '../tools/logbook';
import { h, token } from '../ui/dom';
import { TRACK_GAP_MS } from './analysis';
import { courseLegs, hasTwoEnds, MARK_KINDS } from './course';
import { laylineBearings } from './laylines';
import { distanceM, nearLon, norm360, offset } from './plane';
import type { RaceSession } from './session';
import { svg } from './ui-parts';

export type BoatAt = LatLon & { cog: number | null };

type Pos = [number, number];
const pos = (p: LatLon): Pos => [p.lon, p.lat];
const posNear = (points: LatLon[]): Pos[] => {
  let lon = points[0]?.lon ?? 0;
  return points.map((p) => [(lon = nearLon(p.lon, lon)), p.lat]);
};
const lineString = (points: LatLon[], properties: Record<string, string> = {}): GeoJSON.Feature => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: posNear(points) } });
const collection = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });

const SOURCES = ['race-fan', 'race-lay', 'race-course', 'race-line', 'race-track'] as const;
type SourceId = (typeof SOURCES)[number];

const LAYERS = ['race-fan-fill', 'race-track-halo', 'race-track-own', 'race-track-other', 'race-lay-starboard', 'race-lay-port', 'race-course-halo', 'race-course-dash', 'race-line-halo', 'race-line-solid'] as const;

export class RaceMap {
  private data: Record<SourceId, GeoJSON.FeatureCollection> = { 'race-fan': collection([]), 'race-lay': collection([]), 'race-course': collection([]), 'race-line': collection([]), 'race-track': collection([]) };
  private markers = new Map<string, maplibregl.Marker>();
  private attached = false;
  private onTap: ((p: LatLon) => void) | null = null;
  private onStyle = () => this.addLayers();
  private onClick = (e: MapMouseEvent) => {
    const { lng, lat } = e.lngLat.wrap();
    this.onTap?.({ lat, lon: lng });
  };

  constructor(private map: MapLibreMap | null, private session: RaceSession) {}

  attach(): void {
    if (!this.map || this.attached) return;
    this.attached = true;
    this.map.on('style.load', this.onStyle);
    this.map.on('click', this.onClick);
    this.addLayers();
  }

  detach(): void {
    const map = this.map;
    if (!map || !this.attached) return;
    this.attached = false;
    this.onTap = null;
    map.off('style.load', this.onStyle);
    map.off('click', this.onClick);
    for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of SOURCES) if (map.getSource(id)) map.removeSource(id);
    for (const m of this.markers.values()) m.remove();
    this.markers.clear();
  }

  /** The next touches on the map place something, until called with null. */
  pick(run: ((p: LatLon) => void) | null): void {
    this.onTap = run;
    if (this.map) this.map.getCanvas().style.cursor = run ? 'crosshair' : '';
  }

  private addLayers(): void {
    const map = this.map;
    if (!map || !this.attached) return;
    for (const id of SOURCES) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: this.data[id] });
    const ink = token('--color-text');
    const paper = token('--color-surface-solid');
    const accent = this.session.data.settings.night ? ink : token('--color-accent-fill');
    // By night the map is turned to reds (race.css): only light and dark tell lines apart
    const night = this.session.data.settings.night;
    const starboard = night ? ink : token('--series-3');
    const port = night ? ink : token('--color-danger');
    const add = (id: (typeof LAYERS)[number], source: SourceId, paint: Record<string, unknown>, role?: string, fill = false) => {
      if (map.getLayer(id)) return;
      map.addLayer({
        id,
        source,
        type: fill ? 'fill' : 'line',
        ...(fill ? {} : { layout: { 'line-cap': 'round', 'line-join': 'round' } }),
        ...(role ? { filter: ['==', ['get', 'role'], role] } : {}),
        paint
      } as Parameters<MapLibreMap['addLayer']>[0]);
    };
    add('race-fan-fill', 'race-fan', { 'fill-color': ['match', ['get', 'role'], 'starboard', starboard, port], 'fill-opacity': 0.22 }, undefined, true);
    add('race-track-halo', 'race-track', { 'line-color': paper, 'line-width': 5, 'line-opacity': 0.7 });
    add('race-track-own', 'race-track', { 'line-color': accent, 'line-width': 3 }, 'own');
    add('race-track-other', 'race-track', { 'line-color': token('--series-1'), 'line-width': 3 }, 'other');
    add('race-lay-starboard', 'race-lay', { 'line-color': starboard, 'line-width': 3 }, 'starboard');
    add('race-lay-port', 'race-lay', { 'line-color': port, 'line-width': 3 }, 'port');
    add('race-course-halo', 'race-course', { 'line-color': paper, 'line-width': 6, 'line-opacity': 0.7 });
    add('race-course-dash', 'race-course', { 'line-color': ink, 'line-width': 2, 'line-dasharray': [2, 2] });
    add('race-line-halo', 'race-line', { 'line-color': paper, 'line-width': 9 });
    add('race-line-solid', 'race-line', { 'line-color': accent, 'line-width': 5 });
  }

  /** Same drawings in the colours of the moment (night mode switched). */
  repaint(): void {
    const map = this.map;
    if (!map || !this.attached) return;
    for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
    this.addLayers();
  }

  private put(id: SourceId, features: GeoJSON.Feature[]): void {
    this.data[id] = collection(features);
    (this.map?.getSource(id) as GeoJSONSource | undefined)?.setData(this.data[id]);
  }

  private mark(id: string, at: LatLon | null, text: string, cls: string, label: string): void {
    let m = this.markers.get(id);
    if (!at || !this.map) {
      m?.remove();
      this.markers.delete(id);
      return;
    }
    if (!m) {
      m = new maplibregl.Marker({ element: h('div.race-mark', { role: 'img' }), anchor: 'center' }).setLngLat(pos(at)).addTo(this.map);
      this.markers.set(id, m);
    }
    const el = m.getElement();
    m.setLngLat(pos(at));
    el.textContent = text;
    el.setAttribute('aria-label', label);
    for (const c of ['race-mark--end', 'race-mark--active']) el.classList.toggle(c, cls.includes(c));
  }

  /** Line, marks and legs. */
  drawCourse(): void {
    if (!this.attached) return;
    const { course, leg } = this.session.data;
    const { pin, committee } = this.session.data.line;
    this.put('race-line', pin && committee ? [lineString([pin, committee])] : []);
    this.mark('pin', pin, L('B', 'P'), 'race-mark--end', L('Bouée de départ', 'Pin end of the start line'));
    this.mark('committee', committee, L('C', 'C'), 'race-mark--end', L('Bateau comité', 'Committee boat'));
    const line = this.session.line;
    this.put('race-course', courseLegs(course, line, null).flatMap((l) => (l.from && l.to ? [lineString([l.from, l.to])] : [])));
    const seen = new Set(['pin', 'committee', 'own', 'other']);
    // A mark rounded twice is one buoy with two numbers
    const buoys: { id: string; at: LatLon; numbers: number[]; label: string }[] = [];
    course.marks.forEach((m, i) => {
      // A finish on the start line keeps the line's own letters
      if (m.kind === 'finish' && pin && m.at && distanceM(pin, m.at) < 1) return;
      for (const [key, at] of [['a', m.at], ['b', hasTwoEnds(m.kind) ? (m.at2 ?? null) : null]] as const) {
        if (!at) continue;
        const same = buoys.find((b) => distanceM(b.at, at) < 1);
        if (same) same.numbers.push(i + 1);
        else buoys.push({ id: `${m.id}${key}`, at, numbers: [i + 1], label: MARK_KINDS[m.kind] });
      }
    });
    for (const b of buoys) {
      seen.add(b.id);
      this.mark(b.id, b.at, b.numbers.join(', '), b.numbers.includes(leg + 1) ? 'race-mark--active' : '', L(`${b.label}, marque ${b.numbers.join(' et ')}`, `${b.label}, mark${b.numbers.length > 1 ? 's' : ''} ${b.numbers.join(' and ')}`));
    }
    for (const id of [...this.markers.keys()]) if (!seen.has(id)) this.mark(id, null, '', '', '');
  }

  /** Laylines of the active mark: one line per tack, inside the fan the wind uncertainty opens. */
  drawLaylines(boat: LatLon | null): void {
    if (!this.attached) return;
    const input = boat ? this.session.laylineInput(boat) : null;
    const wind = this.session.data.wind;
    if (!input || !wind) {
      this.put('race-lay', []);
      this.put('race-fan', []);
      return;
    }
    const length = Math.max(distanceM(input.boat, input.mark) * 1.2, 300);
    const to = (d: number) => laylineBearings({ ...input, twd: norm360(input.twd + d) });
    const [mid, left, right] = [to(0), to(-wind.sigma), to(wind.sigma)];
    const tacks = ['starboard', 'port'] as const;
    this.put('race-lay', tacks.map((t) => lineString([input.mark, offset(input.mark, mid[t], length)], { role: t })));
    this.put(
      'race-fan',
      tacks.map((t) => ({ type: 'Feature', properties: { role: t }, geometry: { type: 'Polygon', coordinates: [posNear([input.mark, offset(input.mark, left[t], length), offset(input.mark, mid[t], length), offset(input.mark, right[t], length), input.mark])] } }))
    );
  }

  drawTracks(own: TrackPoint[], other: TrackPoint[]): void {
    if (!this.attached) return;
    const pieces = (points: TrackPoint[], role: string): GeoJSON.Feature[] => {
      const out: TrackPoint[][] = [];
      for (const p of points) {
        const last = out[out.length - 1];
        if (last && p.t - last[last.length - 1].t <= TRACK_GAP_MS) last.push(p);
        else out.push([p]);
      }
      return out.filter((s) => s.length > 1).map((s) => lineString(s, { role }));
    };
    this.put('race-track', [...pieces(own, 'own'), ...pieces(other, 'other')]);
  }

  /** The two boats of the replay, bow where they go. */
  drawBoats(own: BoatAt | null, other: BoatAt | null): void {
    if (!this.attached) return;
    this.boat('own', own, L('Mon bateau', 'My boat'));
    this.boat('other', other, L('Autre bateau', 'Other boat'));
  }

  private boat(id: 'own' | 'other', b: BoatAt | null, label: string): void {
    let m = this.markers.get(id);
    if (!b || !this.map) {
      m?.remove();
      this.markers.delete(id);
      return;
    }
    if (!m) {
      const hull = svg('svg', { viewBox: '-9 -15 18 28', 'aria-hidden': 'true' }, svg('path', { d: 'M0 -13 C6 -4 6 5 4 11 H-4 C-6 5 -6 -4 0 -13Z' }));
      const element = h('div.race-boat', { class: `race-boat--${id}`, role: 'img', 'aria-label': label }, hull);
      m = new maplibregl.Marker({ element, anchor: 'center', rotationAlignment: 'map' }).setLngLat(pos(b)).addTo(this.map);
      this.markers.set(id, m);
    }
    m.setLngLat(pos(b));
    // Hardly moving, she still points where she did
    if (b.cog !== null) m.setRotation(b.cog);
  }

  /** Shows all these places in the part of the map the panel leaves free. */
  fit(points: LatLon[], padding: maplibregl.PaddingOptions, animate: boolean): void {
    if (!this.map || !points.length) return;
    const b = new maplibregl.LngLatBounds();
    for (const p of posNear(points)) b.extend(p);
    // A boat alone on open water: stay wide enough to see the coast, the marks at sea and the depths
    this.map.fitBounds(b, { padding, maxZoom: points.length > 1 ? 16 : 13, duration: animate ? 500 : 0 });
  }
}
