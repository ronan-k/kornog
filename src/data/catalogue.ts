/**
 * Model catalogue: the single source of truth for what each weather model offers.
 *
 * Static facts (labels, grids, regions, API ids) live here. What a model can show right now
 * (its variables and valid times) comes from the run resolver at runtime, so availability
 * never drifts from the published data.
 */

import { L } from '../i18n';

export type ModelKind = 'atmosphere' | 'waves' | 'ocean' | 'air' | 'probability';

/** [west, south, east, north] in degrees. */
export type BBox = [number, number, number, number];

export interface ModelInfo {
  id: string;
  label: string;
  short: string;
  provider: string;
  kind: ModelKind;
  /**
   * Gridded `.om` domains on the open S3 bucket, in lookup order: a variable is read from the
   * first domain that provides it (GFS keeps surface fields on 0.13° and upper air on 0.25°).
   * The map layer loads a whole global field at once, so the lighter global grid comes first
   * where one exists: ECMWF's 9 km field takes over a minute to load in a browser.
   */
  domains: string[];
  /** Grid spacing as shown to the user. */
  resolution: string;
  /** Region covered, or null for global models. */
  region: BBox | null;
  regionLabel?: string;
  /** Model trained by machine learning rather than physics-based. */
  ai?: boolean;
  /** Identifier for the Open-Meteo forecast API (point forecasts and comparisons). */
  pointApi?: string;
  /** Default member of the model picker. */
  featured?: boolean;
}

