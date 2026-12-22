/**
 * Whether a place is on land, and the nearest open water. Read from the coastline of the basemap;
 * a stretch under about 800 m wide (river, dock, pond) does not count as sea.
 */
export type SeaSearch = { land: false } | { land: true; sea: { lat: number; lon: number; km: number } | null };

/** true on water, false on land, null when the coastline there cannot be read. */
export type IsWater = (lat: number, lon: number) => Promise<boolean | null>;

const KM_PER_DEG = 111.2;
const RINGS_KM = [1, 1.5, 2, 3, 4, 5, 6.5, 8, 10];
const BEARINGS = 24;
const CLEAR_KM = 0.4;

const offset = (lat: number, lon: number, km: number, deg: number) => {
  const r = (deg * Math.PI) / 180;
  return { lat: lat + (km * Math.cos(r)) / KM_PER_DEG, lon: lon + (km * Math.sin(r)) / (KM_PER_DEG * Math.cos((lat * Math.PI) / 180)) };
};

/** null when the coastline cannot be read: then nothing is said. */
export async function nearestSea(lat: number, lon: number, isWater: IsWater): Promise<SeaSearch | null> {
  const here = await isWater(lat, lon);
  if (here === null) return null;
  if (here) return { land: false };
  for (const km of RINGS_KM)
    for (let b = 0; b < BEARINGS; b++) {
      const p = offset(lat, lon, km, (b * 360) / BEARINGS);
      if (!(await isWater(p.lat, p.lon))) continue;
      const around = await Promise.all(Array.from({ length: 8 }, (_, i) => offset(p.lat, p.lon, CLEAR_KM, i * 45)).map((q) => isWater(q.lat, q.lon)));
      if (around.every((w) => w === true)) return { land: true, sea: { ...p, km } };
    }
  return { land: true, sea: null };
}
