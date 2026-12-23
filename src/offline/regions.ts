/**
 * Offline regions, pure core: what a region is, which tiles and forecast steps it needs, how big
 * it will be and in which state it is. No DOM, network or storage access here.
 */

/** Cache name prefix and metadata header names, written identically in public/sw.js. */
export const OFFLINE_CACHE_PREFIX = 'kornog-offline-';
export const META_SIZE_HEADER = 'X-Kornog-File-Size';
export const META_MODIFIED_HEADER = 'X-Kornog-Last-Modified';

const KB = 1_000;
const MB = 1_000_000;

export const REGION_LIMITS = {
  /** Basemap: OpenFreeMap's published limits for offline downloads. */
  maxTiles: 3_000,
  maxZoom: 14,
  maxParallelBasemapRequests: 4,
  maxBasemapBytes: 50 * MB,
  naturalEarthMaxZoom: 6,
  glyphRanges: ['0-255', '256-511', '8192-8447'],
  /** Largest area saved as one region, in degrees. */
  maxWidthDeg: 8,
  maxHeightDeg: 6,
  /** Budgets. */
  maxWeatherBytes: 150 * MB,
  maxPlaces: 12,
  maxAllRegionsBytes: 500 * MB,
  maxFreeQuotaShare: 0.8,
  /** Size estimate: average tile bytes up to each zoom, style assets, block overhead, one place. */
  tileBytesByZoom: [
    { upTo: 8, bytes: 90 * KB },
    { upTo: 10, bytes: 45 * KB },
    { upTo: 14, bytes: 15 * KB }
  ],
  styleAssetBytes: 1.5 * MB,
  weatherBlockFactor: 1.5,
  weatherStepOverheadBytes: 512 * KB,
  placeBytes: 120 * KB,
  /** Average Natural Earth raster tile (PNG), sampled on the live service. */
  rasterTileBytes: 100 * KB
} as const;

/**
 * What the basemap needs besides vector tiles. The sprite and glyph addresses, the TileJSON and the
 * raster tile template are read from the styles themselves at download time, because OpenFreeMap
 * versions some of those paths.
 */
export const BASEMAP_ASSETS = {
  styleUrls: ['https://tiles.openfreemap.org/styles/positron', 'https://tiles.openfreemap.org/styles/dark'],
  /** Appended to a style's `sprite` address: sheets at 1x and 2x. */
  spriteSuffixes: ['.json', '.png', '@2x.json', '@2x.png'],
  /** Font stacks of the two styles; the ranges are REGION_LIMITS.glyphRanges. */
  fontStacks: ['Noto Sans Regular', 'Noto Sans Bold', 'Noto Sans Italic']
} as const;

/** [west, south, east, north] in degrees. */
export type RegionBBox = [number, number, number, number];
export type WindowHours = 24 | 48;
/** Map layer ids a region can hold. */
export type RegionLayer = 'wind' | 'gust' | 'waves';
export type SourceKind = 'atmosphere' | 'waves';

/** Raw variables the reader fetches from a file for each layer. */
export const RAW_VARIABLES: Readonly<Record<RegionLayer, number>> = { wind: 2, gust: 1, waves: 2 };

/** A published run as stored in a manifest (dates as ISO strings). */
export interface RunDescription {
  reference: string;
  validTimes: string[];
  variables: string[];
  completed: boolean;
}

/** One `.om` file of a region. */
export interface FileRecord {
  url: string;
  /** Valid time (ISO). */
  time: string;
  /** Reference time of the producing run (ISO). */
  run: string;
  /** Variables whose blocks are stored; empty while the step is not downloaded. */
  variables: string[];
}

export interface SourceRecord {
  kind: SourceKind;
  modelId: string;
  domain: string;
  latest: RunDescription;
  /** Earlier run that extends the horizon, when used. */
  extension?: RunDescription;
  files: FileRecord[];
}

