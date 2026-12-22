/**
 * Weather layers offered on the map. Each layer names the gridded variable it reads (per altitude
 * level when it has levels), how its values are displayed, and which kind of model serves it.
 * Which models can show a layer right now is decided at runtime from the published variables.
 */
import type { ModelKind } from '../data/catalogue';
import type { UnitKind } from '../data/units';

export type Category = 'chart' | 'wind' | 'temperature' | 'precipitation' | 'clouds' | 'storms' | 'pressure' | 'sea' | 'air' | 'probability';

export interface Level {
  id: string;
  label: string;
}

export const LEVELS: Level[] = [
  { id: 'surface', label: 'Surface' },
  { id: '100m', label: '100 m' },
  { id: '925hPa', label: '925 hPa (~750 m)' },
  { id: '850hPa', label: '850 hPa (~1 500 m)' },
  { id: '700hPa', label: '700 hPa (~3 000 m)' },
  { id: '500hPa', label: '500 hPa (~5 500 m)' },
  { id: '300hPa', label: '300 hPa (~9 000 m)' },
  { id: '250hPa', label: '250 hPa (~10 000 m)' },
  { id: '200hPa', label: '200 hPa (~12 000 m)' }
];

export interface LayerDef {
  id: string;
  label: string;
  category: Category;
  unit: UnitKind;
  /** Values are an hourly rate (precipitation) rather than a state. */
  rate?: boolean;
  /** Variable name for a level id ('surface' when the layer has no levels). */
  variable: (level: string) => string;
  /** Levels the layer can be shown at; omitted means surface only. */
  levels?: string[];
  /** Model kind that serves this layer. */
  kind: ModelKind;
  /** Draw wind particles by default (the field carries directions). */
  particles?: boolean;
  /** Variable whose direction field drives particles when the layer itself has none. */
  particleVariable?: (level: string) => string;
  /** Isoline interval in display base units, when isolines make sense for this field. */
  isolineInterval?: number;
  /** Palette id in palettes.ts. */
  palette: string;
  description?: string;
}

const lvl = (prefix: string, surface: string) => (level: string) => (level === 'surface' ? `${prefix}_${surface}` : `${prefix}_${level}`);

const ATMO_LEVELS = ['surface', '100m', '925hPa', '850hPa', '700hPa', '500hPa', '300hPa', '250hPa', '200hPa'];
const UPPER_LEVELS = ['surface', '925hPa', '850hPa', '700hPa', '500hPa', '300hPa', '250hPa', '200hPa'];
const wind = lvl('wind_speed', '10m');

