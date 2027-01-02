/**
 * URL codec: the whole map state in the query string, so any view can be shared or bookmarked.
 * Each field is parsed on its own; an invalid field falls back to its default and is reported.
 */
import { getModel, servingModel, type ModelKind } from '../data/catalogue';
import { getLayer, isChart, LEVELS } from '../layers/registry';
import { decodeRoute, encodeRoute } from './route-link';
import { DEFAULT_STATE, type AppState, type Isolines, type Observation, type PanelTab, type PaletteMode } from './store';

export interface Decoded {
  state: AppState;
  /** Names of parameters that were present but invalid and fell back to defaults. */
  invalid: string[];
}

const TABS: PanelTab[] = ['forecast', 'models', 'ensembles', 'sounding', 'sea', 'window', 'air'];
const ISOLINES: Isolines[] = ['none', 'pressure', 'temperature', 'geopotential'];
const OBS: Observation[] = ['none', 'radar', 'satellite'];
const PALETTES: PaletteMode[] = ['default', 'cvd'];

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

/** Compact ISO time "2026-12-19T09:00Z". */
export function compactTime(iso: string): string {
  return new Date(iso).toISOString().slice(0, 16) + 'Z';
}

function parseTime(s: string): string | null {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function parseNumbers(s: string | null, n: number): number[] | null {
  if (!s) return null;
  const parts = s.split(',').map(Number);
  if (parts.length < n || parts.some((x) => !Number.isFinite(x))) return null;
  return parts;
}

export function encodeState(s: AppState): string {
  const p = new URLSearchParams();
  const layer = getLayer(s.layer);
  p.set('couche', s.layer);
  if (layer?.levels && s.level !== 'surface') p.set('niveau', s.level);
  if (layer) p.set('modele', s.models[layer.kind]);
  if (s.time) p.set('t', compactTime(s.time));
  const cam = [round(s.lat, 4), round(s.lon, 4), round(s.zoom, 2)];
  if (s.bearing || s.pitch) cam.push(round(s.bearing, 1), round(s.pitch, 1));
  p.set('c', cam.join(','));
  if (s.projection === 'globe') p.set('globe', '1');
  if (s.point) p.set('pt', `${round(s.point.lat, 4)},${round(s.point.lon, 4)},${s.point.tab}`);
  if (s.point?.name) p.set('lieu', s.point.name);
  if (!s.particles) p.set('particules', '0');
  if (s.arrows) p.set('fleches', '1');
  if (s.isolines !== 'none') p.set('iso', s.isolines);
  if (s.palette !== 'default') p.set('palette', s.palette);
  if (s.obs !== 'none') p.set('obs', s.obs);
  if (isChart(s.layer)) {
    // On by default there: the link says when they are off
    if (!s.chartSeamarks) p.set('balises', '0');
    if (!s.depths) p.set('fonds', '0');
  } else if (!s.seamarks) p.set('balises', '0');
  if (s.seamarksDetail) p.set('detail', '1');
  if (s.split) p.set('cmp', s.split.time ? `${s.split.model}@${compactTime(s.split.time)}` : s.split.model);
  if (s.route) p.set('trajet', encodeRoute(s.route));
  // Keep commas, semicolons and @ readable
  return p.toString().replace(/%2C/g, ',').replace(/%40/g, '@').replace(/%3A/g, ':').replace(/%3B/g, ';').replace(/%21/g, '!');
}

export function decodeState(search: string, base: AppState = DEFAULT_STATE): Decoded {
  const p = new URLSearchParams(search);
  const s: AppState = structuredClone(base);
  const invalid: string[] = [];

  const layerId = p.get('couche');
  if (layerId !== null) {
    if (getLayer(layerId)) s.layer = layerId;
    else invalid.push('couche');
  }
  const layer = getLayer(s.layer)!;

  const level = p.get('niveau');
  if (level !== null) {
    if (LEVELS.some((l) => l.id === level) && (layer.levels ?? ['surface']).includes(level)) s.level = level;
    else invalid.push('niveau');
  }

  const model = p.get('modele');
  if (model !== null) {
    const info = getModel(model);
    if (info && info.kind === layer.kind) s.models = { ...s.models, [layer.kind as ModelKind]: model };
    else invalid.push('modele');
  }
  s.models[layer.kind] = servingModel(layer.id, s.models[layer.kind]);

  const t = p.get('t');
  if (t !== null) {
    const parsed = parseTime(t);
    if (parsed) s.time = parsed;
    else invalid.push('t');
  }

  const cam = p.get('c');
  if (cam !== null) {
    const n = parseNumbers(cam, 3);
    if (!n) invalid.push('c');
    else {
      const [lat, lon, zoom, bearing = 0, pitch = 0] = n;
      if (lat >= -85 && lat <= 85 && lon >= -180 && lon <= 180) {
        s.lat = lat;
        s.lon = lon;
      } else invalid.push('c');
      if (zoom >= 0 && zoom <= 18) s.zoom = zoom;
      else {
        s.zoom = Math.min(18, Math.max(0, zoom));
        if (!invalid.includes('c')) invalid.push('c');
      }
      s.bearing = ((bearing % 360) + 360) % 360;
      s.pitch = Math.min(85, Math.max(0, pitch));
    }
  }

  if (p.get('globe') === '1') s.projection = 'globe';

  const pt = p.get('pt');
  if (pt !== null) {
    const parts = pt.split(',');
    const lat = Number(parts[0]);
    const lon = Number(parts[1]);
    const tab = (parts[2] ?? 'forecast') as PanelTab;
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && TABS.includes(tab)) {
      const name = p.get('lieu')?.trim().slice(0, 80);
      s.point = name ? { lat, lon, tab, name } : { lat, lon, tab };
    }
    else invalid.push('pt');
  }

  if (p.get('particules') === '0') s.particles = false;
  if (p.get('fleches') === '1') s.arrows = true;

  const iso = p.get('iso');
  if (iso !== null) {
    if ((ISOLINES as string[]).includes(iso)) s.isolines = iso as Isolines;
    else invalid.push('iso');
  }

  const pal = p.get('palette');
  if (pal !== null) {
    if ((PALETTES as string[]).includes(pal)) s.palette = pal as PaletteMode;
    else invalid.push('palette');
  }

  const obs = p.get('obs');
  if (obs !== null) {
    if ((OBS as string[]).includes(obs)) s.obs = obs as Observation;
    else invalid.push('obs');
  }

  if (isChart(s.layer)) {
    if (p.get('balises') === '0') s.chartSeamarks = false;
    if (p.get('fonds') === '0') s.depths = false;
  } else if (p.has('balises')) s.seamarks = p.get('balises') !== '0';

  if (p.get('detail') === '1') s.seamarksDetail = true;

  const cmp = p.get('cmp');
  if (cmp !== null) {
    const [m, time] = cmp.split('@');
    const info = getModel(m);
    const parsedTime = time ? parseTime(time) : null;
    if (info && info.kind === layer.kind && (!time || parsedTime)) s.split = { model: m, time: parsedTime };
    else invalid.push('cmp');
  }

  const route = p.get('trajet');
  if (route !== null) {
    const parsed = decodeRoute(route);
    if (parsed) s.route = parsed;
    else invalid.push('trajet');
  }

  return { state: s, invalid };
}

/** Mirror state to the URL with replaceState, debounced so camera moves don't flood history. */
export function bindUrl(get: () => AppState, delay = 300): (now?: boolean) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    const q = encodeState(get());
    const url = `${location.pathname}?${q}`;
    if (url !== `${location.pathname}${location.search}`) history.replaceState(history.state, '', url);
  };
  return (now = false) => {
    clearTimeout(timer);
    if (now) write();
    else timer = setTimeout(write, delay);
  };
}
