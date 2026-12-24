/**
 * The route under way, kept on this device: a closed tab, a flat battery or one touch too many must
 * not cost the route at sea. Nothing else than the points, the plan they come from and its hours.
 */
import type { RoutePoint } from '../state/route-link';
import { parseStoredObject, safeStorage } from '../state/storage';
import type { NavPoint } from './nav-math';

const KEY = 'kornog.nav.session.v1';
/** The key of the settings (nav-settings.ts), where the route was written too until December 2026. */
const OLD_KEY = 'kornog.nav.v1';
/** Not sailed for this long: another day. */
export const SESSION_KEPT_MS = 24 * 3_600_000;

/** What the route tool was asked for: enough to open the plan again. */
export interface RouteTrip {
  points: RoutePoint[];
  /** ms, null for « now ». */
  departure: number | null;
  /** Id and speed (km/h) of the way of travelling. */
  mode: string;
  speed: number;
}

export interface NavPlan {
  /** When the plan has the boat at each point, ms. */
  etasMs: number[] | null;
  trip: RouteTrip | null;
}

/** The hours of a plan for the way: all of them, or none when some cannot be given (a foul stream in a pass). */
export const navHours = (etasMs: readonly (number | null)[] | null | undefined): number[] | null =>
  etasMs?.every((t): t is number => t !== null) ? [...etasMs] : null;

export interface NavSession {
  points: NavPoint[];
  plan: NavPlan | null;
  /** The boat has been on this route: leaving it is worth an alarm at once. */
  onRoute?: boolean;
}

const isPlace = (p: unknown): boolean => {
  const { lat, lon } = (p ?? {}) as { lat?: unknown; lon?: unknown };
  return typeof lat === 'number' && typeof lon === 'number' && Math.abs(lat) <= 90 && Number.isFinite(lon);
};
const arePlaces = (v: unknown): boolean => Array.isArray(v) && v.length > 1 && v.every(isPlace);

function readPlan(v: Partial<NavPlan> | null | undefined, count: number): NavPlan | null {
  const etasMs = Array.isArray(v?.etasMs) && v.etasMs.length === count && v.etasMs.every((t) => Number.isFinite(t)) ? v.etasMs : null;
  const t = v?.trip;
  const trip = t && arePlaces(t.points) && typeof t.mode === 'string' && Number.isFinite(t.speed) && (t.departure === null || Number.isFinite(t.departure)) ? t : null;
  return etasMs || trip ? { etasMs, trip } : null;
}

export function saveSession(s: NavSession, now: number): void {
  try {
    safeStorage()?.setItem(KEY, JSON.stringify({ ...s, seenMs: now }));
  } catch {
    // storage full or blocked: the route lasts until the page goes
  }
}

/** A route found under the key of the settings; settings are not one. */
const oldRecord = (): string | null => {
  const raw = safeStorage()?.getItem(OLD_KEY) ?? null;
  return Array.isArray(parseStoredObject(raw).points) ? raw : null;
};

/** The route kept, taken away from the settings first if it is still among them. */
function readRecord(): string | null | undefined {
  const own = safeStorage()?.getItem(KEY);
  if (own) return own;
  const old = oldRecord();
  if (old === null) return own;
  try {
    safeStorage()?.setItem(KEY, old);
    safeStorage()?.setItem(OLD_KEY, '');
  } catch {
    // no room to move it: read where it is
  }
  return old;
}

export function clearSession(): void {
  try {
    if (oldRecord() !== null) safeStorage()?.setItem(OLD_KEY, '');
    safeStorage()?.setItem(KEY, '');
  } catch {
    // nothing was kept either
  }
}

export function loadSession(now: number): NavSession | null {
  let raw: string | null | undefined;
  try {
    raw = readRecord();
  } catch {
    return null;
  }
  const v = parseStoredObject(raw) as Partial<NavSession> & { seenMs?: unknown };
  if (!arePlaces(v.points) || typeof v.seenMs !== 'number' || now - v.seenMs > SESSION_KEPT_MS) return null;
  return { points: v.points!, plan: readPlan(v.plan, v.points!.length), ...(v.onRoute === true ? { onRoute: true } : {}) };
}
