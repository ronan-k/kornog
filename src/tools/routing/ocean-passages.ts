/**
 * The narrow ways between two seas that a world-wide search cannot see at its own scale: canals and
 * straits, as short hand-made tracks from open water to open water. Drawn for this app, and held
 * against the tiles of its own basemap at zoom 10 on 2026-12-23: the straits touch no land (a canal
 * does: it is locks and banks on the map). They choose a way round the world, they are not a track
 * to follow in a strait.
 */
import { L } from '../../i18n';
import { haversine, samplePolyline, type LatLon } from '../geo';

export interface OceanPassage {
  id: string;
  /** « le canal de Panama », in the middle of a sentence. */
  name: string;
  /** A transit to book, never crossed without a word. */
  canal: boolean;
  track: LatLon[];
  /** A place of a canal where only who goes through it can be. */
  mid?: LatLon;
  /** What a canal asks of who takes it. */
  asks?: string;
}

const at = (...p: [number, number][]): LatLon[] => p.map(([lat, lon]) => ({ lat, lon }));

export const OCEAN_PASSAGES: readonly OceanPassage[] = [
  { id: 'panama', asks: L('transit à réserver', 'transit to be booked'), mid: { lat: 9.12, lon: -79.71 }, name: L('le canal de Panama', 'the Panama Canal'), canal: true, track: at([9.7, -79.95], [9.4, -79.92], [9.27, -79.92], [9.12, -79.71], [9.0, -79.59], [8.88, -79.52], [8.81, -79.5], [8.3, -79.5]) },
  { id: 'suez', asks: L('transit à réserver ; consultez aussi les avis de sécurité officiels pour la mer Rouge', 'transit to be booked; also read the official security notices for the Red Sea'), mid: { lat: 30.58, lon: 32.31 }, name: L('le canal de Suez', 'the Suez Canal'), canal: true, track: at([31.65, 32.45], [31.3, 32.36], [30.58, 32.31], [30.33, 32.38], [29.92, 32.56], [29.85, 32.55], [29.445, 32.705], [28.55, 33.23], [27.3, 34.4]) },
  { id: 'kiel', asks: L('transit à préparer, voyez ses règles pour la plaisance', 'transit to be prepared, see its rules for pleasure craft'), mid: { lat: 54.29, lon: 9.68 }, name: L('le canal de Kiel', 'the Kiel Canal'), canal: true, track: at([54.05, 7.9], [53.97, 8.45], [53.885, 8.97], [53.89, 9.13], [54.29, 9.68], [54.37, 10.14], [54.46, 10.25], [54.6, 10.6]) },
  { id: 'corinth', asks: L('transit à préparer, vérifiez qu’il est ouvert', 'transit to be prepared, check that it is open'), mid: { lat: 37.935, lon: 22.985 }, name: L('le canal de Corinthe', 'the Corinth Canal'), canal: true, track: at([38.15, 20.9], [38.322, 21.767], [38.357, 21.847], [38.33, 22.01], [38.15, 22.49], [38.05, 22.74], [37.96, 22.9], [37.91, 23.03], [37.872, 23.145], [37.796, 23.235], [37.732, 23.4], [37.68, 23.413], [37.5, 23.8]) },
  { id: 'gibraltar', name: L('le détroit de Gibraltar', 'the Strait of Gibraltar'), canal: false, track: at([36.05, -4.5], [36.02, -5.2], [35.95, -5.55], [35.9, -6.0], [35.9, -6.5]) },
  { id: 'dover', name: L('le pas de Calais', 'the Dover Strait'), canal: false, track: at([50.5, 0.4], [50.98, 1.45], [51.5, 2.3]) },
  { id: 'bab-el-mandeb', name: L('le détroit de Bab-el-Mandeb', 'the Bab-el-Mandeb'), canal: false, track: at([12.2, 44.4], [12.58, 43.3], [12.96, 43.02], [13.515, 42.575], [15.6, 41.6]) },
  { id: 'malacca', name: L('les détroits de Malacca et de Singapour', 'the Malacca and Singapore Straits'), canal: false, track: at([4.6, 99.4], [2.784, 101.307], [2.378, 101.838], [1.184, 103.418], [1.11, 103.656], [1.093, 103.713], [1.157, 103.813], [1.296, 104.046], [1.335, 104.299], [1.6, 104.9]) },
  { id: 'messina', name: L('le détroit de Messine', 'the Strait of Messina'), canal: false, track: at([38.6, 15.3], [38.27, 15.665], [38.259, 15.658], [38.237, 15.628], [38.223, 15.619], [37.6, 15.6]) },
  { id: 'bonifacio', name: L('les bouches de Bonifacio', 'the Strait of Bonifacio'), canal: false, track: at([41.3, 8.5], [41.3, 9.2], [41.32, 9.32], [41.3, 9.8]) },
  { id: 'kafireas', name: L('le détroit de Kafiréas', 'the Kafireas Strait'), canal: false, track: at([37.5, 23.8], [37.631, 24.123], [37.917, 24.545], [38.6, 25.2]) },
  // The two meet off Istanbul: at the scale of the world the sea of Marmara is cut, and a meeting farther west left the city with no way in
  { id: 'dardanelles', name: L('les Dardanelles', 'the Dardanelles'), canal: false, track: at([39.7, 25.3], [39.95, 25.8], [40.032, 26.191], [40.078, 26.304], [40.14, 26.389], [40.199, 26.391], [40.236, 26.469], [40.315, 26.6], [40.393, 26.7], [40.5, 27.0], [40.72, 27.35], [40.75, 28.3]) },
  { id: 'bosphorus', name: L('le Bosphore', 'the Bosphorus'), canal: false, track: at([40.75, 28.3], [40.998, 28.982], [41.024, 29.0], [41.046, 29.034], [41.082, 29.06], [41.101, 29.062], [41.122, 29.078], [41.142, 29.066], [41.165, 29.067], [41.2, 29.108], [41.212, 29.117], [41.5, 29.25]) },
  { id: 'oresund', name: L('l’Øresund', 'the Øresund'), canal: false, track: at([57.0, 11.4], [56.1, 12.588], [56.036, 12.658], [55.911, 12.758], [55.612, 12.849], [55.37, 12.777], [54.9, 13.2]) },
  { id: 'cook', name: L('le détroit de Cook', 'Cook Strait'), canal: false, track: at([-40.6, 174.3], [-41.2, 174.5], [-41.75, 174.9]) },
  { id: 'hormuz', name: L('le détroit d’Ormuz', 'the Strait of Hormuz'), canal: false, track: at([25.6, 57.0], [26.415, 56.556], [26.437, 56.515], [26.422, 56.379], [26.0, 55.3]) }
];

