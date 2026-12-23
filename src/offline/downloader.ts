/**
 * Region downloader. `plan` sizes a region and says why it cannot be saved, `start` fills the
 * region cache: basemap first, then the weather step by step in time order with wind first, then
 * the point forecasts, so that an interrupted download is as useful as possible. Everything already
 * stored is skipped, which makes resuming a second run of the same plan. One download at a time.
 */
import { L } from '../i18n';
import type { Resolution } from '../data/availability';
import { getModel, type ModelInfo } from '../data/catalogue';
import { estimateCost, UpstreamError, type PointClient } from '../data/point-client';
import { describeRun, omFileUrl, S3_BASE } from '../data/runs';
import { withTimeout } from '../data/timeout';
import { forecastWindUrl, WIND_DAYS, WIND_VARIABLES } from '../data/wind-request';
import { markStore } from '../layers/marks/store';
import { LAYER_BY_ID } from '../layers/registry';
import { marineUrl } from '../panels/marine';
import { forecastRestUrl, REST_VARIABLES } from '../panels/meteogram';
import { haversine } from '../tools/geo';
import { blockCacheUrl, type Capture } from './pinned-blocks';
import { SAVED_AT_HEADER, type pin } from './pinned-responses';
import { KEPT_ROUTES, routeBox, routeKey, routePlaces, routeTiles, type Answer } from './route-pack';
import {
  BASEMAP_ASSETS,
  META_MODIFIED_HEADER,
  META_SIZE_HEADER,
  REGION_LIMITS,
  basemapZoomCeiling,
  checkBudgets,
  estimateBasemapBytes,
  estimatePointsBytes,
  estimateRasterBytes,
  estimateStepBytes,
  estimateTilesBytes,
  rasterTiles,
  rawVariableCount,
  forecastUrls,
  regionBytes,
  regionCacheName,
  regionTiles,
  selectSteps,
  validateBBox,
  type BBoxRefusal,
  type BudgetRefusal,
  type FileRecord,
  type PlaceRecord,
  type RegionBBox,
  type RegionLayer,
  type RegionManifest,
  type SizeEstimate,
  type SourceKind,
  type SourceRecord,
  type Tile,
  type WindowHours
} from './regions';
import type { RegionStore } from './store';
import type { VisibilitySource } from './wake-lock';

export type RefusalReason = BBoxRefusal | BudgetRefusal | 'unsupported' | 'offline' | 'network' | 'model-unavailable' | 'busy' | 'unknown-region';
export type StopReason = 'cancelled' | 'basemap-budget' | 'weather-budget' | 'regions-budget' | 'storage-full' | 'network' | 'missing-items' | 'error';

/** The wording of every refusal and stop, for the interface. */
export const OFFLINE_REASONS: Readonly<Record<RefusalReason | StopReason, string>> = {
  invalid: L('Cette zone n’est pas valide.', 'This area is not valid.'),
  antimeridian: L('Une zone à cheval sur l’antiméridien ne peut pas être enregistrée.', 'An area across the antimeridian cannot be saved.'),
  'too-wide': L('Zone trop large : zoomez davantage.', 'Area too wide: zoom in further.'),
  'too-tall': L('Zone trop haute : zoomez davantage.', 'Area too tall: zoom in further.'),
  'basemap-budget': L('La carte de cette zone dépasse la limite par région : zoomez davantage.', 'The map of this area is over the limit per area: zoom in further.'),
  'weather-budget': L('La météo dépasse la limite par région : réduisez la durée ou les couches, ou changez de modèle.', 'The weather is over the limit per area: choose a shorter duration or fewer layers, or change model.'),
  'places-budget': L('Trop de lieux pour une seule région.', 'Too many places for one area.'),
  'regions-budget': L('La limite de stockage des zones hors ligne est atteinte : supprimez une région.', 'The storage limit for offline areas is reached: delete an area.'),
  'storage-quota': L('Pas assez d’espace libre sur cet appareil.', 'Not enough free space on this device.'),
  'storage-full': L('Le stockage de l’appareil est plein.', 'The device’s storage is full.'),
  unsupported: L('Ce navigateur ne permet pas d’enregistrer des zones hors ligne.', 'This browser cannot save offline areas.'),
  offline: L('Connexion nécessaire pour télécharger.', 'A connection is needed to download.'),
  network: L('Connexion impossible : réessayez.', 'Cannot connect: try again.'),
  'model-unavailable': L('Le modèle choisi ne fournit pas ces données pour le moment.', 'The chosen model does not provide this data at the moment.'),
  busy: L('Un téléchargement est déjà en cours.', 'A download is already running.'),
  'unknown-region': L('Cette région n’existe plus.', 'This area no longer exists.'),
  cancelled: L('Téléchargement annulé.', 'Download cancelled.'),
  'missing-items': L('Certains éléments n’ont pas pu être téléchargés.', 'Some items could not be downloaded.'),
  error: L('Le téléchargement a échoué.', 'The download failed.')
};

export interface PlaceCandidate {
  name: string;
  lat: number;
  lon: number;
}

export interface PlanRequest {
  name: string;
  bbox: RegionBBox;
  windowHours: WindowHours;
  /** Wind is always included. */
  layers: readonly RegionLayer[];
  atmosphereModel: ModelInfo;
  waveModel: ModelInfo;
  waypoints: readonly PlaceCandidate[];
  favourites: readonly PlaceCandidate[];
}

/** A route to take along: its track and the forecast requests its plan was made from. */
export interface RouteRequest {
  name: string;
  track: readonly { lat: number; lon: number }[];
  answers: readonly Answer[];
}

export type PlaceSources = Pick<PlanRequest, 'waypoints' | 'favourites'>;