export const MODELS: ModelInfo[] = [
  // Global, physics
  { id: 'ecmwf_ifs', label: 'ECMWF IFS HRES', short: 'ECMWF', provider: 'ECMWF', kind: 'atmosphere', domains: ['ecmwf_ifs025', 'ecmwf_ifs'], resolution: L('0,25° sur la carte, 9 km au point', '0.25° on the map, 9 km at the point'), region: null, pointApi: 'ecmwf_ifs', featured: true },
  { id: 'ecmwf_ifs025', label: L('ECMWF IFS 0,25°', 'ECMWF IFS 0.25°'), short: L('ECMWF 0,25°', 'ECMWF 0.25°'), provider: 'ECMWF', kind: 'atmosphere', domains: ['ecmwf_ifs025'], resolution: L('0,25° (~25 km)', '0.25° (~25 km)'), region: null, pointApi: 'ecmwf_ifs025', featured: true },
  { id: 'gfs', label: 'NOAA GFS', short: 'GFS', provider: 'NOAA / NCEP', kind: 'atmosphere', domains: ['ncep_gfs025', 'ncep_gfs013'], resolution: L('0,25° sur la carte, 13 km au point', '0.25° on the map, 13 km at the point'), region: null, pointApi: 'gfs_global', featured: true },
  { id: 'icon', label: 'DWD ICON', short: 'ICON', provider: 'DWD', kind: 'atmosphere', domains: ['dwd_icon'], resolution: L('0,125° (~13 km)', '0.125° (~13 km)'), region: null, pointApi: 'icon_global' },
  { id: 'arpege_world', label: L('Météo-France ARPEGE Monde', 'Météo-France ARPEGE World'), short: 'ARPEGE', provider: 'Météo-France', kind: 'atmosphere', domains: ['meteofrance_arpege_world025'], resolution: L('0,25° (~25 km)', '0.25° (~25 km)'), region: null, pointApi: 'meteofrance_arpege_world' },
  { id: 'ukmo_global', label: 'UK Met Office Global 10 km', short: 'UKMO', provider: 'UK Met Office', kind: 'atmosphere', domains: ['ukmo_global_deterministic_10km'], resolution: '10 km', region: null, pointApi: 'ukmo_global_deterministic_10km' },
  { id: 'gem_global', label: 'Canada GEM Global', short: 'GEM', provider: 'ECCC', kind: 'atmosphere', domains: ['cmc_gem_gdps_15km', 'cmc_gem_gdps_15km_upper_level'], resolution: '15 km', region: null, pointApi: 'gem_global' },
  { id: 'jma_gsm', label: 'JMA GSM', short: 'JMA', provider: 'JMA', kind: 'atmosphere', domains: ['jma_gsm'], resolution: L('0,5° (~55 km)', '0.5° (~55 km)'), region: null, pointApi: 'jma_gsm' },
  { id: 'cma_grapes', label: 'CMA GRAPES Global', short: 'GRAPES', provider: 'CMA', kind: 'atmosphere', domains: ['cma_grapes_global'], resolution: L('0,125° (~13 km)', '0.125° (~13 km)'), region: null, pointApi: 'cma_grapes_global' },
  // Global, AI
  { id: 'ecmwf_aifs', label: L('ECMWF AIFS (IA)', 'ECMWF AIFS (AI)'), short: 'AIFS', provider: 'ECMWF', kind: 'atmosphere', domains: ['ecmwf_aifs025_single'], resolution: L('0,25° (~25 km)', '0.25° (~25 km)'), region: null, ai: true, pointApi: 'ecmwf_aifs025_single', featured: true },
  { id: 'aigfs', label: L('NOAA AIGFS (IA)', 'NOAA AIGFS (AI)'), short: 'AIGFS', provider: 'NOAA / NCEP', kind: 'atmosphere', domains: ['ncep_aigfs025'], resolution: L('0,25° (~25 km)', '0.25° (~25 km)'), region: null, ai: true, pointApi: 'ncep_aigfs025' },
  // Regional
  { id: 'arpege_europe', label: 'Météo-France ARPEGE Europe', short: 'ARPEGE Europe', provider: 'Météo-France', kind: 'atmosphere', domains: ['meteofrance_arpege_europe'], resolution: L('0,1° (~11 km)', '0.1° (~11 km)'), region: [-32, 20, 42, 72], regionLabel: 'Europe', pointApi: 'meteofrance_arpege_europe' },
  { id: 'arome', label: 'Météo-France AROME France', short: 'AROME', provider: 'Météo-France', kind: 'atmosphere', domains: ['meteofrance_arome_france0025'], resolution: L('2,5 km', '2.5 km'), region: [-12, 37.5, 16, 55.4], regionLabel: 'France', pointApi: 'meteofrance_arome_france', featured: true },
  { id: 'arome_hd', label: 'Météo-France AROME HD', short: 'AROME HD', provider: 'Météo-France', kind: 'atmosphere', domains: ['meteofrance_arome_france_hd'], resolution: L('1,3 km', '1.3 km'), region: [-8, 38, 12, 53], regionLabel: 'France', pointApi: 'meteofrance_arome_france_hd' },
  { id: 'icon_eu', label: 'DWD ICON-EU', short: 'ICON-EU', provider: 'DWD', kind: 'atmosphere', domains: ['dwd_icon_eu'], resolution: '7 km', region: [-23.5, 29.5, 62.5, 70.5], regionLabel: 'Europe', pointApi: 'icon_eu' },
  { id: 'icon_d2', label: 'DWD ICON-D2', short: 'ICON-D2', provider: 'DWD', kind: 'atmosphere', domains: ['dwd_icon_d2'], resolution: '2 km', region: [-3.9, 43.2, 20.3, 58.1], regionLabel: L('Allemagne et voisins', 'Germany and neighbours'), pointApi: 'icon_d2' },
  { id: 'icon_ch1', label: 'MeteoSwiss ICON-CH1', short: 'ICON-CH1', provider: 'MeteoSwiss', kind: 'atmosphere', domains: ['meteoswiss_icon_ch1'], resolution: '1 km', region: [0.8, 42.6, 17.6, 50.4], regionLabel: L('Alpes', 'Alps'), pointApi: 'meteoswiss_icon_ch1' },
  { id: 'icon_ch2', label: 'MeteoSwiss ICON-CH2', short: 'ICON-CH2', provider: 'MeteoSwiss', kind: 'atmosphere', domains: ['meteoswiss_icon_ch2'], resolution: '2 km', region: [0.8, 42.6, 17.6, 50.4], regionLabel: L('Alpes', 'Alps'), pointApi: 'meteoswiss_icon_ch2' },
  { id: 'icon_2i', label: 'ItaliaMeteo ICON-2I', short: 'ICON-2I', provider: 'ItaliaMeteo ARPAE', kind: 'atmosphere', domains: ['italia_meteo_arpae_icon_2i'], resolution: L('2,2 km', '2.2 km'), region: [3, 33.5, 22, 48.5], regionLabel: L('Italie', 'Italy'), pointApi: 'italia_meteo_arpae_icon_2i' },
  { id: 'ukmo_uk', label: 'UK Met Office UK 2 km', short: 'UKMO UK', provider: 'UK Met Office', kind: 'atmosphere', domains: ['ukmo_uk_deterministic_2km'], resolution: '2 km', region: [-25, 44, 16, 63], regionLabel: L('Îles britanniques', 'British Isles'), pointApi: 'ukmo_uk_deterministic_2km' },
  { id: 'knmi_europe', label: 'KNMI Harmonie Europe', short: 'Harmonie EU', provider: 'KNMI', kind: 'atmosphere', domains: ['knmi_harmonie_arome_europe'], resolution: L('5,5 km', '5.5 km'), region: [-25, 37, 39, 70], regionLabel: 'Europe', pointApi: 'knmi_harmonie_arome_europe' },
  { id: 'dmi', label: 'DMI Harmonie Europe', short: 'DMI', provider: 'DMI', kind: 'atmosphere', domains: ['dmi_harmonie_arome_europe'], resolution: '2 km', region: [-26, 42, 47, 74], regionLabel: L('Europe du Nord', 'Northern Europe'), pointApi: 'dmi_harmonie_arome_europe' },
  { id: 'chmi', label: L('CHMI ALADIN Europe centrale', 'CHMI ALADIN Central Europe'), short: 'ALADIN', provider: 'CHMI', kind: 'atmosphere', domains: ['chmi_aladin_central_europe_2km'], resolution: L('2,3 km', '2.3 km'), region: [2, 41, 30, 56], regionLabel: L('Europe centrale', 'Central Europe') },
  { id: 'claef', label: L('GeoSphere C-LAEF Autriche', 'GeoSphere C-LAEF Austria'), short: 'C-LAEF', provider: 'GeoSphere Austria', kind: 'atmosphere', domains: ['geosphere_claef_austria'], resolution: L('1,4 km', '1.4 km'), region: [5, 43, 22, 51], regionLabel: L('Autriche et Alpes', 'Austria and Alps') },
  { id: 'metno_nordic', label: 'MET Norway Nordic', short: 'MET Nordic', provider: 'MET Norway', kind: 'atmosphere', domains: ['metno_nordic_pp'], resolution: '1 km', region: [-5, 52, 37, 73], regionLabel: L('Scandinavie', 'Scandinavia'), pointApi: 'metno_nordic' },
  { id: 'hrrr', label: 'NOAA HRRR', short: 'HRRR', provider: 'NOAA / NCEP', kind: 'atmosphere', domains: ['ncep_hrrr_conus'], resolution: '3 km', region: [-134, 21, -60, 53], regionLabel: L('États-Unis', 'United States'), pointApi: 'gfs_hrrr' },
  { id: 'nbm', label: 'NOAA NBM', short: 'NBM', provider: 'NOAA / NCEP', kind: 'atmosphere', domains: ['ncep_nbm_conus'], resolution: L('2,5 km', '2.5 km'), region: [-134, 21, -60, 53], regionLabel: L('États-Unis', 'United States'), pointApi: 'ncep_nbm_conus' },
  { id: 'rrfs', label: 'NOAA RRFS', short: 'RRFS', provider: 'NOAA / NCEP', kind: 'atmosphere', domains: ['ncep_rrfs_north_america'], resolution: '3 km', region: [-170, 10, -50, 75], regionLabel: L('Amérique du Nord', 'North America') },
  { id: 'gem_hrdps', label: 'Canada GEM HRDPS', short: 'HRDPS', provider: 'ECCC', kind: 'atmosphere', domains: ['cmc_gem_hrdps'], resolution: L('2,5 km', '2.5 km'), region: [-152, 27, -40, 70], regionLabel: 'Canada', pointApi: 'gem_hrdps_continental' },
  { id: 'jma_msm', label: 'JMA MSM', short: 'MSM', provider: 'JMA', kind: 'atmosphere', domains: ['jma_msm', 'jma_msm_upper_level'], resolution: '5 km', region: [120, 22.4, 150, 47.6], regionLabel: L('Japon', 'Japan'), pointApi: 'jma_msm' },
  // Waves
  { id: 'ecmwf_wam', label: 'ECMWF WAM', short: 'WAM', provider: 'ECMWF', kind: 'waves', domains: ['ecmwf_wam025', 'ecmwf_wam'], resolution: L('0,25°', '0.25°'), region: null, featured: true },
  { id: 'gfs_wave', label: 'NOAA GFS Wave', short: 'GFS Wave', provider: 'NOAA / NCEP', kind: 'waves', domains: ['ncep_gfswave016', 'ncep_gfswave025'], resolution: L('0,16°', '0.16°'), region: null },
  { id: 'mf_wave', label: 'Météo-France MFWAM', short: 'MFWAM', provider: 'Météo-France', kind: 'waves', domains: ['meteofrance_wave'], resolution: L('0,08° (~9 km)', '0.08° (~9 km)'), region: null },
  { id: 'dwd_gwam', label: 'DWD GWAM', short: 'GWAM', provider: 'DWD', kind: 'waves', domains: ['dwd_gwam'], resolution: L('0,25°', '0.25°'), region: null },
  { id: 'dwd_ewam', label: 'DWD EWAM', short: 'EWAM', provider: 'DWD', kind: 'waves', domains: ['dwd_ewam'], resolution: L('0,1°', '0.1°'), region: [-10.5, 30, 42, 66], regionLabel: 'Europe' },
  // Ocean
  { id: 'mf_currents', label: L('Météo-France courants', 'Météo-France currents'), short: L('Courants MF', 'MF currents'), provider: 'Météo-France / Copernicus', kind: 'ocean', domains: ['meteofrance_currents'], resolution: L('0,08°', '0.08°'), region: null, featured: true },
  { id: 'mf_sst', label: L('Météo-France température de la mer', 'Météo-France sea temperature'), short: 'SST MF', provider: 'Météo-France / Copernicus', kind: 'ocean', domains: ['meteofrance_sea_surface_temperature'], resolution: L('0,08°', '0.08°'), region: null },
  // Air quality
  { id: 'cams_europe', label: 'CAMS Europe', short: 'CAMS Europe', provider: 'Copernicus / ECMWF', kind: 'air', domains: ['cams_europe'], resolution: L('0,1° (~11 km)', '0.1° (~11 km)'), region: [-25, 30, 45, 72], regionLabel: 'Europe', featured: true },
  { id: 'cams_global', label: 'CAMS Global', short: 'CAMS', provider: 'Copernicus / ECMWF', kind: 'air', domains: ['cams_global'], resolution: L('0,4° (~45 km)', '0.4° (~45 km)'), region: null },
  // Ensemble probabilities
  { id: 'ecmwf_ens', label: L('ECMWF ENS (51 membres)', 'ECMWF ENS (51 members)'), short: 'ECMWF ENS', provider: 'ECMWF', kind: 'probability', domains: ['ecmwf_ifs025_ensemble'], resolution: L('0,25°', '0.25°'), region: null, featured: true },
  { id: 'aifs_ens', label: L('ECMWF AIFS ENS (IA)', 'ECMWF AIFS ENS (AI)'), short: 'AIFS ENS', provider: 'ECMWF', kind: 'probability', domains: ['ecmwf_aifs025_ensemble'], resolution: L('0,25°', '0.25°'), region: null, ai: true },
  { id: 'gefs', label: L('NOAA GEFS (31 membres)', 'NOAA GEFS (31 members)'), short: 'GEFS', provider: 'NOAA / NCEP', kind: 'probability', domains: ['ncep_gefs025', 'ncep_gefs05'], resolution: L('0,25°', '0.25°'), region: null },
  { id: 'geps', label: 'Canada GEPS', short: 'GEPS', provider: 'ECCC', kind: 'probability', domains: ['cmc_gem_geps'], resolution: L('0,5°', '0.5°'), region: null },
  { id: 'ukmo_ens', label: 'UK Met Office MOGREPS-G', short: 'MOGREPS-G', provider: 'UK Met Office', kind: 'probability', domains: ['ukmo_global_ensemble_20km'], resolution: '20 km', region: null },
  { id: 'icon_ch2_ens', label: 'MeteoSwiss ICON-CH2-EPS', short: 'ICON-CH2-EPS', provider: 'MeteoSwiss', kind: 'probability', domains: ['meteoswiss_icon_ch2_ensemble'], resolution: '2 km', region: [0.8, 42.6, 17.6, 50.4], regionLabel: L('Alpes', 'Alps') }
];

