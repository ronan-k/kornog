/**
 * The app state: one typed object, changed through `update`, with subscribers notified once per
 * batch of changes (microtask). Anything that must survive a share lives here and in the URL.
 */
import { DEFAULT_MODEL_BY_KIND, servingModel, type ModelKind } from '../data/catalogue';
import type { RouteLink } from './route-link';

export type Projection = 'mercator' | 'globe';
export type PanelTab = 'forecast' | 'models' | 'ensembles' | 'sounding' | 'sea' | 'window' | 'air';
export type Isolines = 'none' | 'pressure' | 'temperature' | 'geopotential';
export type Observation = 'none' | 'radar' | 'satellite';
export type PaletteMode = 'default' | 'cvd';

export interface PointState {
  lat: number;
  lon: number;
  tab: PanelTab;
  name?: string;
  /** Region and country of a searched place (not kept in the URL). */
  region?: string;
}

export interface SplitState {
  model: string;
  /** ISO valid time for side B, or null to follow side A. */
  time: string | null;
}

export interface AppState {
  layer: string;
  level: string;
  /** Selected model for each kind of layer. */
  models: Record<ModelKind, string>;
  /** Selected valid time (ISO, UTC) or null for "now". */
  time: string | null;
  lat: number;
  lon: number;
  zoom: number;
  bearing: number;
  pitch: number;
  projection: Projection;
  point: PointState | null;
  particles: boolean;
  /** Wind arrows over the field (direction and strength), for sailors. */
  arrows: boolean;
  isolines: Isolines;
  palette: PaletteMode;
  obs: Observation;
  /** OpenSeaMap seamarks over the weather layers, drawn once the map is close enough. */
  seamarks: boolean;
  /** Same, in the chart view, where they are on unless switched off. */
  chartSeamarks: boolean;
  /** Wherever marks show, the detailed ones of Open Waters instead: on trial, off unless asked for. */
  seamarksDetail: boolean;
  /** Depths in the chart view. */
  depths: boolean;
  split: SplitState | null;
  /** The route laid in the route tool, so that a reload or a link brings it back. */
  route?: RouteLink | null;
}

export const DEFAULT_STATE: AppState = {
  layer: 'wind',
  level: 'surface',
  models: { ...DEFAULT_MODEL_BY_KIND },
  time: null,
  lat: 46.5,
  lon: 2.5,
  zoom: 4.6,
  bearing: 0,
  pitch: 0,
  projection: 'mercator',
  point: null,
  particles: true,
  arrows: false,
  isolines: 'none',
  palette: 'default',
  obs: 'none',
  seamarks: true,
  chartSeamarks: true,
  seamarksDetail: false,
  depths: true,
  split: null
};

export type Listener = (state: AppState, changed: Set<keyof AppState>) => void;

export class Store {
  private state: AppState;
  private listeners = new Set<Listener>();
  private changed = new Set<keyof AppState>();
  private scheduled = false;

  constructor(initial: AppState = DEFAULT_STATE) {
    this.state = structuredClone(initial);
  }

  get(): Readonly<AppState> {
    return this.state;
  }

  update(patch: Partial<AppState>): void {
    if (patch.layer !== undefined && patch.layer !== this.state.layer) {
      // Not every sea model publishes every sea layer: never open one that can only be empty
      const models = { ...(patch.models ?? this.state.models) };
      for (const kind of Object.keys(models) as ModelKind[]) models[kind] = servingModel(patch.layer, models[kind]);
      patch = { ...patch, models };
    }
    let any = false;
    for (const key of Object.keys(patch) as (keyof AppState)[]) {
      const next = patch[key];
      const prev = this.state[key];
      if (next === prev || (typeof next === 'object' && next !== null && JSON.stringify(next) === JSON.stringify(prev))) continue;
      (this.state as unknown as Record<string, unknown>)[key] = next;
      this.changed.add(key);
      any = true;
    }
    if (any && !this.scheduled) {
      this.scheduled = true;
      queueMicrotask(() => this.flush());
    }
  }

  private flush() {
    this.scheduled = false;
    const changed = this.changed;
    this.changed = new Set();
    for (const l of this.listeners) l(this.state, changed);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Subscribe to changes of specific keys only. */
  on(keys: (keyof AppState)[], listener: Listener): () => void {
    return this.subscribe((s, changed) => {
      if (keys.some((k) => changed.has(k))) listener(s, changed);
    });
  }
}
