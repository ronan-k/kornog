/**
 * Harbours the place names service cannot give under the name sailors use. It answers at most ten
 * places, those of that very name first: where ten villages are called Saint-Martin, Saint-Martin-de-Ré
 * is never among them, whatever the order they are put in afterwards. Only such names belong here.
 * Positions: at the lights of each harbour in our own chart data (public/seamarks).
 */
export interface Harbour {
  name: string;
  latitude: number;
  longitude: number;
  elevation: number;
  population: number;
  admin1: string;
  country: string;
}

export const HARBOURS: readonly Harbour[] = [
  { name: 'Saint-Martin-de-Ré', latitude: 46.2075, longitude: -1.3655, elevation: 3, population: 2500, admin1: 'Nouvelle-Aquitaine', country: 'France' },
  { name: 'Saint-Denis-d’Oléron', latitude: 46.0351, longitude: -1.3687, elevation: 3, population: 1200, admin1: 'Nouvelle-Aquitaine', country: 'France' },
  { name: 'Beaulieu-sur-Mer', latitude: 43.7078, longitude: 7.3365, elevation: 3, population: 3700, admin1: 'Provence-Alpes-Côte d’Azur', country: 'France' }
];