export interface SourceCoverage {
  kind: SourceKind;
  modelId: string;
  domain: string;
  /** Last step the download will hold (ISO). */
  end: string;
  /** The run ends before the requested window. */
  shortened: boolean;
}

export interface DownloadPlan {
  mode: 'create' | 'resume' | 'update';
  /** The manifest as it will be first saved, before anything is downloaded. */
  manifest: RegionManifest;
  estimate: SizeEstimate;
  refusal: RefusalReason | null;
  coverage: SourceCoverage[];
  /** Vector and raster tiles of the area. */
  tiles: number;
  /** Estimated bytes of one step, per domain. */
  stepBytes: Record<string, number>;
}

export type Part = 'basemap' | 'weather' | 'points';

export interface DownloadState {
  regionId: string;
  status: 'downloading' | 'paused' | 'complete' | 'incomplete';
  phase: Part;
  progress: RegionManifest['progress'];
  /** Estimate corrected by what has been measured. */
  expected: SizeEstimate;
  stopReason?: StopReason;
}

export type DownloadResult =
  | { status: 'complete'; regionId: string }
  | { status: 'incomplete'; regionId: string; stopReason: StopReason }
  | { status: 'refused'; regionId: string; refusal: RefusalReason };

export type RegionCaches = Pick<CacheStorage, 'open' | 'match' | 'has' | 'delete'>;

export interface DownloaderDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** Undefined where the Cache API is missing: every plan is then refused. */
  caches: RegionCaches | undefined;
  store: RegionStore;
  /** Read one variable of one file into the block cache (the reader's prefetch). */
  warm: (fileUrl: string, variable: string, signal: AbortSignal) => Promise<void>;
  /** The page's pinned block cache. */
  blocks: { beginCapture(cacheName: string, fileUrls: readonly string[]): Capture };
  client: Pick<PointClient, 'get'>;
  pin: typeof pin;
  resolveSource: (model: ModelInfo, variable: string, signal?: AbortSignal) => Promise<Resolution>;
  storage?: Partial<Pick<StorageManager, 'estimate' | 'persist'>>;
  now: () => number;
  visibility: VisibilitySource;
  wakeLock: { acquire(): Promise<void>; release(): Promise<void> };
  newId?: () => string;
  /** Addresses of the files of sea marks of an area; those of the app when absent. */
  marks?: (bbox: RegionBBox) => string[];
}

const appMarks = ([west, south, east, north]: RegionBBox): string[] => markStore.urlsIn({ west, south, east, north });

const REQUEST_TIMEOUT_MS = 30_000;
/** The manifest is saved every so many basemap items, and after every weather step. */
const SAVE_EVERY_ITEMS = 50;
const POINT_TTL_MS = 30 * 60_000;
/** Request cost of the marine forecast, as the panels count it. */
const MARINE_COST = { variables: 11, days: 16 };
const REST_DAYS = 16;
const BLOCK_URL_PREFIX = blockCacheUrl('');

interface PointRequest {
  url: string;
  cost: number;
  /** Only the marine request is expected to be refused for an inland place. */
  marine: boolean;
}

/** The three requests the point panel makes for a place. */
function pointRequests({ lat, lon }: Pick<PlaceCandidate, 'lat' | 'lon'>): PointRequest[] {
  return [
    { url: forecastWindUrl(lat, lon), cost: estimateCost({ variables: WIND_VARIABLES.length, days: WIND_DAYS }), marine: false },
    { url: forecastRestUrl(lat, lon), cost: estimateCost({ variables: REST_VARIABLES.length, days: REST_DAYS }), marine: false },
    { url: marineUrl(lat, lon), cost: estimateCost(MARINE_COST), marine: true }
  ];
}

/** The forecast requests a region pins, with the place each belongs to. */
function pinnedRequests({ places, route }: RegionManifest): (PointRequest & { place?: PlaceRecord })[] {
  // The figures of the plan first: they are what the sailor leaves with
  return [...(route?.answers ?? []).map((a) => ({ ...a, marine: false })), ...places.flatMap((place) => pointRequests(place).map((r) => ({ ...r, place })))];
}

/** The tiles of a region: its box, or the way along its route. */
function basemapTiles({ bbox, route }: Pick<RegionManifest, 'bbox' | 'route'>): { vector: Tile[]; raster: Tile[]; ceiling: number } {
  if (route) {
    const { tiles, maxZoom } = routeTiles(route.track);
    return { vector: tiles, raster: rasterTiles(bbox, maxZoom), ceiling: maxZoom };
  }
  const ceiling = basemapZoomCeiling(bbox);
  return { vector: regionTiles(bbox, ceiling), raster: rasterTiles(bbox, ceiling), ceiling };
}

/** Route waypoints first, then the favourites nearest the centre, inside the area only. */
export function selectPlaces(bbox: RegionBBox, waypoints: readonly PlaceCandidate[], favourites: readonly PlaceCandidate[]): PlaceCandidate[] {
  const [west, south, east, north] = bbox;
  const inside = (p: PlaceCandidate) => p.lon >= west && p.lon <= east && p.lat >= south && p.lat <= north;
  const centre = { lat: (south + north) / 2, lon: (west + east) / 2 };
  const nearest = favourites.filter(inside).sort((a, b) => haversine(centre, a) - haversine(centre, b));
  const chosen = new Map<string, PlaceCandidate>();
  for (const { name, lat, lon } of [...waypoints.filter(inside), ...nearest]) {
    const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
    if (chosen.size < REGION_LIMITS.maxPlaces && !chosen.has(key)) chosen.set(key, { name, lat, lon });
  }
  return [...chosen.values()];
}

