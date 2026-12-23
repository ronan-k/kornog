/** Routes kept on this device: the draft, the saved ones with their names, and the places used lately. */
import { L } from '../i18n';
import type { RoutePoint } from '../state/route-link';
import { onOtherTab, parseStoredObject, safeStorage, type KeyValueStorage } from '../state/storage';
import { formatLatLon, haversine } from './geo';

export interface SavedRoute {
  id: string;
  name: string;
  points: RoutePoint[];
}

const ROUTES_KEY = 'kornog.routes.v1';
const DRAFT_KEY = 'kornog.route.draft.v1';
const RECENT_KEY = 'kornog.route.places.v1';
const MAX_ROUTES = 100;
const MAX_RECENT = 6;
const NAME_MAX = 80;
/** Two places closer than this are the same, km. */
const SAME_KM = 0.02;

const samePlace = (a: RoutePoint, b: RoutePoint) => haversine(a, b) < SAME_KM;
const sameRoute = (a: readonly RoutePoint[], b: readonly RoutePoint[]) => a.length === b.length && a.every((p, i) => samePlace(p, b[i]));

export const pointLabel = (p: RoutePoint): string => p.name ?? formatLatLon(p.lat, p.lon);

/** « La Trinité → Le Palais, 1 étape ». */
export function routeTitle(points: readonly RoutePoint[]): string {
  if (points.length < 2) return points.length ? pointLabel(points[0]) : '';
  const steps = points.length - 2;
  return `${pointLabel(points[0])} → ${pointLabel(points[points.length - 1])}${steps ? L(`, ${steps} étape${steps > 1 ? 's' : ''}`, `, ${steps} stop${steps > 1 ? 's' : ''}`) : ''}`;
}

function readPoints(raw: unknown): RoutePoint[] | null {
  if (!Array.isArray(raw)) return null;
  const out: RoutePoint[] = [];
  for (const p of raw as Partial<RoutePoint>[]) {
    if (!p || typeof p.lat !== 'number' || typeof p.lon !== 'number' || !(Math.abs(p.lat) <= 90) || !(Math.abs(p.lon) <= 180)) return null;
    out.push({ lat: p.lat, lon: p.lon, ...(typeof p.name === 'string' && p.name.trim() ? { name: p.name.trim().slice(0, NAME_MAX) } : {}), ...(p.here ? { here: true as const } : {}) });
  }
  return out;
}

function read(storage: KeyValueStorage | undefined, key: string): unknown {
  try {
    return JSON.parse(storage?.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
/** False when it could not be written (private mode, full storage): it lasts until the page goes. */
function write(storage: KeyValueStorage | undefined, key: string, value: unknown): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, value === null ? '' : JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export class SavedRoutes {
  private items: SavedRoute[] = [];
  private listeners = new Set<() => void>();
  /** The last write was refused: the list on screen is ahead of the device. */
  private unsaved = false;

  private stopHearing = () => {};

  constructor(private storage: KeyValueStorage | undefined = safeStorage()) {
    this.refresh();
  }

  /** Another tab may have written: every change starts from what is stored now, as each write replaces the whole list. */
  private refresh(): void {
    if (this.unsaved) return;
    const raw = read(this.storage, ROUTES_KEY);
    this.items = (Array.isArray(raw) ? raw : []).flatMap((r: Partial<SavedRoute> | null) => {
      const points = readPoints(r?.points);
      return r && typeof r.id === 'string' && typeof r.name === 'string' && points && points.length > 1 ? [{ id: r.id, name: r.name, points }] : [];
    });
  }

  /** Latest first. */
  list(): readonly SavedRoute[] {
    return this.items;
  }

  find(points: readonly RoutePoint[]): SavedRoute | undefined {
    return this.items.find((r) => sameRoute(r.points, points));
  }

  /** Whether this route will still be there after the page is closed. */
  isKept(points: readonly RoutePoint[]): boolean {
    return !this.unsaved && this.find(points) !== undefined;
  }

  /**
   * `kept` is false when the device refused: the route is in the list for this visit only. `dropped`
   * names the oldest route when this one took its place.
   */
  add(points: readonly RoutePoint[], name = routeTitle(points)): { route: SavedRoute; kept: boolean; dropped: string | null } {
    this.refresh();
    const known = this.find(points);
    if (known) {
      if (this.unsaved) this.commit(this.items);
      return { route: known, kept: !this.unsaved, dropped: null };
    }
    const route: SavedRoute = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, name: name.slice(0, NAME_MAX), points: points.map((p) => ({ ...p })) };
    const dropped = this.items[MAX_ROUTES - 1]?.name ?? null;
    this.commit([route, ...this.items].slice(0, MAX_ROUTES));
    return { route, kept: !this.unsaved, dropped };
  }

  rename(id: string, name: string): void {
    const text = name.trim().slice(0, NAME_MAX);
    this.refresh();
    if (text) this.commit(this.items.map((r) => (r.id === id ? { ...r, name: text } : r)));
  }

  /** Returns what brings it back, at its place in the list. */
  remove(id: string): () => void {
    this.refresh();
    const at = this.items.findIndex((r) => r.id === id);
    if (at < 0) return () => undefined;
    const gone = this.items[at];
    this.commit(this.items.filter((r) => r.id !== id));
    return () => {
      this.refresh();
      if (!this.items.some((r) => r.id === id)) this.commit([...this.items.slice(0, at), gone, ...this.items.slice(at)]);
    };
  }

  subscribe(listener: () => void): () => void {
    if (!this.listeners.size) {
      this.stopHearing = onOtherTab(ROUTES_KEY, () => {
        this.refresh();
        this.notify();
      });
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) this.stopHearing();
    };
  }

  private notify() {
    for (const l of this.listeners) l();
  }

  private commit(items: SavedRoute[]) {
    this.items = items;
    this.unsaved = !write(this.storage, ROUTES_KEY, items);
    this.notify();
  }
}

export interface RouteDraft {
  points: RoutePoint[];
  /** ms, null for « now ». */
  departure: number | null;
}

export function loadDraft(storage: KeyValueStorage | undefined = safeStorage()): RouteDraft | null {
  let raw: string | null | undefined;
  try {
    raw = storage?.getItem(DRAFT_KEY);
  } catch {
    return null;
  }
  const v = parseStoredObject(raw);
  const points = readPoints(v.points);
  return points && points.length > 1 ? { points, departure: typeof v.departure === 'number' ? v.departure : null } : null;
}

export function saveDraft(draft: RouteDraft, storage: KeyValueStorage | undefined = safeStorage()): void {
  write(storage, DRAFT_KEY, draft.points.length > 1 ? draft : null);
}

export function recentPlaces(storage: KeyValueStorage | undefined = safeStorage()): RoutePoint[] {
  return (readPoints(read(storage, RECENT_KEY)) ?? []).filter((p) => p.name);
}

export function rememberPlace(p: RoutePoint, storage: KeyValueStorage | undefined = safeStorage()): void {
  if (!p.name || p.here) return;
  write(storage, RECENT_KEY, [{ lat: p.lat, lon: p.lon, name: p.name }, ...recentPlaces(storage).filter((x) => !samePlace(x, p) && x.name !== p.name)].slice(0, MAX_RECENT));
}
