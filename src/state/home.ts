/** The port the sailor leaves from. Kept on this device only; the app opens on it. */
import { parseStoredObject, safeStorage, type KeyValueStorage } from './storage';

export interface HomePlace {
  name: string;
  lat: number;
  lon: number;
  /** Region and country, to tell namesakes apart. */
  region?: string;
}

const KEY = 'kornog.home.v1';
/** Closer than this (degrees, about 10 m) it is the same place, as for the favourites. */
const SAME_PLACE = 1e-4;

function read(raw: string | null | undefined): HomePlace | null {
  const { name, lat, lon, region } = parseStoredObject(raw);
  const within = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max;
  if (typeof name !== 'string' || !name.trim() || !within(lat, 90) || !within(lon, 180)) return null;
  return { name: name.trim().slice(0, 80), lat, lon, ...(typeof region === 'string' && region ? { region } : {}) };
}

export class HomePort {
  private place: HomePlace | null = null;
  private listeners = new Set<(h: HomePlace | null) => void>();

  constructor(private storage: KeyValueStorage | undefined = safeStorage()) {
    try {
      this.place = read(storage?.getItem(KEY));
    } catch {
      this.place = null;
    }
  }

  get(): HomePlace | null {
    return this.place;
  }

  is(lat: number, lon: number): boolean {
    return !!this.place && Math.abs(this.place.lat - lat) < SAME_PLACE && Math.abs(this.place.lon - lon) < SAME_PLACE;
  }

  set(place: HomePlace | null): void {
    this.place = place;
    try {
      this.storage?.setItem(KEY, place ? JSON.stringify(place) : '');
    } catch {
      // private mode or full storage: known for this visit only
    }
    for (const l of this.listeners) l(place);
  }

  subscribe(listener: (h: HomePlace | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
