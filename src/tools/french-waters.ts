/**
 * Whether a route stays in the waters where the French sea rescue number (196, the CROSS) is the one
 * to give. A coarse outline of the coast of France and Corsica, drawn half-way to the neighbours and
 * on the near side when in doubt: a wrong number is worse than none. The Channel Islands, with the
 * Minquiers and the Écréhous, are outside. The French overseas coasts are not drawn.
 */
import { samplePolyline, type LatLon } from './geo';

export type Waters = 'all' | 'part' | 'none';

/** Longitude, latitude; clockwise from the Belgian border. The land side is drawn loosely. */
const OUTLINE: readonly (readonly [number, number])[] = [
  [2.6, 50.9], [5, 49.8], [8, 49], [7.5, 47.5], [7, 45], [7.5, 43.9], [7.53, 43.79],
  // Riviera, Corsica
  [7.55, 43.7], [8.3, 43.4], [9.5, 43.3], [9.6, 43], [9.65, 41.8], [9.4, 41.35], [9.2, 41.31], [8.8, 41.3], [8.2, 41.4], [7.5, 42], [5, 42.2], [3.5, 42.4],
  // Pyrenees
  [3.17, 42.435], [2.9, 42.42], [0.5, 42.6], [-1.4, 43], [-1.77, 43.35], [-1.8, 43.4],
  // Biscay, Ushant
  [-2, 43.6], [-3, 44.2], [-4, 45.5], [-5.5, 47], [-6, 48], [-5.8, 48.9],
  // Channel, south and east of the Channel Islands
  [-5, 49.4], [-4, 49.6], [-3.3, 49.5], [-2.95, 49.3], [-2.7, 49.13], [-2.45, 49], [-2.3, 48.9], [-1.95, 48.91], [-1.9, 49.05], [-1.83, 49.2], [-1.86, 49.35], [-1.95, 49.55], [-2.05, 49.72],
  [-2, 50], [-1.5, 50.1], [-0.5, 50.15], [0.5, 50.35], [1.3, 50.8], [1.5, 50.97], [2, 51.12], [2.4, 51.2], [2.54, 51.09]
];

function inside({ lat, lon }: LatLon): boolean {
  let odd = false;
  OUTLINE.forEach(([x1, y1], i) => {
    const [x2, y2] = OUTLINE[(i + 1) % OUTLINE.length];
    if (y1 > lat !== y2 > lat && lon < x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1)) odd = !odd;
  });
  return odd;
}

/** Between two points as well: a route from one French port to another may pass Jersey. */
const STEP_KM = 2;

export function frenchWaters(points: readonly LatLon[]): Waters {
  const seen = samplePolyline([...points], STEP_KM).map(inside);
  return seen.every(Boolean) && seen.length ? 'all' : seen.some(Boolean) ? 'part' : 'none';
}
