/**
 * User preferences that belong to the device, not to a shared view: units, theme, motion.
 * Stored in localStorage; changes notify subscribers.
 */
import { DEFAULT_UNITS, type UnitPrefs } from '../data/units';
import { DEFAULT_WINDOW_LIMITS, sanitizeLimits, type WindowLimits } from '../panels/window';
import { parseStoredObject, safeStorage } from './storage';

export type ThemePref = 'auto' | 'light' | 'dark';
export type MotionPref = 'auto' | 'reduce' | 'full';

export interface Settings {
  units: UnitPrefs;
  theme: ThemePref;
  motion: MotionPref;
  /** Particle count multiplier, 0.5 to 2. */
  particleDensity: number;
  /** Models selected in the point panel comparison. */
  compareModels: string[];
  /** Ensemble threshold settings for probabilities. */
  windThresholdMs: number;
  rainThresholdMm: number;
  /** Limits of the sailing weather window finder (« Quand sortir ? » tab), in base units. */
  window: WindowLimits;
  /** The sailor chose these limits; until then they are only the default ones, and said to be. */
  windowChosen: boolean;
}

const KEY = 'kornog.settings.v1';

export const DEFAULT_SETTINGS: Settings = {
  units: DEFAULT_UNITS,
  theme: 'auto',
  motion: 'auto',
  particleDensity: 1,
  compareModels: [],
  windThresholdMs: 10.29, // 20 kt
  rainThresholdMm: 1,
  window: DEFAULT_WINDOW_LIMITS,
  windowChosen: false
};

export class SettingsStore {
  private value: Settings;
  private listeners = new Set<(s: Settings) => void>();

  constructor(private storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = safeStorage()) {
    let raw: string | null | undefined;
    try {
      raw = storage?.getItem(KEY);
    } catch {
      raw = undefined;
    }
    const stored = parseStoredObject(raw) as Partial<Settings>;
    this.value = { ...DEFAULT_SETTINGS, ...stored, units: { ...DEFAULT_UNITS, ...(stored.units && typeof stored.units === 'object' ? stored.units : {}) }, window: sanitizeLimits(stored.window) };
    // Limits stored before the flag existed: chosen when they are not the default ones
    if (typeof stored.windowChosen !== 'boolean') this.value.windowChosen = JSON.stringify(this.value.window) !== JSON.stringify(sanitizeLimits(null));
  }

  get(): Readonly<Settings> {
    return this.value;
  }

  update(patch: Partial<Settings>): void {
    this.value = { ...this.value, ...patch, units: { ...this.value.units, ...(patch.units ?? {}) }, window: patch.window ? sanitizeLimits(patch.window) : this.value.window, windowChosen: patch.window ? true : (patch.windowChosen ?? this.value.windowChosen) };
    try {
      this.storage?.setItem(KEY, JSON.stringify(this.value));
    } catch {
      // private mode: keep in memory
    }
    for (const l of this.listeners) l(this.value);
  }

  subscribe(listener: (s: Settings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Effective reduced-motion choice, combining the OS preference with the user's override. */
  reducedMotion(): boolean {
    if (this.value.motion === 'reduce') return true;
    if (this.value.motion === 'full') return false;
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  /** Effective theme. */
  dark(): boolean {
    if (this.value.theme === 'dark') return true;
    if (this.value.theme === 'light') return false;
    return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  }
}
