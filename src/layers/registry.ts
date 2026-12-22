/**
 * Weather layers offered on the map. Each layer names the gridded variable it reads (per altitude
 * level when it has levels), how its values are displayed, and which kind of model serves it.
 * Which models can show a layer right now is decided at runtime from the published variables.
 */
import { L } from '../i18n';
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
  { id: '850hPa', label: L('850 hPa (~1 500 m)', '850 hPa (~1,500 m)') },
  { id: '700hPa', label: L('700 hPa (~3 000 m)', '700 hPa (~3,000 m)') },
  { id: '500hPa', label: L('500 hPa (~5 500 m)', '500 hPa (~5,500 m)') },
  { id: '300hPa', label: L('300 hPa (~9 000 m)', '300 hPa (~9,000 m)') },
  { id: '250hPa', label: L('250 hPa (~10 000 m)', '250 hPa (~10,000 m)') },
  { id: '200hPa', label: L('200 hPa (~12 000 m)', '200 hPa (~12,000 m)') }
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
  { id: 'chart', label: L('Carte', 'Chart'), category: 'chart', unit: 'speed', variable: () => 'wind_speed_10m', kind: 'atmosphere', palette: 'wind', description: L('Terre, mer, profondeurs et balises, sans couleur météo.', 'Land, sea, depths and marks, without weather colours.') },
  { id: 'wind', label: L('Vent', 'Wind'), category: 'wind', unit: 'speed', variable: wind, levels: ATMO_LEVELS, kind: 'atmosphere', particles: true, palette: 'wind', description: L('Vitesse moyenne du vent et sa direction (particules).', 'Mean wind speed, and its direction (particles).') },
  { id: 'gust', label: L('Rafales', 'Gusts'), category: 'wind', unit: 'speed', variable: () => 'wind_gusts_10m', kind: 'atmosphere', particleVariable: wind, palette: 'wind', description: L('Rafales maximales à 10 m sur le pas de temps.', 'Strongest gusts at 10 m over the time step.') },
  { id: 'temp', label: L('Température', 'Temperature'), category: 'temperature', unit: 'temperature', variable: lvl('temperature', '2m'), levels: ATMO_LEVELS, kind: 'atmosphere', particleVariable: wind, isolineInterval: 2, palette: 'temperature' },
  { id: 'feels', label: L('Ressenti', 'Feels like'), category: 'temperature', unit: 'temperature', variable: () => 'apparent_temperature', kind: 'atmosphere', particleVariable: wind, palette: 'temperature', description: L('Température apparente (vent, humidité, rayonnement).', 'Apparent temperature (wind, humidity, sunshine).') },
  { id: 'dew', label: L('Point de rosée', 'Dew point'), category: 'temperature', unit: 'temperature', variable: () => 'dew_point_2m', kind: 'atmosphere', particleVariable: wind, palette: 'dewpoint' },
  { id: 'wetbulb', label: L('Température humide', 'Wet-bulb temperature'), category: 'temperature', unit: 'temperature', variable: () => 'wet_bulb_temperature_2m', kind: 'atmosphere', particleVariable: wind, palette: 'temperature' },
  { id: 'rh', label: L('Humidité', 'Humidity'), category: 'temperature', unit: 'percent', variable: lvl('relative_humidity', '2m'), levels: UPPER_LEVELS, kind: 'atmosphere', particleVariable: wind, palette: 'humidity' },
  { id: 'freezing', label: L('Isotherme 0 °C', 'Freezing level'), category: 'temperature', unit: 'length', variable: () => 'freezing_level_height', kind: 'atmosphere', palette: 'height' },
  { id: 'precip', label: L('Précipitations', 'Precipitation'), category: 'precipitation', unit: 'precipitation', rate: true, variable: () => 'precipitation', kind: 'atmosphere', particleVariable: wind, palette: 'precipitation', description: L('Intensité moyenne sur le pas de temps (pluie + neige).', 'Mean rate over the time step (rain + snow).') },
  { id: 'rain', label: L('Pluie', 'Rain'), category: 'precipitation', unit: 'precipitation', rate: true, variable: () => 'rain', kind: 'atmosphere', particleVariable: wind, palette: 'precipitation' },
  { id: 'showers', label: L('Averses', 'Showers'), category: 'precipitation', unit: 'precipitation', rate: true, variable: () => 'showers', kind: 'atmosphere', particleVariable: wind, palette: 'precipitation' },
  { id: 'snowfall', label: L('Chute de neige', 'Snowfall'), category: 'precipitation', unit: 'snowfall', rate: true, variable: () => 'snowfall', kind: 'atmosphere', particleVariable: wind, palette: 'snowfall', description: L('Neige fraîche tombée par heure.', 'Fresh snow per hour.') },
  { id: 'snowdepth', label: L('Épaisseur de neige', 'Snow depth'), category: 'precipitation', unit: 'snow', variable: () => 'snow_depth', kind: 'atmosphere', palette: 'snowdepth' },
  { id: 'snowline', label: L('Limite pluie-neige', 'Rain-snow line'), category: 'precipitation', unit: 'length', variable: () => 'snowfall_height', kind: 'atmosphere', palette: 'height' },
  { id: 'clouds', label: L('Nuages', 'Clouds'), category: 'clouds', unit: 'percent', variable: () => 'cloud_cover', kind: 'atmosphere', particleVariable: wind, palette: 'clouds' },
  { id: 'lowclouds', label: L('Nuages bas', 'Low clouds'), category: 'clouds', unit: 'percent', variable: () => 'cloud_cover_low', kind: 'atmosphere', palette: 'clouds' },
  { id: 'midclouds', label: L('Nuages moyens', 'Medium clouds'), category: 'clouds', unit: 'percent', variable: () => 'cloud_cover_mid', kind: 'atmosphere', palette: 'clouds' },
  { id: 'highclouds', label: L('Nuages hauts', 'High clouds'), category: 'clouds', unit: 'percent', variable: () => 'cloud_cover_high', kind: 'atmosphere', palette: 'clouds' },
  { id: 'cloudbase', label: L('Base des nuages', 'Cloud base'), category: 'clouds', unit: 'length', variable: () => 'cloud_base', kind: 'atmosphere', palette: 'cloudbase' },
  { id: 'visibility', label: L('Visibilité', 'Visibility'), category: 'clouds', unit: 'length', variable: () => 'visibility', kind: 'atmosphere', palette: 'visibility' },
  { id: 'solar', label: L('Rayonnement solaire', 'Solar radiation'), category: 'clouds', unit: 'radiation', variable: () => 'shortwave_radiation', kind: 'atmosphere', palette: 'solar', description: L('Rayonnement solaire global reçu au sol.', 'Total solar radiation reaching the ground.') },
  { id: 'cape', label: L('CAPE (instabilité)', 'CAPE (instability)'), category: 'storms', unit: 'energy', variable: () => 'cape', kind: 'atmosphere', particleVariable: wind, palette: 'cape', description: L('Énergie disponible pour la convection : plus elle est élevée, plus les orages peuvent être forts.', 'Energy available for convection: the higher it is, the stronger thunderstorms can be.') },
  { id: 'cin', label: 'CIN (inhibition)', category: 'storms', unit: 'energy', variable: () => 'convective_inhibition', kind: 'atmosphere', palette: 'cin' },
  { id: 'lifted', label: L('Indice de soulèvement', 'Lifted index'), category: 'storms', unit: 'index', variable: () => 'lifted_index', kind: 'atmosphere', palette: 'lifted' },
  { id: 'pressure', label: L('Pression', 'Pressure'), category: 'pressure', unit: 'pressure', variable: () => 'pressure_msl', kind: 'atmosphere', particleVariable: wind, isolineInterval: 4, palette: 'pressure', description: L('Pression ramenée au niveau de la mer, avec isobares.', 'Pressure at mean sea level, with isobars.') },
  { id: 'geopotential', label: L('Géopotentiel', 'Geopotential height'), category: 'pressure', unit: 'length', variable: lvl('geopotential_height', '500hPa'), levels: ['500hPa', '850hPa', '700hPa', '300hPa', '250hPa', '200hPa'], kind: 'atmosphere', particleVariable: wind, isolineInterval: 40, palette: 'geopotential' },
  { id: 'pbl', label: L('Couche limite', 'Boundary layer'), category: 'pressure', unit: 'length', variable: () => 'boundary_layer_height', kind: 'atmosphere', palette: 'height' },
  { id: 'waves', label: L('Vagues', 'Waves'), category: 'sea', unit: 'waveHeight', variable: () => 'wave_height', kind: 'waves', particles: true, palette: 'waves', description: L('Hauteur significative des vagues et direction de propagation.', 'Significant wave height and direction of travel.') },
  { id: 'swell', label: L('Houle', 'Swell'), category: 'sea', unit: 'waveHeight', variable: () => 'swell_wave_height', kind: 'waves', particles: true, palette: 'waves' },
  { id: 'windwaves', label: L('Mer du vent', 'Wind sea'), category: 'sea', unit: 'waveHeight', variable: () => 'wind_wave_height', kind: 'waves', particles: true, palette: 'waves' },
  { id: 'waveperiod', label: L('Période des vagues', 'Wave period'), category: 'sea', unit: 'period', variable: () => 'wave_period', kind: 'waves', palette: 'period' },
  { id: 'currents', label: L('Courants', 'Currents'), category: 'sea', unit: 'speed', variable: () => 'ocean_u_current', kind: 'ocean', particles: true, palette: 'currents' },
  { id: 'sst', label: L('Température de la mer', 'Sea temperature'), category: 'sea', unit: 'temperature', variable: () => 'sea_surface_temperature', kind: 'ocean', palette: 'sst' },
  { id: 'pm25', label: L('Particules fines PM2,5', 'Fine particles PM2.5'), category: 'air', unit: 'concentration', variable: () => 'pm2_5', kind: 'air', palette: 'pm25' },
  { id: 'pm10', label: L('Particules PM10', 'Particles PM10'), category: 'air', unit: 'concentration', variable: () => 'pm10', kind: 'air', palette: 'pm10' },
  { id: 'ozone', label: 'Ozone O₃', category: 'air', unit: 'concentration', variable: () => 'ozone', kind: 'air', palette: 'ozone' },
  { id: 'no2', label: L('Dioxyde d’azote NO₂', 'Nitrogen dioxide NO₂'), category: 'air', unit: 'concentration', variable: () => 'nitrogen_dioxide', kind: 'air', palette: 'no2' },
  { id: 'so2', label: L('Dioxyde de soufre SO₂', 'Sulphur dioxide SO₂'), category: 'air', unit: 'concentration', variable: () => 'sulphur_dioxide', kind: 'air', palette: 'no2' },
  { id: 'co', label: L('Monoxyde de carbone', 'Carbon monoxide'), category: 'air', unit: 'concentration', variable: () => 'carbon_monoxide', kind: 'air', palette: 'co' },
  { id: 'dust', label: L('Poussières', 'Dust'), category: 'air', unit: 'concentration', variable: () => 'dust', kind: 'air', palette: 'dust' },
  { id: 'pollen_birch', label: L('Pollen de bouleau', 'Birch pollen'), category: 'air', unit: 'pollen', variable: () => 'birch_pollen', kind: 'air', palette: 'pollen' },
  { id: 'pollen_grass', label: L('Pollen de graminées', 'Grass pollen'), category: 'air', unit: 'pollen', variable: () => 'grass_pollen', kind: 'air', palette: 'pollen' },
  { id: 'pollen_ragweed', label: L('Pollen d’ambroisie', 'Ragweed pollen'), category: 'air', unit: 'pollen', variable: () => 'ragweed_pollen', kind: 'air', palette: 'pollen' },
  { id: 'precipprob', label: L('Probabilité de précipitations', 'Chance of precipitation'), category: 'probability', unit: 'percent', variable: () => 'precipitation_probability', kind: 'probability', palette: 'probability', description: L('Part des membres de l’ensemble qui prévoient des précipitations.', 'Share of the ensemble members that forecast precipitation.') }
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
  chart: L('Carte', 'Chart'),
  wind: L('Vent', 'Wind'),
  temperature: L('Température', 'Temperature'),
  precipitation: L('Pluie et neige', 'Rain and snow'),
  clouds: L('Nuages et ciel', 'Clouds and sky'),
  storms: L('Orages', 'Storms'),
  pressure: L('Pression', 'Pressure'),
  sea: L('Mer', 'Sea'),
  air: L('Qualité de l’air', 'Air quality'),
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