const layerVariable = (layer: RegionLayer): string => LAYER_BY_ID.get(layer)!.variable('surface');

const emptyPart = () => ({ bytes: 0, done: 0, total: 0 });

function emptyManifest(id: string, now: number): RegionManifest {
  return {
    id,
    name: '',
    bbox: [0, 0, 0, 0],
    createdAt: now,
    savedAt: now,
    windowHours: 48,
    layers: [],
    sources: [],
    places: [],
    progress: { basemap: emptyPart(), weather: emptyPart(), points: emptyPart() },
    missing: [],
    complete: false,
    erased: false,
    persisted: false
  };
}

function emptyPlan(mode: DownloadPlan['mode'], manifest: RegionManifest, refusal: RefusalReason | null): DownloadPlan {
  return { mode, manifest, estimate: { basemap: 0, weather: 0, points: 0, total: 0 }, refusal, coverage: [], tiles: 0, stepBytes: {} };
}

const isQuota = (error: unknown): boolean => (error as { name?: unknown } | null)?.name === 'QuotaExceededError';

/** Why the run is being stopped, carried by the abort signal. */
class Stop extends Error {
  constructor(readonly reason: StopReason) {
    super(reason);
  }
}

const stopFor = (error: unknown): Stop => (error instanceof Stop ? error : new Stop(isQuota(error) ? 'storage-full' : 'error'));

/** One download in progress. */
interface Run {
  manifest: RegionManifest;
  cacheName: string;
  /** Items missing before an update began: the previous forecast still lacks them. */
  previousMissing: string[];
  cache: Cache;
  controller: AbortController;
  expected: SizeEstimate;
  stepBytes: Record<string, number>;
  phase: Part;
  paused: boolean;
  /** Times the page was hidden, to tell a request cut by a switch to another app. */
  hides: number;
  /** The manifest is in the index: from then on, its absence means the region was deleted. */
  listed: boolean;
}

export class Downloader {
  private listeners = new Set<(state: DownloadState) => void>();
  private pending: { regionId: string; controller: AbortController; done: Promise<unknown> } | null = null;
  private current: DownloadState | null = null;

  constructor(private deps: DownloaderDeps) {}

  /** The state of the download in progress, or of the last one. */
  get state(): DownloadState | null {
    return this.current;
  }

  get activeRegionId(): string | null {
    return this.pending?.regionId ?? null;
  }