export const LAYERS: LayerDef[] = [
  // The chart has no field of its own: its variable is the wind its optional arrows are drawn from
  { id: 'chart', label: 'Carte marine', category: 'chart', unit: 'speed', variable: () => 'wind_speed_10m', kind: 'atmosphere', palette: 'wind', description: 'Terre, mer, profondeurs et balises, sans couleur météo.' },
  { id: 'wind', label: 'Vent', category: 'wind', unit: 'speed', variable: wind, levels: ATMO_LEVELS, kind: 'atmosphere', particles: true, palette: 'wind', description: 'Vitesse moyenne du vent et sa direction (particules).' },
  { id: 'gust', label: 'Rafales', category: 'wind', unit: 'speed', variable: () => 'wind_gusts_10m', kind: 'atmosphere', particleVariable: wind, palette: 'wind', description: 'Rafales maximales à 10 m sur le pas de temps.' },
  { id: 'temp', label: 'Température', category: 'temperature', unit: 'temperature', variable: lvl('temperature', '2m'), levels: ATMO_LEVELS, kind: 'atmosphere', particleVariable: wind, isolineInterval: 2, palette: 'temperature' },
  { id: 'feels', label: 'Ressenti', category: 'temperature', unit: 'temperature', variable: () => 'apparent_temperature', kind: 'atmosphere', particleVariable: wind, palette: 'temperature', description: 'Température apparente (vent, humidité, rayonnement).' },
  { id: 'dew', label: 'Point de rosée', category: 'temperature', unit: 'temperature', variable: () => 'dew_point_2m', kind: 'atmosphere', particleVariable: wind, palette: 'dewpoint' },
  { id: 'wetbulb', label: 'Température humide', category: 'temperature', unit: 'temperature', variable: () => 'wet_bulb_temperature_2m', kind: 'atmosphere', particleVariable: wind, palette: 'temperature' },
  { id: 'rh', label: 'Humidité', category: 'temperature', unit: 'percent', variable: lvl('relative_humidity', '2m'), levels: UPPER_LEVELS, kind: 'atmosphere', particleVariable: wind, palette: 'humidity' },
  { id: 'freezing', label: 'Isotherme 0 °C', category: 'temperature', unit: 'length', variable: () => 'freezing_level_height', kind: 'atmosphere', palette: 'height' },
  { id: 'precip', label: 'Précipitations', category: 'precipitation', unit: 'precipitation', rate: true, variable: () => 'precipitation', kind: 'atmosphere', particleVariable: wind, palette: 'precipitation', description: 'Intensité moyenne sur le pas de temps (pluie + neige).' },
  { id: 'rain', label: 'Pluie', category: 'precipitation', unit: 'precipitation', rate: true, variable: () => 'rain', kind: 'atmosphere', particleVariable: wind, palette: 'precipitation' },
  { id: 'showers', label: 'Averses', category: 'precipitation', unit: 'precipitation', rate: true, variable: () => 'showers', kind: 'atmosphere', particleVariable: wind, palette: 'precipitation' },
  { id: 'snowfall', label: 'Chute de neige', category: 'precipitation', unit: 'snowfall', rate: true, variable: () => 'snowfall', kind: 'atmosphere', particleVariable: wind, palette: 'snowfall', description: 'Neige fraîche tombée par heure.' },
  { id: 'snowdepth', label: 'Épaisseur de neige', category: 'precipitation', unit: 'snow', variable: () => 'snow_depth', kind: 'atmosphere', palette: 'snowdepth' },
  { id: 'snowline', label: 'Limite pluie-neige', category: 'precipitation', unit: 'length', variable: () => 'snowfall_height', kind: 'atmosphere', palette: 'height' },
  { id: 'clouds', label: 'Nuages', category: 'clouds', unit: 'percent', variable: () => 'cloud_cover', kind: 'atmosphere', particleVariable: wind, palette: 'clouds' },
  { id: 'lowclouds', label: 'Nuages bas', category: 'clouds', unit: 'percent', variable: () => 'cloud_cover_low', kind: 'atmosphere', palette: 'clouds' },
  { id: 'midclouds', label: 'Nuages moyens', category: 'clouds', unit: 'percent', variable: () => 'cloud_cover_mid', kind: 'atmosphere', palette: 'clouds' },
  { id: 'highclouds', label: 'Nuages hauts', category: 'clouds', unit: 'percent', variable: () => 'cloud_cover_high', kind: 'atmosphere', palette: 'clouds' },
  { id: 'cloudbase', label: 'Base des nuages', category: 'clouds', unit: 'length', variable: () => 'cloud_base', kind: 'atmosphere', palette: 'cloudbase' },
  { id: 'visibility', label: 'Visibilité', category: 'clouds', unit: 'length', variable: () => 'visibility', kind: 'atmosphere', palette: 'visibility' },
  { id: 'solar', label: 'Rayonnement solaire', category: 'clouds', unit: 'radiation', variable: () => 'shortwave_radiation', kind: 'atmosphere', palette: 'solar', description: 'Rayonnement solaire global reçu au sol.' },
  { id: 'cape', label: 'CAPE (instabilité)', category: 'storms', unit: 'energy', variable: () => 'cape', kind: 'atmosphere', particleVariable: wind, palette: 'cape', description: 'Énergie disponible pour la convection : plus elle est élevée, plus les orages peuvent être forts.' },
  { id: 'cin', label: 'CIN (inhibition)', category: 'storms', unit: 'energy', variable: () => 'convective_inhibition', kind: 'atmosphere', palette: 'cin' },
  { id: 'lifted', label: 'Indice de soulèvement', category: 'storms', unit: 'index', variable: () => 'lifted_index', kind: 'atmosphere', palette: 'lifted' },
  { id: 'pressure', label: 'Pression', category: 'pressure', unit: 'pressure', variable: () => 'pressure_msl', kind: 'atmosphere', particleVariable: wind, isolineInterval: 4, palette: 'pressure', description: 'Pression ramenée au niveau de la mer, avec isobares.' },
  { id: 'geopotential', label: 'Géopotentiel', category: 'pressure', unit: 'length', variable: lvl('geopotential_height', '500hPa'), levels: ['500hPa', '850hPa', '700hPa', '300hPa', '250hPa', '200hPa'], kind: 'atmosphere', particleVariable: wind, isolineInterval: 40, palette: 'geopotential' },
  { id: 'pbl', label: 'Couche limite', category: 'pressure', unit: 'length', variable: () => 'boundary_layer_height', kind: 'atmosphere', palette: 'height' },
  { id: 'waves', label: 'Vagues', category: 'sea', unit: 'waveHeight', variable: () => 'wave_height', kind: 'waves', particles: true, palette: 'waves', description: 'Hauteur significative des vagues et direction de propagation.' },
  { id: 'swell', label: 'Houle', category: 'sea', unit: 'waveHeight', variable: () => 'swell_wave_height', kind: 'waves', particles: true, palette: 'waves' },
  { id: 'windwaves', label: 'Mer du vent', category: 'sea', unit: 'waveHeight', variable: () => 'wind_wave_height', kind: 'waves', particles: true, palette: 'waves' },
  { id: 'waveperiod', label: 'Période des vagues', category: 'sea', unit: 'period', variable: () => 'wave_period', kind: 'waves', palette: 'period' },
  { id: 'currents', label: 'Courants', category: 'sea', unit: 'speed', variable: () => 'ocean_speed_current', kind: 'ocean', particles: true, palette: 'currents' },
  { id: 'sst', label: 'Température de la mer', category: 'sea', unit: 'temperature', variable: () => 'sea_surface_temperature', kind: 'ocean', palette: 'sst' },
  { id: 'pm25', label: 'Particules fines PM2,5', category: 'air', unit: 'concentration', variable: () => 'pm2_5', kind: 'air', palette: 'pm25' },
  { id: 'pm10', label: 'Particules PM10', category: 'air', unit: 'concentration', variable: () => 'pm10', kind: 'air', palette: 'pm10' },
  { id: 'ozone', label: 'Ozone O₃', category: 'air', unit: 'concentration', variable: () => 'ozone', kind: 'air', palette: 'ozone' },
  { id: 'no2', label: 'Dioxyde d’azote NO₂', category: 'air', unit: 'concentration', variable: () => 'nitrogen_dioxide', kind: 'air', palette: 'no2' },
  { id: 'so2', label: 'Dioxyde de soufre SO₂', category: 'air', unit: 'concentration', variable: () => 'sulphur_dioxide', kind: 'air', palette: 'no2' },
  { id: 'co', label: 'Monoxyde de carbone', category: 'air', unit: 'concentration', variable: () => 'carbon_monoxide', kind: 'air', palette: 'co' },
  { id: 'dust', label: 'Poussières', category: 'air', unit: 'concentration', variable: () => 'dust', kind: 'air', palette: 'dust' },
  { id: 'pollen_birch', label: 'Pollen de bouleau', category: 'air', unit: 'pollen', variable: () => 'birch_pollen', kind: 'air', palette: 'pollen' },
  { id: 'pollen_grass', label: 'Pollen de graminées', category: 'air', unit: 'pollen', variable: () => 'grass_pollen', kind: 'air', palette: 'pollen' },
  { id: 'pollen_ragweed', label: 'Pollen d’ambroisie', category: 'air', unit: 'pollen', variable: () => 'ragweed_pollen', kind: 'air', palette: 'pollen' },
  { id: 'precipprob', label: 'Probabilité de précipitations', category: 'probability', unit: 'percent', variable: () => 'precipitation_probability', kind: 'probability', palette: 'probability', description: 'Part des membres de l’ensemble qui prévoient des précipitations.' }
];