export const MODEL_BY_ID = new Map(MODELS.map((m) => [m.id, m]));

export function getModel(id: string): ModelInfo | undefined {
  return MODEL_BY_ID.get(id);
}

export const KIND_LABELS: Record<ModelKind, string> = {
  atmosphere: L('Atmosphère', 'Atmosphere'),
  waves: L('Vagues', 'Waves'),
  ocean: L('Océan', 'Ocean'),
  air: L('Qualité de l’air', 'Air quality'),
  probability: L('Ensembles (probabilités)', 'Ensembles (probabilities)')
};

/** Default model per kind, used when a layer needs another kind of model than the current one. */
export const DEFAULT_MODEL_BY_KIND: Record<ModelKind, string> = {
  atmosphere: 'ecmwf_ifs',
  // Finer near the coast than WAM, and the total sea, the swell and the wind sea apart
  waves: 'mf_wave',
  ocean: 'mf_currents',
  air: 'cams_europe',
  probability: 'ecmwf_ens'
};

/** Global model that takes over past the end of the chosen one: the default, unless another reaches further. */
export const REFERENCE_MODEL_BY_KIND: Record<ModelKind, string> = { ...DEFAULT_MODEL_BY_KIND, waves: 'ecmwf_wam' };

/** Models that do not publish a layer of their own kind, and the one to take instead. */
const NOT_SERVED: Record<string, { by: string; use: string }> = {
  sst: { by: 'mf_currents', use: 'mf_sst' },
  currents: { by: 'mf_sst', use: 'mf_currents' },
  swell: { by: 'ecmwf_wam', use: 'mf_wave' },
  windwaves: { by: 'ecmwf_wam', use: 'mf_wave' }
};