/** Nearer than this to the axis of a canal, half way along it, a track goes through it, km. */
const THROUGH_KM = 3;

/** The canals a track goes through, in order; a long route or a short one. */
export function canalsOn(track: readonly LatLon[]): OceanPassage[] {
  const met: { p: OceanPassage; km: number }[] = [];
  for (const p of OCEAN_PASSAGES) {
    const { mid } = p;
    if (!p.canal || !mid) continue;
    let along = 0;
    for (let i = 1; i < track.length; i++) {
      const [a, b] = [track[i - 1], track[i]];
      const len = haversine(a, b);
      // Only a leg that can come near is looked at closely
      if (Math.min(haversine(a, mid), haversine(b, mid)) <= len + THROUGH_KM) {
        const s = samplePolyline([a, b], Math.max(0.5, Math.min(2, len / 2000))).find((x) => haversine(x, mid) <= THROUGH_KM);
        if (s) {
          met.push({ p, km: along + s.distKm });
          break;
        }
      }
      along += len;
    }
  }
  return met.sort((a, b) => a.km - b.km).map((m) => m.p);
}

/** « Passe par le canal de Panama : transit à réserver. »; `when`: about when, on a long route. */
export const canalSentence = (p: OceanPassage, when = ''): string => L(`Passe par ${p.name}${when && ` ${when}`} : ${p.asks}.`, `Goes through ${p.name}${when && ` ${when}`}: ${p.asks}.`);