export const LAYER_BY_ID = new Map(LAYERS.map((l) => [l.id, l]));

/** The chart view: land, water, depths and seamarks, without a weather field. */
export function isChart(layerId: string): boolean {
  return layerId === 'chart';
}

export function getLayer(id: string): LayerDef | undefined {
  return LAYER_BY_ID.get(id);
}

export const CATEGORY_LABELS: Record<Category, string> = {
  chart: 'Carte',
  wind: 'Vent',
  temperature: 'Température',
  precipitation: 'Pluie et neige',
  clouds: 'Nuages et ciel',
  storms: 'Orages',
  pressure: 'Pression',
  sea: 'Mer',
  air: 'Qualité de l’air',
  probability: 'Ensembles'
};

export const CATEGORY_ORDER: Category[] = ['chart', 'wind', 'temperature', 'precipitation', 'clouds', 'storms', 'pressure', 'sea', 'air', 'probability'];

export function levelLabel(id: string): string {
  return LEVELS.find((l) => l.id === id)?.label ?? id;
}

/** Variable for a layer at a level, falling back to the layer's first level when it lacks this one. */
export function layerVariable(layer: LayerDef, level: string): string {
  const levels = layer.levels ?? ['surface'];
  return layer.variable(levels.includes(level) ? level : levels[0]);
}