/** The model to show a layer with, given the one held for its kind. */
export function servingModel(layer: string, model: string): string {
  const n = NOT_SERVED[layer];
  return n && n.by === model ? n.use : model;
}

export function bboxContains(b: BBox, lon: number, lat: number): boolean {
  return lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3];
}

/** True when the model covers the given point (global models always do). */
export function modelCovers(model: ModelInfo, lon: number, lat: number): boolean {
  return model.region === null || bboxContains(model.region, lon, lat);
}

/**
 * Point-forecast models offered in the comparison and meteogram tabs. ICON lives here even though
 * its maps may be unavailable, because the forecast API serves it everywhere.
 */
export interface PointModel {
  api: string;
  label: string;
  /** Domain whose static meta.json carries the current run, for the run label. */
  runDomain?: string;
  region: BBox | null;
  ai?: boolean;
  /** Approximate horizon in days, for the request length. */
  days: number;
}

export const POINT_MODELS: PointModel[] = [
  { api: 'ecmwf_ifs', label: 'ECMWF 9 km', runDomain: 'ecmwf_ifs', region: null, days: 15 },
  { api: 'ecmwf_aifs025_single', label: L('ECMWF AIFS (IA)', 'ECMWF AIFS (AI)'), runDomain: 'ecmwf_aifs025_single', region: null, ai: true, days: 15 },
  { api: 'gfs_global', label: 'GFS', runDomain: 'ncep_gfs013', region: null, days: 16 },
  { api: 'ncep_aigfs025', label: L('AIGFS (IA)', 'AIGFS (AI)'), runDomain: 'ncep_aigfs025', region: null, ai: true, days: 16 },
  { api: 'icon_seamless', label: 'ICON', runDomain: 'dwd_icon', region: null, days: 7 },
  { api: 'meteofrance_seamless', label: 'Météo-France (AROME/ARPEGE)', runDomain: 'meteofrance_arpege_world025', region: null, days: 4 },
  { api: 'ukmo_seamless', label: 'UK Met Office', runDomain: 'ukmo_global_deterministic_10km', region: null, days: 7 },
  { api: 'gem_seamless', label: 'GEM (Canada)', runDomain: 'cmc_gem_gdps_15km', region: null, days: 10 },
  { api: 'jma_seamless', label: 'JMA', runDomain: 'jma_gsm', region: null, days: 11 },
  { api: 'knmi_harmonie_arome_europe', label: 'KNMI Harmonie', runDomain: 'knmi_harmonie_arome_europe', region: [-25, 37, 39, 70], days: 3 },
  { api: 'meteoswiss_icon_ch2', label: 'MeteoSwiss ICON-CH2', runDomain: 'meteoswiss_icon_ch2', region: [0.8, 42.6, 17.6, 50.4], days: 5 },
  { api: 'cma_grapes_global', label: 'CMA GRAPES', runDomain: 'cma_grapes_global', region: null, days: 10 }
];