  subscribe(listener: (state: DownloadState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /* Planning */

  plan(request: PlanRequest): Promise<DownloadPlan> {
    const now = this.deps.now();
    const id = this.deps.newId?.() ?? `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const manifest: RegionManifest = {
      ...emptyManifest(id, now),
      name: request.name,
      bbox: [...request.bbox],
      windowHours: request.windowHours,
      layers: (['wind', 'gust', 'waves'] as const).filter((l) => l === 'wind' || request.layers.includes(l)),
      places: selectPlaces(request.bbox, request.waypoints, request.favourites).map((p) => ({ ...p, urls: [] }))
    };
    return this.size('create', manifest, { atmosphere: request.atmosphereModel, waves: request.waveModel });
  }

  /** The plan of « Mettre à jour »: the newest runs of the same models, for the same area and layers. */
  async planUpdate(regionId: string, places?: PlaceSources): Promise<DownloadPlan> {
    const stored = this.deps.store.get(regionId);
    if (!stored) return emptyPlan('update', emptyManifest(regionId, this.deps.now()), 'unknown-region');
    const manifest = structuredClone(stored);
    const known = [...(manifest.nextSources ?? []), ...manifest.sources];
    const model = (kind: SourceKind): ModelInfo | undefined => getModel(known.find((s) => s.kind === kind)?.modelId ?? '');
    const atmosphere = model('atmosphere');
    const waves = model('waves');
    if (!atmosphere || (manifest.layers.includes('waves') && !waves)) return emptyPlan('update', manifest, 'model-unavailable');
    if (places) {
      manifest.places = selectPlaces(manifest.bbox, places.waypoints, places.favourites).map((p) => ({
        ...p,
        urls: stored.places.find((s) => s.lat === p.lat && s.lon === p.lon)?.urls ?? []
      }));
    }
    manifest.update = { startedAt: this.deps.now(), weatherBytes: 0 };
    manifest.previousUrls = forecastUrls(stored);
    return this.size('update', manifest, { atmosphere, waves });
  }

  /** What a route takes along: kept again, only its forecast is asked for. No field of the map: that is what weighs. */
  async planRoute({ name, track, answers }: RouteRequest): Promise<DownloadPlan> {
    const now = this.deps.now();
    const id = routeKey(track);
    const stored = this.deps.store.get(id);
    const round = (v: number) => Number(v.toFixed(5));
    const held = stored && !stored.erased ? structuredClone(stored) : null;
    const manifest: RegionManifest = {
      ...(held ?? emptyManifest(id, now)),
      name,
      bbox: routeBox(track),
      route: { track: track.map((p) => ({ lat: round(p.lat), lon: round(p.lon) })), answers: answers.map((a) => ({ ...a })) },
      places: routePlaces(track).map((p) => ({ ...p, urls: [] }))
    };
    if (held) {
      manifest.update = { startedAt: now, weatherBytes: 0 };
      // The list above is that of the new forecast: what is on the device is under the one before
      manifest.previousUrls = forecastUrls(held);
    }
    const plan = emptyPlan(held ? 'update' : 'create', manifest, null);
    if (!this.deps.caches || !this.deps.store.available) return { ...plan, refusal: 'unsupported' };
    // The number of tiles is bounded along the track: only a box that means nothing is refused
    const bad = validateBBox(manifest.bbox);
    if (bad === 'invalid' || bad === 'antimeridian') return { ...plan, refusal: bad };
    const { vector, raster } = basemapTiles(manifest);
    plan.tiles = vector.length + raster.length;
    plan.estimate.basemap = estimateTilesBytes(vector) + raster.length * REGION_LIMITS.rasterTileBytes;
    plan.estimate.points = estimatePointsBytes(manifest.places.length + answers.length);
    return this.withinBudgets(plan);
  }

  /** Remove the routes kept before the last ones, never one of `inUse`. Returns their names. */
  async pruneRoutes(inUse: readonly string[] = []): Promise<string[]> {
    const routes = this.deps.store.list().filter((r) => r.route).sort((a, b) => b.savedAt - a.savedAt);
    const removed: string[] = [];
    for (const r of routes.slice(KEPT_ROUTES)) {
      if (inUse.includes(r.id) || r.id === this.activeRegionId) continue;
      await this.remove(r.id);
      removed.push(r.name);
    }
    return removed;
  }

  private async size(mode: 'create' | 'update', manifest: RegionManifest, models: { atmosphere: ModelInfo; waves?: ModelInfo }): Promise<DownloadPlan> {
    const plan = emptyPlan(mode, manifest, null);
    const refuse = (refusal: RefusalReason): DownloadPlan => ({ ...plan, refusal });
    if (!this.deps.caches || !this.deps.store.available) return refuse('unsupported');
    const badArea = validateBBox(manifest.bbox);
    if (badArea) return refuse(badArea);

    const ceiling = basemapZoomCeiling(manifest.bbox);
    plan.tiles = regionTiles(manifest.bbox, ceiling).length + rasterTiles(manifest.bbox, ceiling).length;
    plan.estimate.basemap = estimateBasemapBytes(manifest.bbox, ceiling) + estimateRasterBytes(manifest.bbox, ceiling);
    plan.estimate.points = estimatePointsBytes(manifest.places.length);

    // Variables of one domain share its files
    const sources = new Map<string, { record: SourceRecord; layers: RegionLayer[]; variableCount: number }>();
    const now = new Date(this.deps.now());
    try {
      for (const layer of manifest.layers) {
        const kind: SourceKind = layer === 'waves' ? 'waves' : 'atmosphere';
        const model = kind === 'waves' ? models.waves : models.atmosphere;
        if (!model) return refuse('model-unavailable');
        const res = await this.deps.resolveSource(model, layerVariable(layer));
        if (!res.ok) return refuse(res.reason === 'network' ? 'network' : 'model-unavailable');
        const { domain, runs } = res.source;
        // Runs rebuilt from a saved region are no newer forecast
        if (runs.offline) return refuse('offline');
        const key = `${kind}:${domain}`;
        const existing = sources.get(key);
        if (existing) {
          existing.layers.push(layer);
          continue;
        }
        const { steps, shortenedEnd } = selectSteps(runs.steps, now, manifest.windowHours);
        if (steps.length === 0) return refuse('model-unavailable');
        const files = steps.map((s): FileRecord => ({ url: omFileUrl(domain, s.run, s.time), time: s.time.toISOString(), run: s.run.toISOString(), variables: [] }));
        const record: SourceRecord = { kind, modelId: model.id, domain, latest: describeRun(runs.latest), files };
        if (runs.extension) record.extension = describeRun(runs.extension);
        sources.set(key, { record, layers: [layer], variableCount: runs.variables.size });
        plan.coverage.push({ kind, modelId: model.id, domain, end: files[files.length - 1].time, shortened: shortenedEnd !== null });
      }

      for (const { record, layers, variableCount } of sources.values()) {
        const fileBytes = (await this.head(record.files[0].url)).size;
        const stepBytes = estimateStepBytes({ fileBytes, variableCount, rawVariables: rawVariableCount(layers, record.kind) });
        plan.stepBytes[record.domain] = stepBytes;
        plan.estimate.weather += stepBytes * record.files.length;
      }
    } catch {
      return refuse('network');
    }

    const records = [...sources.values()].map((s) => s.record);
    if (mode === 'update') {
      this.carryOver(records, manifest);
      manifest.nextSources = records;
    } else {
      manifest.sources = records;
    }
    return this.withinBudgets(plan);
  }

  private async withinBudgets(plan: DownloadPlan): Promise<DownloadPlan> {
    const { manifest, mode } = plan;
    const { basemap, weather, points } = plan.estimate;
    plan.estimate.total = basemap + weather + points;

    let storage: { quota?: number; usage?: number } | undefined;
    try {
      storage = await this.deps.storage?.estimate?.();
    } catch {
      storage = undefined;
    }
    // The tiles of an update are already on the device
    const tilesHeld = mode === 'update' && manifest.progress.basemap.total > 0 && manifest.progress.basemap.done >= manifest.progress.basemap.total;
    const toAdd = tilesHeld ? { ...plan.estimate, basemap: 0, total: weather + points } : plan.estimate;
    plan.refusal =
      checkBudgets({ estimate: plan.estimate, places: manifest.places.length, otherRegionsBytes: this.otherRegionsBytes(manifest.id) }) ??
      checkBudgets({ estimate: toAdd, otherRegionsBytes: 0, storage });
    return plan;
  }

  /** What an update finds already stored: files of an unchanged run keep their blocks and stay listed. */
  private carryOver(next: SourceRecord[], manifest: RegionManifest): void {
    const stored = [...(manifest.nextSources ?? []), ...manifest.sources];
    for (const source of next) {
      for (const old of stored) {
        if (old.domain !== source.domain || old.kind !== source.kind) continue;
        for (const file of old.files) {
          const same = source.files.find((f) => f.url === file.url);
          if (same) same.variables = [...new Set([...same.variables, ...file.variables])];
          // No newer run: nothing of it is to be deleted
          else if (old.latest.reference === source.latest.reference) source.files.push({ ...file, variables: [...file.variables] });
        }
      }
      source.files.sort((a, b) => a.time.localeCompare(b.time));
    }
  }

  private otherRegionsBytes(regionId: string): number {
    return this.deps.store
      .list()
      .filter((r) => r.id !== regionId && !r.erased)
      .reduce((n, r) => n + regionBytes(r), 0);
  }

  private async head(url: string, signal?: AbortSignal): Promise<{ size: number; modified: string | null }> {
    const response = await this.deps.fetch(url, { method: 'HEAD', signal: withTimeout(signal, REQUEST_TIMEOUT_MS) });
    const size = Number(response.headers.get('content-length'));
    if (!response.ok || !(size > 0)) throw new Error(`HEAD ${response.status}`);
    return { size, modified: response.headers.get('last-modified') };
  }

  /* Downloading */

  start(plan: DownloadPlan): Promise<DownloadResult> {
    const regionId = plan.manifest.id;
    if (plan.refusal) return Promise.resolve({ status: 'refused', regionId, refusal: plan.refusal });
    if (!this.deps.caches) return Promise.resolve({ status: 'refused', regionId, refusal: 'unsupported' });
    if (this.pending) return Promise.resolve({ status: 'refused', regionId, refusal: 'busy' });
    const controller = new AbortController();
    const done = this.execute(plan, controller).finally(() => {
      this.pending = null;
    });
    this.pending = { regionId, controller, done: done.catch(() => {}) };
    return done;
  }

  /** « Reprendre »: the same files and places again, skipping everything already stored. */
  resume(regionId: string): Promise<DownloadResult> {
    const stored = this.deps.store.get(regionId);
    if (!stored) return Promise.resolve({ status: 'refused', regionId, refusal: 'unknown-region' });
    const manifest = structuredClone(stored);
    const plan = emptyPlan('resume', manifest, null);
    const basemap = manifest.progress.basemap.bytes;
    const weather = manifest.update?.weatherBytes ?? manifest.progress.weather.bytes;
    const points = estimatePointsBytes(manifest.places.length);
    plan.estimate = { basemap, weather, points, total: basemap + weather + points };
    return this.start(plan);
  }

  async update(regionId: string, places?: PlaceSources): Promise<DownloadResult> {
    if (this.pending) return { status: 'refused', regionId, refusal: 'busy' };
    return this.start(await this.planUpdate(regionId, places));
  }

  /** Stop the download in progress; what is stored is kept. */
  cancel(): void {
    this.pending?.controller.abort(new Stop('cancelled'));
  }

  /** Delete the cache, then the manifest. */
  async remove(regionId: string): Promise<void> {
    const active = this.pending;
    if (active?.regionId === regionId) {
      this.cancel();
      await active.done;
    }
    await this.deps.caches?.delete(regionCacheName(regionId));
    this.deps.store.remove(regionId);
  }

  private async execute(plan: DownloadPlan, controller: AbortController): Promise<DownloadResult> {
    const manifest = structuredClone(plan.manifest);
    const cacheName = regionCacheName(manifest.id);
    const caches = this.deps.caches!;
    let cache: Cache;
    try {
      const existed = await caches.has(cacheName);
      // The cache exists before the first manifest a reconciliation could see
      cache = await caches.open(cacheName);
      if (!existed) forgetStored(manifest);
    } catch (error) {
      return { status: 'incomplete', regionId: manifest.id, stopReason: isQuota(error) ? 'storage-full' : 'error' };
    }
    const previousMissing = manifest.missing;
    const run: Run = { manifest, cacheName, previousMissing, cache, controller, expected: { ...plan.estimate }, stepBytes: plan.stepBytes, phase: 'basemap', paused: false, hides: 0, listed: plan.mode !== 'create' };

    const updating = manifest.update !== undefined;
    manifest.missing = [];
    manifest.erased = false;
    delete manifest.stopReason;
    // An update leaves the previous forecast, its download time and its completeness until it succeeds
    if (!updating) manifest.complete = false;

    const { visibility } = this.deps;
    const onVisibility = () => {
      if (visibility.visibilityState === 'hidden') run.hides++;
    };
    visibility.addEventListener('visibilitychange', onVisibility);

    let stopReason: StopReason | undefined;
    try {
      this.save(run);
      try {
        manifest.persisted = (await this.deps.storage?.persist?.()) ?? false;
      } catch {
        manifest.persisted = false;
      }
      await this.deps.wakeLock.acquire();
      await this.basemap(run);
      await this.weather(run);
      await this.points(run);
      controller.signal.throwIfAborted();
    } catch (error) {
      stopReason = stopFor(controller.signal.aborted ? controller.signal.reason : error).reason;
    } finally {
      visibility.removeEventListener('visibilitychange', onVisibility);
      await this.deps.wakeLock.release();
    }

    const forecastMissing = (manifest.route !== undefined && manifest.missing.length > 0) || (manifest.nextSources ?? manifest.sources).some((s) => s.files.some((f) => !this.isStoredFile(run, s, f)));
    if (!stopReason && updating && forecastMissing) stopReason = 'missing-items';
    if (!stopReason) {
      try {
        if (updating) await this.swap(run);
        manifest.complete = true;
        manifest.savedAt = this.deps.now();
        if (manifest.missing.length > 0) manifest.stopReason = 'missing-items';
      } catch (error) {
        stopReason = stopFor(error).reason;
      }
    }
    if (stopReason) {
      manifest.stopReason = stopReason;
      if (updating) manifest.missing = run.previousMissing;
    }
    // Deleted from another tab: neither the manifest nor a cache this run re-created may stay
    if (this.removed(run)) {
      await caches.delete(cacheName).catch(() => false);
      this.emit(run, 'incomplete', 'cancelled');
      return { status: 'incomplete', regionId: manifest.id, stopReason: 'cancelled' };
    }
    if (!this.deps.store.save(structuredClone(manifest))) stopReason ??= 'storage-full';

    const reason = stopReason ?? (manifest.missing.length > 0 ? 'missing-items' : undefined);
    this.emit(run, reason ? 'incomplete' : 'complete', reason);
    return reason ? { status: 'incomplete', regionId: manifest.id, stopReason: reason } : { status: 'complete', regionId: manifest.id };
  }

  private removed(run: Run): boolean {
    return run.listed && !this.deps.store.has(run.manifest.id);
  }

  private save(run: Run): void {
    if (this.removed(run)) throw new Stop('cancelled');
    const manifest = structuredClone(run.manifest);
    // A tab closed during an update must not leave an incomplete region listed as complete
    if (manifest.update) manifest.missing = [...new Set([...run.previousMissing, ...manifest.missing])];
    if (!this.deps.store.save(manifest)) throw new Stop('storage-full');
    run.listed = true;
  }

  private emit(run: Run, status: DownloadState['status'] = run.paused ? 'paused' : 'downloading', stopReason?: StopReason): void {
    const { basemap, weather, points } = run.expected;
    const state: DownloadState = {
      regionId: run.manifest.id,
      status,
      phase: run.phase,
      progress: structuredClone(run.manifest.progress),
      expected: { basemap, weather, points, total: basemap + weather + points }
    };
    if (stopReason) state.stopReason = stopReason;
    this.current = state;
    for (const listener of this.listeners) listener(state);
  }

  /** Wait while the page is hidden; throws once the run is stopped. */
  private async gate(run: Run): Promise<void> {
    const { signal } = run.controller;
    const { visibility } = this.deps;
    while (!signal.aborted && visibility.visibilityState === 'hidden') {
      if (!run.paused) {
        run.paused = true;
        this.emit(run);
      }
      await new Promise<void>((resolve) => {
        const wake = () => {
          visibility.removeEventListener('visibilitychange', wake);
          signal.removeEventListener('abort', wake);
          resolve();
        };
        visibility.addEventListener('visibilitychange', wake);
        signal.addEventListener('abort', wake);
      });
    }
    signal.throwIfAborted();
    if (run.paused) {
      run.paused = false;
      this.emit(run);
    }
  }

  private checkRegions(run: Run): void {
    if (this.otherRegionsBytes(run.manifest.id) + regionBytes(run.manifest) > REGION_LIMITS.maxAllRegionsBytes) throw new Stop('regions-budget');
  }

  /* Basemap */

  private async basemap(run: Run): Promise<void> {
    run.phase = 'basemap';
    const { manifest, controller } = run;
    const part = manifest.progress.basemap;
    const { vector, raster, ceiling } = basemapTiles(manifest);
    // Styles and TileJSON; the rest is known once they are read
    const documents = BASEMAP_ASSETS.styleUrls.length + 1;
    part.done = 0;
    part.total = documents + vector.length + raster.length;
    let seen = 0;
    let items = 0;

    const count = (bytes: number) => {
      seen += bytes;
      // Never below what an earlier attempt had counted
      part.bytes = Math.max(part.bytes, seen);
      part.done++;
      run.expected.basemap = Math.max(run.expected.basemap, part.bytes);
      if (part.bytes > REGION_LIMITS.maxBasemapBytes) throw new Stop('basemap-budget');
      this.checkRegions(run);
      if (++items % SAVE_EVERY_ITEMS === 0) this.save(run);
      this.emit(run);
    };

    // Without the styles and the TileJSON nothing else can be listed
    const json = async <T>(url: string): Promise<T> => {
      await this.gate(run);
      const body = await this.asset(run, url);
      let value: T | undefined;
      if (body) {
        try {
          value = JSON.parse(new TextDecoder().decode(body)) as T;
        } catch {
          await run.cache.delete(url);
        }
      }
      if (!body || value === undefined) {
        manifest.missing.push(url);
        throw new Stop('network');
      }
      count(body.byteLength);
      return value;
    };

    interface Style {
      sprite?: string;
      glyphs?: string;
      sources?: Record<string, { type?: string; url?: string; tiles?: string[] }>;
    }
    const styles: Style[] = [];
    for (const url of BASEMAP_ASSETS.styleUrls) styles.push(await json<Style>(url));
    const sources = styles.flatMap((s) => Object.values(s.sources ?? {}));
    const tileJsonUrl = sources.find((s) => s.type === 'vector')?.url;
    const rasterTemplate = sources.find((s) => s.type === 'raster')?.tiles?.[0];
    if (!tileJsonUrl) throw new Stop('error');
    const tileJson = await json<{ tiles?: string[]; attribution?: string }>(tileJsonUrl);
    const template = tileJson.tiles?.[0];
    if (!template) throw new Stop('error');
    manifest.basemap = {
      tileTemplate: template,
      maxZoom: ceiling,
      rasterMaxZoom: Math.min(REGION_LIMITS.naturalEarthMaxZoom, ceiling),
      attribution: tileJson.attribution ?? ''
    };

    const assets = new Set<string>();
    for (const style of styles) {
      if (style.sprite) for (const suffix of BASEMAP_ASSETS.spriteSuffixes) assets.add(`${style.sprite}${suffix}`);
      if (!style.glyphs) continue;
      for (const stack of BASEMAP_ASSETS.fontStacks) {
        // Normalised so that the stored key equals the URL the map will request
        for (const range of REGION_LIMITS.glyphRanges) assets.add(new URL(style.glyphs.replace('{fontstack}', stack).replace('{range}', range)).href);
      }
    }
    const fill = (tileTemplate: string, { z, x, y }: Tile) => tileTemplate.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
    // Marks first: small, and what a sailor misses most if the download stops
    const queue = [...(this.deps.marks ?? appMarks)(manifest.bbox), ...assets, ...(rasterTemplate ? raster.map((t) => fill(rasterTemplate, t)) : []), ...vector.map((t) => fill(template, t))];
    part.total = documents + queue.length;

    let next = 0;
    const worker = async () => {
      while (next < queue.length) {
        await this.gate(run);
        if (next >= queue.length) return;
        const url = queue[next++];
        const body = await this.asset(run, url);
        controller.signal.throwIfAborted();
        if (body) count(body.byteLength);
        else manifest.missing.push(url);
      }
    };
    // One worker's failure stops the others
    await Promise.all(Array.from({ length: REGION_LIMITS.maxParallelBasemapRequests }, () => worker().catch((error: unknown) => controller.abort(stopFor(error)))));
    controller.signal.throwIfAborted();
    if (manifest.missing.length === 0) part.bytes = seen;
    this.save(run);
  }

  /** The body of a basemap resource, from the region cache or stored there now; null when it failed. */
  private async asset(run: Run, url: string): Promise<ArrayBuffer | null> {
    const held = await run.cache.match(url);
    if (held) return held.arrayBuffer();
    const { signal } = run.controller;
    for (;;) {
      signal.throwIfAborted();
      const hides = run.hides;
      let response: Response;
      let body: ArrayBuffer;
      try {
        response = await this.deps.fetch(url, { mode: 'cors', signal: withTimeout(signal, REQUEST_TIMEOUT_MS) });
        if (!response.ok || response.type === 'opaque') return null;
        body = await response.arrayBuffer();
      } catch {
        signal.throwIfAborted();
        if (run.hides === hides) return null;
        // Cut by a switch to another app: once more when the page is back
        await this.gate(run);
        continue;
      }
      signal.throwIfAborted();
      const headers: Record<string, string> = { 'Content-Length': String(body.byteLength) };
      const type = response.headers.get('content-type');
      if (type) headers['Content-Type'] = type;
      await run.cache.put(url, new Response(response.status === 204 ? null : body, { status: response.status, headers }));
      return body;
    }
  }

  /* Weather */

  /** The variables of this file that the region's layers read: each comes from one domain of its kind. */
  private variablesOf(run: Run, source: SourceRecord): string[] {
    const { manifest } = run;
    const peers = (manifest.nextSources ?? manifest.sources).filter((s) => s.kind === source.kind);
    return manifest.layers
      .filter((l) => (l === 'waves') === (source.kind === 'waves'))
      .map(layerVariable)
      .filter((v) => peers.length === 1 || peers.find((p) => publishes(p, v)) === source);
  }

  private isStoredFile(run: Run, source: SourceRecord, file: FileRecord): boolean {
    return this.variablesOf(run, source).every((v) => file.variables.includes(v));
  }

  private async weather(run: Run): Promise<void> {
    run.phase = 'weather';
    const { manifest } = run;
    const sources = manifest.nextSources ?? manifest.sources;
    const part = manifest.progress.weather;
    // Time order; at equal times the sources keep their order, atmosphere (wind) first
    const steps = sources.flatMap((source) => source.files.map((file) => ({ source, file }))).sort((a, b) => a.file.time.localeCompare(b.file.time));
    const pending = steps.filter(({ source, file }) => !this.isStoredFile(run, source, file));
    part.total = steps.length;
    part.done = steps.length - pending.length;
    const measured: Record<string, number> = {};
    // An update is budgeted on what it downloads, not on the forecast it replaces
    const newBytes = () => manifest.update?.weatherBytes ?? part.bytes;
    const add = (bytes: number) => {
      part.bytes += bytes;
      if (manifest.update) manifest.update.weatherBytes += bytes;
    };

    for (const [index, { source, file }] of pending.entries()) {
      const variables = this.variablesOf(run, source);
      let stored = false;
      let stepBytes = 0;
      // A budget crossed by an earlier attempt: resuming must not add one more step each time
      if (newBytes() > REGION_LIMITS.maxWeatherBytes) throw new Stop('weather-budget');
      for (let attempt = 0; attempt < 2 && !stored; attempt++) {
        await this.gate(run);
        stored = await this.step(run, file.url, variables, (bytes) => {
          stepBytes += bytes;
          add(bytes);
        });
      }
      if (stored) {
        file.variables = [...new Set([...file.variables, ...variables])];
        part.done++;
        if (stepBytes > 0) measured[source.domain] ??= stepBytes;
      } else {
        manifest.missing.push(file.url);
      }
      const remaining = pending.slice(index + 1).reduce((n, p) => n + (measured[p.source.domain] ?? run.stepBytes[p.source.domain] ?? 0), 0);
      run.expected.weather = newBytes() + remaining;
      this.save(run);
      this.emit(run);
      if (newBytes() > REGION_LIMITS.maxWeatherBytes) throw new Stop('weather-budget');
      this.checkRegions(run);
    }
  }

  /** One attempt at one file: its size entry, then its blocks. False when something is missing. */
  private async step(run: Run, url: string, variables: readonly string[], add: (bytes: number) => void): Promise<boolean> {
    const { signal } = run.controller;
    try {
      if (!(await run.cache.match(url))) {
        const { size, modified } = await this.head(url, signal);
        const headers: Record<string, string> = { [META_SIZE_HEADER]: String(size) };
        if (modified) headers[META_MODIFIED_HEADER] = modified;
        signal.throwIfAborted();
        await run.cache.put(url, new Response('', { headers }));
      }
    } catch (error) {
      signal.throwIfAborted();
      if (isQuota(error)) throw new Stop('storage-full');
      return false;
    }
    const capture = this.deps.blocks.beginCapture(run.cacheName, [url]);
    let failed = false;
    try {
      for (const variable of variables) {
        signal.throwIfAborted();
        await this.deps.warm(url, variable, signal);
      }
    } catch {
      failed = true;
    } finally {
      capture.end();
      add(capture.report().bytes);
    }
    signal.throwIfAborted();
    const report = capture.report();
    if (report.quotaExceeded) throw new Stop('storage-full');
    return !failed && report.failures === 0;
  }

  /* Points */

  private async points(run: Run): Promise<void> {
    run.phase = 'points';
    const { manifest } = run;
    const { signal } = run.controller;
    const part = manifest.progress.points;
    part.done = 0;
    const requests = pinnedRequests(manifest);
    part.total = requests.length;
    let seen = 0;
    const count = (bytes: number) => {
      seen += bytes;
      part.bytes = Math.max(part.bytes, seen);
      part.done++;
      run.expected.points = Math.max(run.expected.points, part.bytes);
    };

    for (const [index, { url, cost, marine, place }] of requests.entries()) {
      await this.gate(run);
      const held = await run.cache.match(url);
      // An update refreshes what was pinned before it began
      if (held && (!manifest.update || Number(held.headers.get(SAVED_AT_HEADER)) >= manifest.update.startedAt)) {
        count((await held.arrayBuffer()).byteLength);
        addUrl(place, url);
        this.emit(run);
        continue;
      }
      // A refresh that fails leaves the older answer, which still takes its room
      const keepOld = async () => {
        if (held) seen += (await held.arrayBuffer()).byteLength;
      };
      try {
        const result = await this.deps.client.get<unknown>(url, { cost, ttlMs: POINT_TTL_MS, signal });
        signal.throwIfAborted();
        // A recent answer is flagged stale whenever the connectivity state reads offline: it is
        // still good. Only an older copy, served because the request failed, is a gap.
        if (result.stale && this.deps.now() - result.fetchedAt >= POINT_TTL_MS) {
          manifest.missing.push(url);
          await keepOld();
        } else {
          await this.deps.pin(this.deps.caches!, run.cacheName, url, result.data, result.fetchedAt);
          count(new TextEncoder().encode(JSON.stringify(result.data)).byteLength);
          addUrl(place, url);
        }
      } catch (error) {
        signal.throwIfAborted();
        if (isQuota(error)) throw new Stop('storage-full');
        await keepOld();
        // Inland there is no sea forecast: the answer is a refusal, not a gap
        if (marine && error instanceof UpstreamError && error.status < 500) part.done++;
        else manifest.missing.push(url);
      }
      this.emit(run);
      this.checkRegions(run);
      if (requests[index + 1]?.place !== place) this.save(run);
    }
    if (manifest.missing.length === 0) part.bytes = seen;
  }

  /* Update */

  /**
   * The new forecast is complete: make it the region's, then delete the weather and points that the
   * new plan does not list.
   */
  private async swap(run: Run): Promise<void> {
    const { manifest, cache } = run;
    const sources = manifest.nextSources ?? manifest.sources;
    const files = new Set(sources.flatMap((s) => s.files.map((f) => f.url)));
    const points = new Set(pinnedRequests(manifest).map((r) => new URL(r.url).href));
    manifest.sources = sources;
    delete manifest.nextSources;
    delete manifest.update;
    delete manifest.previousUrls;
    // Readers follow the new list before anything is deleted
    this.save(run);

    let weatherBytes = 0;
    for (const { url } of await cache.keys()) {
      if (url.startsWith(BLOCK_URL_PREFIX)) {
        const file = decodeURIComponent(url.slice(BLOCK_URL_PREFIX.length)).replace(/\/block\/\d+$/, '');
        if (files.has(file)) weatherBytes += Number((await cache.match(url))?.headers.get('Content-Length')) || 0;
        else await cache.delete(url);
      } else if (url.startsWith(S3_BASE)) {
        if (!files.has(url)) await cache.delete(url);
      } else if (isPointUrl(url) && !points.has(url)) {
        await cache.delete(url);
      }
    }
    manifest.progress.weather.bytes = weatherBytes;
  }
}

/** Whether a source's published variables can give this map variable. */
function publishes(source: SourceRecord, variable: string): boolean {
  const { variables } = source.latest;
  return variables.includes(variable) || (variable === 'wind_speed_10m' && variables.includes('wind_u_component_10m'));
}

const POINT_ORIGINS = [forecastWindUrl(0, 0), marineUrl(0, 0)].map((u) => new URL(u).origin);

const isPointUrl = (url: string): boolean => POINT_ORIGINS.some((origin) => url.startsWith(`${origin}/`));

function addUrl(place: PlaceRecord | undefined, url: string): void {
  if (place && !place.urls.includes(url)) place.urls = [...place.urls, url];
}

/** The cache was gone: nothing the manifest counted is stored any more. */
function forgetStored(manifest: RegionManifest): void {
  manifest.progress = { basemap: emptyPart(), weather: emptyPart(), points: emptyPart() };
  manifest.complete = false;
  for (const source of [...manifest.sources, ...(manifest.nextSources ?? [])]) for (const file of source.files) file.variables = [];
  for (const place of manifest.places) place.urls = [];
  delete manifest.previousUrls;
  if (manifest.update) manifest.update.weatherBytes = 0;
}
