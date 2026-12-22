/**
 * Tidal streams at the strongest cell of some narrows, hour by hour around high water.
 *
 * Source: Shom, 2026. Atlas de courants de marée 2D au format netcdf (Finistère, Bretagne Nord, Golfe
 * Normand-Breton), https://dx.doi.org/10.17183/ATLASCOURANTS2D_NETCDF, Licence Ouverte 2.0.
 * Changes: one cell kept per narrows, one value an hour, rounded to 1 cm/s.
 */
import { L } from '../i18n';
export interface Narrows {
  name: string;
  lat: number;
  lon: number;
  /** Places this close are told about it. */
  reachKm: number;
  /** Absent where the open atlas is too coarse: the warning goes out without a figure. */
  atlas?: {
    /** Port whose high water sets the clock (a name of TIDE_PORTS). */
    port: string;
    /** East and north components, cm/s, from 6 h before to 6 h after high water; coefficient 45. */
    neap: [number, number][];
    /** Same for coefficient 95. */
    spring: [number, number][];
  };
}

export const NARROWS: Narrows[] = [
  {
    name: 'Goulet de Brest',
    lat: 48.345,
    lon: -4.565,
    reachKm: 10,
    atlas: {
      port: 'Brest',
      neap: [[-9, -4], [34, 10], [58, 19], [69, 21], [61, 17], [39, 10], [7, -1], [-23, -10], [-43, -17], [-71, -24], [-84, -28], [-65, -22], [-36, -12]],
      spring: [[-49, -18], [70, 22], [159, 48], [174, 52], [155, 47], [96, 27], [12, -2], [-62, -24], [-119, -42], [-183, -62], [-191, -65], [-144, -49], [-79, -27]]
    }
  },
  {
    name: 'Raz de Sein',
    lat: 48.041,
    lon: -4.759,
    reachKm: 8,
    atlas: {
      port: 'Brest',
      neap: [[-64, 126], [-95, 170], [-96, 177], [-77, 150], [-44, 97], [-19, 25], [-35, -67], [-85, -131], [-116, -156], [-111, -137], [-83, -89], [-43, -23], [-23, 69]],
      spring: [[-105, 205], [-164, 285], [-162, 295], [-123, 245], [-71, 163], [-28, 34], [-67, -141], [-158, -255], [-203, -278], [-180, -227], [-120, -134], [-40, -6], [-78, 171]]
    }
  },
  {
    name: 'Chenal du Four',
    lat: 48.383,
    lon: -4.816,
    reachKm: 9,
    atlas: {
      port: 'Brest',
      neap: [[7, -11], [-1, 43], [2, 107], [6, 130], [9, 117], [12, 86], [15, 40], [22, -21], [24, -70], [23, -86], [20, -81], [18, -66], [12, -39]],
      spring: [[12, -21], [-4, 91], [3, 195], [6, 221], [9, 208], [16, 152], [22, 63], [32, -62], [31, -134], [35, -151], [36, -137], [28, -99], [16, -44]]
    }
  },
  {
    name: 'Passage du Fromveur',
    lat: 48.455,
    lon: -5.019,
    reachKm: 7,
    atlas: {
      port: 'Brest',
      neap: [[-31, -17], [46, 36], [165, 77], [217, 94], [190, 79], [138, 53], [72, 21], [-10, -22], [-70, -78], [-105, -111], [-114, -113], [-100, -91], [-67, -53]],
      spring: [[-80, -45], [87, 64], [378, 165], [395, 175], [338, 158], [252, 126], [136, 68], [-14, -28], [-163, -133], [-226, -182], [-222, -176], [-186, -139], [-114, -74]]
    }
  },
  {
    name: 'Chenal de l’Île de Batz',
    lat: 48.734,
    lon: -3.994,
    reachKm: 6,
    atlas: {
      port: 'Roscoff',
      neap: [[14, -2], [51, -14], [64, -17], [69, -17], [62, -15], [47, -10], [22, -4], [-32, 4], [-81, 6], [-79, 9], [-66, 11], [-47, 9], [-19, 4]],
      spring: [[3, 2], [43, -29], [87, -31], [110, -30], [113, -26], [98, -19], [61, -8], [-34, 4], [-131, 3], [-126, 14], [-99, 20], [-66, 15], [-15, 10]]
    }
  },
  {
    name: L('Abords de Bréhat', 'Approaches to Bréhat'),
    lat: 48.869,
    lon: -2.959,
    reachKm: 8,
    atlas: {
      port: 'Saint-Malo',
      neap: [[28, -32], [64, -103], [66, -126], [56, -112], [35, -73], [8, -20], [-21, 40], [-39, 88], [-46, 113], [-47, 121], [-45, 110], [-31, 82], [-3, 29]],
      spring: [[-8, 26], [80, -160], [129, -244], [120, -239], [89, -176], [40, -79], [-26, 46], [-68, 163], [-86, 226], [-93, 245], [-98, 220], [-74, 166], [-29, 72]]
    }
  },
  {
    name: L('Abords de Saint-Malo', 'Approaches to Saint-Malo'),
    lat: 48.694,
    lon: -2.077,
    reachKm: 8,
    atlas: {
      port: 'Saint-Malo',
      neap: [[-13, -4], [10, -2], [33, 1], [46, 3], [43, 5], [30, 6], [12, 6], [-3, 4], [-18, 2], [-31, 0], [-37, -2], [-35, -3], [-25, -3]],
      spring: [[-43, -5], [-1, -4], [69, 2], [113, 9], [114, 13], [82, 10], [38, 9], [-2, 9], [-39, 3], [-69, -1], [-79, -4], [-72, -4], [-52, -5]]
    }
  },
  {
    name: L('Raz Blanchard', 'Alderney Race (Raz Blanchard)'),
    lat: 49.710,
    lon: -2.036,
    reachKm: 12,
    atlas: {
      port: 'Saint-Malo',
      neap: [[-80, -228], [-82, -238], [-68, -196], [-42, -113], [-6, -5], [37, 121], [61, 204], [69, 223], [61, 190], [41, 121], [12, 31], [-27, -81], [-66, -185]],
      spring: [[-142, -378], [-141, -387], [-113, -322], [-60, -179], [17, 27], [84, 238], [112, 361], [112, 374], [91, 311], [52, 187], [-5, 19], [-84, -203], [-136, -356]]
    }
  },
  { name: L('Entrée du golfe du Morbihan', 'Gulf of Morbihan entrance'), lat: 47.548, lon: -2.918, reachKm: 10 },
  { name: 'Passage de la Teignouse', lat: 47.46, lon: -3.08, reachKm: 6 },
  { name: 'Pertuis de Maumusson', lat: 45.8, lon: -1.23, reachKm: 6 },
  { name: L('Passes d’Arcachon', 'Arcachon entrance channels'), lat: 44.58, lon: -1.26, reachKm: 9 },
  { name: 'Raz de Barfleur', lat: 49.72, lon: -1.2, reachKm: 10 }
];