/** Default selection in the comparison tab: the 6 most informative global models. */
export const DEFAULT_COMPARE = ['ecmwf_ifs', 'ecmwf_aifs025_single', 'gfs_global', 'icon_seamless', 'meteofrance_seamless', 'ukmo_seamless'];

export interface EnsembleModel {
  api: string;
  label: string;
  members: number;
  days: number;
  ai?: boolean;
}

/** Ensembles available from the Open-Meteo ensemble API, for plumes and probabilities. */
export const ENSEMBLE_MODELS: EnsembleModel[] = [
  { api: 'ecmwf_ifs025', label: 'ECMWF ENS', members: 51, days: 15 },
  { api: 'ecmwf_aifs025', label: L('ECMWF AIFS ENS (IA)', 'ECMWF AIFS ENS (AI)'), members: 51, days: 15, ai: true },
  { api: 'gfs_seamless', label: 'NOAA GEFS', members: 31, days: 16 },
  { api: 'icon_seamless', label: 'DWD ICON-EPS', members: 40, days: 7 },
  { api: 'gem_global', label: 'Canada GEPS', members: 21, days: 16 },
  { api: 'ukmo_global_ensemble_20km', label: 'UK MOGREPS-G', members: 18, days: 8 }
];

/* ---------------------------------------------------------------- display order */

