/**
 * « Vent observé » : the stations on the map, an arrow on the colour of the wind scale with the mean
 * speed. Shown by itself from zoom 8; the choice made in « Couches » wins and is remembered. HTML
 * markers: they survive a change of base map and are buttons for the keyboard and screen readers.
 */
import * as maplibregl from 'maplibre-gl';
import { L } from '../i18n';
import '../styles/observed.css';
import type { AppContext } from '../app';
import { dedupe, describeStation, observations, thin, type ObservationClient, type Station } from '../data/observations';
import { formatNumber, formatValue } from '../data/units';
import { age } from '../panels/observed';
import { cellColours } from '../panels/cell-colour';
import { fromCompass } from '../panels/sailing';
import { safeStorage } from '../state/storage';
import { h, token } from '../ui/dom';
import { isOffline } from '../ui/offline-badge';

const KEY = 'kornog.wind-observed';
export const AUTO_ZOOM = 8;
/** Screen distance between two arrows, pixels. */
const SPACING = 52;
const MOVE_MS = 600;
const SOURCE = 'wind-observed-credit';

let preference: boolean | null = read();
const listeners = new Set<() => void>();

function read(): boolean | null {
  const v = safeStorage()?.getItem(KEY);
  return v === '1' ? true : v === '0' ? false : null;
}

export const windObservedShown = (zoom: number): boolean => preference ?? zoom >= AUTO_ZOOM;

/** null goes back to « by the zoom ». */
export function setWindObserved(on: boolean | null): void {
  preference = on;
  try {
    if (on !== null) safeStorage()?.setItem(KEY, on ? '1' : '0');
  } catch {
    // not remembered
  }
  for (const l of listeners) l();
}

export interface WindObservedDeps {
  client?: Pick<ObservationClient, 'inBox'>;
  clock?: () => number;
  marker?: (element: HTMLElement, at: [number, number]) => { remove: () => void };
}

const SVG = 'http://www.w3.org/2000/svg';

export class WindObserved {
  private markers: { remove: () => void }[] = [];
  private stations: Station[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;
  private client: Pick<ObservationClient, 'inBox'>;
  private clock: () => number;
  private place: (element: HTMLElement, at: [number, number]) => { remove: () => void };

  constructor(
    private ctx: AppContext,
    private map: maplibregl.Map,
    deps: WindObservedDeps = {}
  ) {
    this.client = deps.client ?? observations;
    this.clock = deps.clock ?? Date.now;
    this.place = deps.marker ?? ((element, at) => new maplibregl.Marker({ element }).setLngLat(at).addTo(map));
    map.on('moveend', () => this.later());
    // A new base map (theme, chart view) comes without the credit
    map.on('styledata', () => this.markers.length && this.credit());
    const chosen = () => void this.load(true);
    listeners.clear();
    listeners.add(chosen);
    setInterval(() => void this.load(), 60_000);
    document.addEventListener('visibilitychange', () => void this.load());
    ctx.connectivity?.subscribe(() => void this.load());
    ctx.settings.subscribe(() => this.draw());
    void this.load();
  }

  private later(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.load(), MOVE_MS);
  }

  /** `asked`: the person has just switched it on, so silence would look broken. */
  private async load(asked = false): Promise<void> {
    if (document.hidden) return;
    const mine = ++this.seq;
    const say = (text: string) => asked && this.ctx.notices.show({ id: 'wind-observed', kind: 'info', text });
    const offline = this.ctx.connectivity && isOffline(this.ctx.connectivity);
    if (!windObservedShown(this.map.getZoom()) || offline) {
      this.stations = [];
      this.draw();
      if (offline && preference) say(L('Pas d’observation sans réseau.', 'No observation without a network.'));
      return;
    }
    const b = this.map.getBounds();
    // A map panned around the world reports longitudes past 180 degrees
    const turn = Math.floor((b.getWest() + 180) / 360) * 360;
    try {
      const stations = await this.client.inBox({ west: b.getWest() - turn, south: b.getSouth(), east: b.getEast() - turn, north: b.getNorth() });
      if (mine !== this.seq) return;
      this.stations = stations;
      this.draw();
      if (!stations.length) say(L('Aucune station n’a mesuré le vent dans cette vue depuis 2 h.', 'No station in this view has measured the wind in the last 2 hours.'));
    } catch {
      if (mine !== this.seq) return;
      // What is drawn stays, ageing; only an explicit request is worth a word
      this.draw();
      say(L('Observations indisponibles pour le moment.', 'Observations are unavailable for now.'));
    }
  }

