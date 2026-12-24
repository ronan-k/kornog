/** A name for a point tapped on the map: the port, mark or place close by, so that a route reads « A → B ». */
import type { Map as MapLibreMap } from 'maplibre-gl';
import { TIDE_PORTS } from '../data/tide-ports';
import { L, LANG } from '../i18n';
import { markStore } from '../layers/marks/store';
import { haversine, type LatLon } from './geo';

export interface Named extends LatLon {
  name: string;
}
export interface Around {
  /** The sailor's own places: home port, favourites. */
  mine: readonly Named[];
  ports: readonly Named[];
  places: readonly Named[];
  marks: readonly (Named & { kind?: string })[];
}

const NEAR_KM = 2;
const SAME_KM = 0.02;
/** A mark tapped rather than merely around. */
const AT_MARK_KM = 0.3;

/** « Près d’Étel », « Près du Palais », « Près des Sables ». */
function near(name: string): string {
  const en = `Near ${name}`;
  if (/^Le /.test(name)) return L(`Près du ${name.slice(3)}`, en);
  if (/^[ÎI]le /i.test(name)) return L(`Près de l’île ${name.slice(4)}`, en);
  if (/^Les /.test(name)) return L(`Près des ${name.slice(4)}`, en);
  return /^[aeiouyhàâäéèêëîïôöùûü]/i.test(name) ? L(`Près d’${name}`, en) : L(`Près de ${name}`, en);
}

function closest(p: LatLon, list: readonly Named[], maxKm: number): { at: Named; km: number } | null {
  let best: { at: Named; km: number } | null = null;
  for (const at of list) {
    // One degree is far more than the reach: the exact distance is not worth computing
    if (Math.abs(at.lat - p.lat) > 0.1) continue;
    const km = haversine(p, at);
    if (km <= (best?.km ?? maxKm)) best = { at, km };
  }
  return best;
}

export function nameNear(p: LatLon, around: Around): string | null {
  const own = closest(p, around.mine, NEAR_KM);
  if (own && own.km < SAME_KM) return own.at.name;
  // A yellow buoy marks a cable, a farm or a mooring: « EDF 1 » says nothing of the place
  const marks = around.marks.filter((m) => m.kind !== 'special');
  const found = closest(p, marks, AT_MARK_KM) ?? closest(p, [...around.mine, ...around.ports], NEAR_KM) ?? closest(p, around.places, NEAR_KM) ?? closest(p, marks, NEAR_KM);
  return found && near(found.at.name);
}

/** The towns, villages and islands of the basemap tiles already loaded: nothing is asked for them. */
function placesOnMap(map: MapLibreMap | null): Named[] {
  if (!map) return [];
  try {
    return Object.entries(map.getStyle().sources)
      .filter(([, s]) => s.type === 'vector')
      .flatMap(([id]) => map.querySourceFeatures(id, { sourceLayer: 'place' }))
      .flatMap((f) => {
        const name = String(f.properties?.[`name:${LANG}`] ?? f.properties?.name ?? '');
        return name && f.geometry.type === 'Point' && !/^(country|state|province|continent)$/.test(String(f.properties?.class)) ? [{ name, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }] : [];
      });
  } catch {
    return [];
  }
}

/** The name of the port, mark or place near this point; null when nothing is within 2 km. */
export async function nameOfPoint(p: LatLon, map: MapLibreMap | null, mine: readonly Named[]): Promise<string | null> {
  const reach = 0.03;
  const box = { south: p.lat - reach, north: p.lat + reach, west: p.lon - reach, east: p.lon + reach };
  const marks = (await Promise.all(markStore.cellsIn(box).map((c) => markStore.load(c).catch(() => [])))).flat();
  return nameNear(p, { mine, ports: TIDE_PORTS, places: placesOnMap(map), marks: marks.filter((m) => /\p{L}{3}/u.test(m.name)) });
}