/**
 * Météo-France first: Kornog is a French app for sailors on French coasts, where AROME and ARPEGE
 * are the reference. AROME (finest grid) leads, then ARPEGE Europe, then ARPEGE World. Only the
 * display order changes: defaults (featured models, DEFAULT_MODEL_BY_KIND) are set explicitly.
 */
export const METEO_FRANCE_FIRST = ['arome', 'arome_hd', 'arpege_europe', 'arpege_world'] as const;

/** Point-forecast and sounding API ids in the same spirit (the seamless blend is AROME + ARPEGE). */
export const METEO_FRANCE_FIRST_API = ['meteofrance_seamless', 'meteofrance_arome_france_hd', 'meteofrance_arome_france', 'meteofrance_arpege_europe', 'meteofrance_arpege_world'] as const;

/** Stable sort that moves the listed ids to the front, in the listed order; others keep their order. */
export function frenchFirst<T>(list: readonly T[], idOf: (item: T) => string, order: readonly string[] = METEO_FRANCE_FIRST): T[] {
  const rank = (item: T) => {
    const i = order.indexOf(idOf(item));
    return i === -1 ? order.length : i;
  };
  return list.map((item, i) => ({ item, i, r: rank(item) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.item);
}

export function isMeteoFranceFirst(id: string): boolean {
  return (METEO_FRANCE_FIRST as readonly string[]).includes(id);
}

export interface ModelGroup {
  title: string;
  models: ModelInfo[];
}

/**
 * Groups of the model picker, in display order. AROME and ARPEGE get their own first group so a
 * regional model is never pushed below the global ones; they are removed from the other groups.
 * Empty groups are dropped.
 */
export function pickerGroups(models: readonly ModelInfo[], covers: (m: ModelInfo) => boolean): ModelGroup[] {
  const french = frenchFirst(models.filter((m) => isMeteoFranceFirst(m.id)), (m) => m.id);
  const rest = models.filter((m) => !isMeteoFranceFirst(m.id));
  const groups: ModelGroup[] = [
    { title: 'Météo-France', models: french },
    { title: L('Modèles mondiaux', 'Global models'), models: rest.filter((m) => !m.region && !m.ai) },
    { title: L('Modèles d’intelligence artificielle', 'Artificial intelligence models'), models: rest.filter((m) => !m.region && m.ai) },
    { title: L('Modèles régionaux sur cette zone', 'Regional models for this area'), models: rest.filter((m) => m.region && covers(m)) },
    { title: L('Modèles régionaux ailleurs', 'Regional models elsewhere'), models: rest.filter((m) => m.region && !covers(m)) }
  ];
  return groups.filter((g) => g.models.length);
}
