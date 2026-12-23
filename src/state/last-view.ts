/**
 * What the app opens on: the address when it says something, else the last view of this device,
 * centred on the home port when there is one. An old hour, a place left open and a comparison are
 * never restored: they were questions of that day.
 */
import { getModel, type ModelKind } from '../data/catalogue';
import type { HomePlace } from './home';
import { parseStoredObject, safeStorage, type KeyValueStorage } from './storage';
import { DEFAULT_STATE, type AppState } from './store';
import { decodeState, encodeState } from './url';

const KEY = 'kornog.view.v1';
/** Close enough to see the port and its approaches, as when a favourite is opened. */
export const HOME_ZOOM = 9;

/** Parameters that describe a view; any other (campaign, cache key) says nothing about it. */
const VIEW_PARAMS = ['couche', 'niveau', 'modele', 't', 'c', 'globe', 'pt', 'particules', 'fleches', 'iso', 'palette', 'obs', 'balises', 'fonds', 'cmp'];

const lasting = (s: Readonly<AppState>): AppState => ({ ...s, time: null, point: null, split: null });

export function saveView(s: Readonly<AppState>, storage: KeyValueStorage | undefined = safeStorage()): void {
  try {
    storage?.setItem(KEY, JSON.stringify({ q: encodeState(lasting(s)), models: s.models }));
  } catch {
    // not remembered
  }
}

function readView(storage: KeyValueStorage | undefined): { q: string; state: AppState } | null {
  let raw: string | null | undefined;
  try {
    raw = storage?.getItem(KEY);
  } catch {
    return null;
  }
  const stored = parseStoredObject(raw);
  if (typeof stored.q !== 'string') return null;
  const models = { ...DEFAULT_STATE.models };
  const kept = (stored.models && typeof stored.models === 'object' ? stored.models : {}) as Record<string, unknown>;
  for (const kind of Object.keys(models) as ModelKind[]) {
    const id = kept[kind];
    if (typeof id === 'string' && getModel(id)?.kind === kind) models[kind] = id;
  }
  const { state, invalid } = decodeState(stored.q, { ...DEFAULT_STATE, models });
  // Written by another version: start as new rather than from half a view
  return invalid.length ? null : { q: stored.q, state };
}

export interface Opening {
  state: AppState;
  invalid: string[];
  /** Answer for the home port at once. */
  home: boolean;
  /** The camera was put on the home port. */
  centred: boolean;
}

export function openingView(search: string, storage: KeyValueStorage | undefined, home: HomePlace | null): Opening {
  const params = new URLSearchParams(search);
  const last = readView(storage);
  if (VIEW_PARAMS.some((p) => params.has(p))) {
    const { state, invalid } = decodeState(search);
    // The address this device wrote itself: a tab the phone closed and opens again, not a shared link
    const own = !state.point && !state.split && !!last && encodeState(lasting(state)) === last.q;
    return { state, invalid, home: !!home && own, centred: false };
  }
  const state = last?.state ?? structuredClone(DEFAULT_STATE);
  if (home) Object.assign(state, { lat: home.lat, lon: home.lon, zoom: HOME_ZOOM, bearing: 0, pitch: 0 });
  return { state, invalid: [], home: !!home, centred: !!home };
}