  private draw(): void {
    // The arrows are made anew: the keyboard stays on the station it was on
    const focused = (document.activeElement as HTMLElement | null)?.dataset.station;
    for (const m of this.markers.splice(0)) m.remove();
    if (!windObservedShown(this.map.getZoom())) return;
    const now = Math.floor(this.clock() / 1000);
    const alive = dedupe(this.stations).filter((s) => now - s.time <= 2 * 3600);
    const shown = thin(alive, (s) => this.map.project([s.lon, s.lat]), SPACING);
    if (shown.length) this.credit();
    this.markers = shown.map((s) => {
      const el = this.mark(s, now);
      const marker = this.place(el, [s.lon, s.lat]);
      if (s.id === focused) el.focus({ preventScroll: true });
      return marker;
    });
  }

  private mark(s: Station, now: number): HTMLElement {
    const prefs = this.ctx.settings.get().units;
    const near = describeStation(s, s, now);
    const speed = formatValue(s.speed, 'speed', prefs);
    const gust = s.gust === null ? null : formatValue(s.gust, 'speed', prefs);
    const from = s.direction === null ? null : fromCompass(s.direction);
    const label = [
      L(`${s.name} : vent ${from ? `${from}, ` : ''}${speed}`, `${s.name}: wind ${from ? `${from}, ` : ''}${speed}`),
      gust === null ? null : L(`rafales ${gust}`, `gusts ${gust}`),
      age(near.ageS),
      near.high ? L('station en hauteur', 'station high up') : null
    ]
      .filter(Boolean)
      .join(', ');
    const colours = cellColours('wind', this.ctx.store.get().palette ?? 'default', s.speed, token('--color-surface-solid'));
    const shape = document.createElementNS(SVG, 'svg');
    shape.setAttribute('viewBox', '0 0 44 44');
    shape.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG, 'path');
    // A nose towards where the wind goes; a calm has none
    const calm = s.direction === null || s.speed < 0.5;
    path.setAttribute('d', calm ? 'M22 9a13 13 0 1 1-.1 0Z' : 'M22 -3L31.5 16A11.2 11.2 0 1 1 12.5 16Z');
    if (!calm) path.setAttribute('transform', `rotate(${(s.direction! + 180) % 360} 22 22)`);
    path.setAttribute('fill', colours.background);
    shape.append(path);
    const el = h(
      'button.wind-mark',
      {
        type: 'button',
        dataset: { station: s.id },
        'aria-label': label,
        title: label,
        class: near.stale ? 'is-stale' : undefined,
        onclick: (e: Event) => {
          // The map under the arrow must not open another place
          e.stopPropagation();
          if (this.ctx.activeTool) return;
          this.ctx.store.update({ point: { lat: s.lat, lon: s.lon, tab: 'forecast', name: s.name } });
        }
      },
      shape,
      h('span.wind-mark__value', { 'aria-hidden': 'true', style: `color:${colours.color}` }, formatNumber(s.speed, 'speed', prefs))
    );
    return el;
  }

  /** The networks are credited on the map while their measures are on it. */
  private credit(): void {
    const map = this.map;
    try {
      if (map.getSource(SOURCE)) return;
      map.addSource(SOURCE, {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
      attribution: `${L('Vent observé : ', 'Observed wind: ')}<a href="https://openwindmap.org" target="_blank" rel="noopener">OpenWindMap</a>, FFVL, METAR, <a href="https://winds.mobi" target="_blank" rel="noopener">winds.mobi</a>`
    });
      map.addLayer({ id: SOURCE, type: 'circle', source: SOURCE });
    } catch {
      // No style yet: the next one asks again (see the constructor)
    }
  }
}
