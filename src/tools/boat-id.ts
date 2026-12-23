/** The name of the boat, as told to who waits ashore: kept on this device only. */
import { parseStoredObject, safeStorage, type KeyValueStorage } from '../state/storage';

export const BOAT_KEY = 'kornog.boat.v1';

export interface BoatId {
  name: string;
}

export const readBoat = (v: Record<string, unknown>): BoatId => ({ name: typeof v.name === 'string' ? v.name.trim().slice(0, 40) : '' });

export function loadBoat(storage: KeyValueStorage | undefined = safeStorage()): BoatId {
  try {
    return readBoat(parseStoredObject(storage?.getItem(BOAT_KEY)));
  } catch {
    return readBoat({});
  }
}

export function saveBoat(b: BoatId, storage: KeyValueStorage | undefined = safeStorage()): void {
  try {
    storage?.setItem(BOAT_KEY, JSON.stringify(b));
  } catch {
    // private mode: typed again next time
  }
}