export interface PlaceRecord {
  name: string;
  lat: number;
  lon: number;
  /** Request URLs pinned for this place. */
  urls: string[];
}

/** What is needed to pin the basemap style to the region. */
export interface BasemapRecord {
  tileTemplate: string;
  maxZoom: number;
  rasterMaxZoom: number;
  attribution: string;
}

/** Set when the region follows a route instead of filling its box: see route-pack.ts. */
export interface RouteRecord {
  track: { lat: number; lon: number }[];
  /** The forecast requests of its plan, pinned with it. */
  answers: { url: string; cost: number }[];
}

export interface PartProgress {
  bytes: number;
  done: number;
  total: number;
}

export interface RegionManifest {
  /** Letters, digits, "-" and "_" only: it is part of the cache name. */
  id: string;
  name: string;
  bbox: RegionBBox;
  /** Epoch milliseconds. */
  createdAt: number;
  /** Download time, epoch milliseconds. */
  savedAt: number;
  windowHours: WindowHours;
  layers: RegionLayer[];
  /** Absent until the TileJSON has been read. */
  basemap?: BasemapRecord;
  sources: SourceRecord[];
  /** Sources of an update in progress; `sources` stays readable until it completes. */
  nextSources?: SourceRecord[];
  places: PlaceRecord[];
  route?: RouteRecord;
  progress: { basemap: PartProgress; weather: PartProgress; points: PartProgress };
  /** Items that could not be stored. */
  missing: string[];
  /** The download ran to its end. */
  complete: boolean;
  /** Set by the store when the browser removed the cache. */
  erased: boolean;
  /** Answer of the persistent storage request. */
  persisted: boolean;
  /** Why the last download stopped early. */
  stopReason?: string;
  /** Present while an update is unfinished: when it began and the weather bytes it has stored. */
  update?: { startedAt: number; weatherBytes: number };
  /** Forecast requests kept before an unfinished update: readable until it succeeds. */
  previousUrls?: string[];
}

export const regionCacheName = (id: string): string => `${OFFLINE_CACHE_PREFIX}${id}`;

/** The forecast requests a region may hold an answer to, those of its present list first. */
export const forecastUrls = ({ route, places, previousUrls = [] }: Pick<RegionManifest, 'route' | 'places' | 'previousUrls'>): string[] => [
  ...new Set([...(route?.answers ?? []).map((a) => a.url), ...places.flatMap((p) => p.urls), ...previousUrls])
];

/* Tiles */

export interface Tile {
  z: number;
  x: number;
  y: number;
}

