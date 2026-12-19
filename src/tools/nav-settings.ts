/** Navigation settings (kept on the device in localStorage) and the alert conditions they define. */
import { windAlerts } from './nav-math';

export const NAV_STORAGE_KEY = 'kornog.nav.v1';
/** A GPS fix older than this is "lost". */
export const GPS_STALE_MS = 30_000;

export interface NavSettings {
  /** Cross-track alert threshold, NM. */
  xteNm: number;
  /** Forecast wind alert threshold, knots (22 kn is force 6). */
  windKn: number;
  /** Arrival circle radius, NM. */
  arrivalNm: number;
  vibrate: boolean;
  sound: boolean;
  /** Keep the screen awake during navigation. */
  wakeLock: boolean;
  /** Map bearing follows the course over ground. */
  headingUp: boolean;
  night: boolean;
}

export const DEFAULT_NAV: NavSettings = { xteNm: 0.2, windKn: 22, arrivalNm: 0.05, vibrate: true, sound: true, wakeLock: true, headingUp: false, night: false };

interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

const store = (): KV | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

const num = (v: unknown, min: number, max: number, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

export function loadNavSettings(storage: KV | undefined = store()): NavSettings {
  try {
    const raw = storage?.getItem(NAV_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_NAV };
    const p = JSON.parse(raw) as Record<string, unknown>;
    const d = DEFAULT_NAV;
    return {
      xteNm: num(p.xteNm, 0.01, 10, d.xteNm),
      windKn: num(p.windKn, 1, 100, d.windKn),
      arrivalNm: num(p.arrivalNm, 0.01, 1, d.arrivalNm),
      vibrate: bool(p.vibrate, d.vibrate),
      sound: bool(p.sound, d.sound),
      wakeLock: bool(p.wakeLock, d.wakeLock),
      headingUp: bool(p.headingUp, d.headingUp),
      night: bool(p.night, d.night)
    };
  } catch {
    return { ...DEFAULT_NAV };
  }
}

export function saveNavSettings(s: NavSettings, storage: KV | undefined = store()): void {
  try {
    storage?.setItem(NAV_STORAGE_KEY, JSON.stringify(s));
  } catch {
    // private mode: the settings last until the page closes
  }
}

export type AlertKind = 'xte' | 'gps' | 'wind';

export interface AlertInput {
  xteNm: number;
  fixAgeMs: number;
  wind: { twsKn: number; gustKn: number | null } | null;
}

/** The standing alert conditions (arrival is an event, not a condition). */
export function activeAlerts(i: AlertInput, s: NavSettings): AlertKind[] {
  const out: AlertKind[] = [];
  if (Math.abs(i.xteNm) > s.xteNm) out.push('xte');
  if (i.fixAgeMs > GPS_STALE_MS) out.push('gps');
  if (windAlerts(i.wind, { windKn: s.windKn })) out.push('wind');
  return out;
}