interface TileRange {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

function tileRange([west, south, east, north]: RegionBBox, z: number): TileRange {
  const n = 2 ** z;
  const clamp = (v: number) => Math.min(n - 1, Math.max(0, Math.floor(v)));
  const x = (lon: number) => clamp(((lon + 180) / 360) * n);
  const y = (lat: number) => clamp(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n);
  return { x0: x(west), x1: x(east), y0: y(north), y1: y(south) };
}

export function tileCount(bbox: RegionBBox, z: number): number {
  const r = tileRange(bbox, z);
  return (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
}

export function tilesAtZoom(bbox: RegionBBox, z: number): Tile[] {
  const r = tileRange(bbox, z);
  const tiles: Tile[] = [];
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) tiles.push({ z, x, y });
  return tiles;
}

/** Every tile of the bbox from zoom 0 to `maxZoom`, lowest zoom first. */
export function regionTiles(bbox: RegionBBox, maxZoom: number = zoomCeiling(bbox)): Tile[] {
  const tiles: Tile[] = [];
  for (let z = 0; z <= maxZoom; z++) for (const t of tilesAtZoom(bbox, z)) tiles.push(t);
  return tiles;
}

/** Highest zoom, at most 14, whose cumulative tile count from zoom 0 stays within the limit. */
export function zoomCeiling(bbox: RegionBBox): number {
  let total = 0;
  let ceiling = 0;
  for (let z = 0; z <= REGION_LIMITS.maxZoom; z++) {
    total += tileCount(bbox, z);
    if (total > REGION_LIMITS.maxTiles) break;
    ceiling = z;
  }
  return ceiling;
}

/*
 * Natural Earth raster tiles count against the tile limit as well (the conservative reading of
 * OpenFreeMap's offline limit) and are part of the size estimate. The functions above stay
 * vector only; the three below add the raster tiles.
 */

/** The same average sizes, for a list of tiles. */
export function estimateTilesBytes(tiles: readonly Tile[]): number {
  return tiles.reduce((n, { z }) => n + (REGION_LIMITS.tileBytesByZoom.find((b) => z <= b.upTo)?.bytes ?? 0), REGION_LIMITS.styleAssetBytes);
}

export function rasterTiles(bbox: RegionBBox, maxZoom: number = basemapZoomCeiling(bbox)): Tile[] {
  return regionTiles(bbox, Math.min(REGION_LIMITS.naturalEarthMaxZoom, maxZoom));
}

/** Highest vector zoom whose vector and raster tiles together stay within the limit. */
export function basemapZoomCeiling(bbox: RegionBBox): number {
  let ceiling = zoomCeiling(bbox);
  while (ceiling > 0 && regionTiles(bbox, ceiling).length + regionTiles(bbox, Math.min(REGION_LIMITS.naturalEarthMaxZoom, ceiling)).length > REGION_LIMITS.maxTiles) ceiling--;
  return ceiling;
}

export function estimateRasterBytes(bbox: RegionBBox, maxZoom: number = basemapZoomCeiling(bbox)): number {
  return rasterTiles(bbox, maxZoom).length * REGION_LIMITS.rasterTileBytes;
}

export type BBoxRefusal = 'invalid' | 'antimeridian' | 'too-wide' | 'too-tall';

/** Why this area cannot be saved as one region, or null when it can. */
export function validateBBox([west, south, east, north]: RegionBBox): BBoxRefusal | null {
  if (![west, south, east, north].every(Number.isFinite) || south >= north || south < -90 || north > 90 || west === east) return 'invalid';
  // A map view across the antimeridian reports either west > east or a longitude beyond ±180
  if (west > east || west < -180 || east > 180) return 'antimeridian';
  const EPS = 1e-9;
  if (east - west > REGION_LIMITS.maxWidthDeg + EPS) return 'too-wide';
  if (north - south > REGION_LIMITS.maxHeightDeg + EPS) return 'too-tall';
  return null;
}

/* Steps */

export interface StepSelection<T> {
  steps: T[];
  /** Last step of the run when it ends before the window does, else null. */
  shortenedEnd: Date | null;
}

/** Steps from the one before `now` to `now + windowHours`; `steps` must be in time order. */
export function selectSteps<T extends { time: Date }>(steps: readonly T[], now: Date, windowHours: WindowHours): StepSelection<T> {
  if (steps.length === 0) return { steps: [], shortenedEnd: null };
  const end = now.getTime() + windowHours * 3_600_000;
  let first = 0;
  while (first + 1 < steps.length && steps[first + 1].time.getTime() <= now.getTime()) first++;
  const last = steps[steps.length - 1].time;
  return {
    steps: steps.slice(first).filter((s) => s.time.getTime() <= end),
    shortenedEnd: last.getTime() < end ? last : null
  };
}

/* Estimates and budgets */

export function rawVariableCount(layers: readonly RegionLayer[], kind: SourceKind): number {
  return layers.filter((l) => (l === 'waves') === (kind === 'waves')).reduce((n, l) => n + RAW_VARIABLES[l], 0);
}

export function estimateBasemapBytes(bbox: RegionBBox, maxZoom: number = zoomCeiling(bbox)): number {
  let total: number = REGION_LIMITS.styleAssetBytes;
  for (let z = 0; z <= maxZoom; z++) {
    const band = REGION_LIMITS.tileBytesByZoom.find((b) => z <= b.upTo);
    total += tileCount(bbox, z) * (band?.bytes ?? 0);
  }
  return total;
}

export interface WeatherSourceSize {
  /** Length of one file of the run. */
  fileBytes: number;
  /** Number of variables the run publishes. */
  variableCount: number;
  /** Raw variables read from each file. */
  rawVariables: number;
  steps: number;
}

export function estimateStepBytes({ fileBytes, variableCount, rawVariables }: Omit<WeatherSourceSize, 'steps'>): number {
  if (rawVariables <= 0) return 0;
  const bytes = (fileBytes / Math.max(1, variableCount)) * rawVariables * REGION_LIMITS.weatherBlockFactor + REGION_LIMITS.weatherStepOverheadBytes;
  return Math.min(fileBytes, bytes);
}

export function estimateWeatherBytes(source: WeatherSourceSize): number {
  return estimateStepBytes(source) * source.steps;
}

export function estimatePointsBytes(places: number): number {
  return places * REGION_LIMITS.placeBytes;
}

export interface SizeEstimate {
  basemap: number;
  weather: number;
  points: number;
  total: number;
}

export function estimateRegion(input: { bbox: RegionBBox; sources: readonly WeatherSourceSize[]; places: number }): SizeEstimate {
  const basemap = estimateBasemapBytes(input.bbox);
  const weather = input.sources.reduce((n, s) => n + estimateWeatherBytes(s), 0);
  const points = estimatePointsBytes(input.places);
  return { basemap, weather, points, total: basemap + weather + points };
}

export type BudgetRefusal = 'basemap-budget' | 'weather-budget' | 'places-budget' | 'regions-budget' | 'storage-quota';

export interface BudgetInput {
  estimate: SizeEstimate;
  places?: number;
  /** Bytes held by the other regions. */
  otherRegionsBytes: number;
  /** Answer of navigator.storage.estimate(), when the browser gives one. */
  storage?: { quota?: number; usage?: number };
}

/** The first budget the download would cross, or null. */
export function checkBudgets({ estimate, places = 0, otherRegionsBytes, storage }: BudgetInput): BudgetRefusal | null {
  if (estimate.basemap > REGION_LIMITS.maxBasemapBytes) return 'basemap-budget';
  if (estimate.weather > REGION_LIMITS.maxWeatherBytes) return 'weather-budget';
  if (places > REGION_LIMITS.maxPlaces) return 'places-budget';
  if (otherRegionsBytes + estimate.total > REGION_LIMITS.maxAllRegionsBytes) return 'regions-budget';
  if (storage?.quota !== undefined && storage.usage !== undefined) {
    if (estimate.total > REGION_LIMITS.maxFreeQuotaShare * Math.max(0, storage.quota - storage.usage)) return 'storage-quota';
  }
  return null;
}

/* State */

export type RegionState = 'complete' | 'incomplete' | 'expired' | 'erased';

export function regionBytes({ progress }: RegionManifest): number {
  return progress.basemap.bytes + progress.weather.bytes + progress.points.bytes;
}

/** Latest downloaded step (epoch ms), or null when no step is stored. */
export function forecastEnd(manifest: RegionManifest): number | null {
  let end: number | null = null;
  for (const source of manifest.sources) {
    for (const file of source.files) {
      if (file.variables.length === 0) continue;
      const t = Date.parse(file.time);
      if (end === null || t > end) end = t;
    }
  }
  return end;
}

export function regionState(manifest: RegionManifest, now: Date): RegionState {
  if (manifest.erased) return 'erased';
  if (!manifest.complete || manifest.missing.length > 0) return 'incomplete';
  const end = forecastEnd(manifest);
  return end !== null && end < now.getTime() ? 'expired' : 'complete';
}
