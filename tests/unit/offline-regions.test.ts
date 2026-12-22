// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  META_MODIFIED_HEADER,
  REGION_LIMITS,
  basemapZoomCeiling,
  estimateRasterBytes,
  rasterTiles,
  META_SIZE_HEADER,
  OFFLINE_CACHE_PREFIX,
  checkBudgets,
  estimateBasemapBytes,
  estimateRegion,
  estimateStepBytes,
  estimateWeatherBytes,
  rawVariableCount,
  regionCacheName,
  regionState,
  regionTiles,
  selectSteps,
  tileCount,
  validateBBox,
  zoomCeiling,
  type RegionBBox,
  type RegionManifest,
  type SizeEstimate
} from '../../src/offline/regions';

const BRITTANY: RegionBBox = [-5.5, 47.2, -2.5, 48.9];
const WIDE: RegionBBox = [-6, 46, -1, 49.5];
const HOUR = 3_600_000;

const upTo = (bbox: RegionBBox, z: number) => Array.from({ length: z + 1 }, (_, i) => tileCount(bbox, i)).reduce((a, b) => a + b, 0);

const manifest = (patch: Partial<RegionManifest> = {}): RegionManifest => ({
  id: 'r1',
  name: 'Bretagne sud',
  bbox: BRITTANY,
  createdAt: 0,
  savedAt: 0,
  windowHours: 48,
  layers: ['wind'],
  sources: [
    {
      kind: 'atmosphere',
      modelId: 'm',
      domain: 'd',
      latest: { reference: '2026-12-21T00:00:00Z', validTimes: [], variables: [], completed: true },
      files: [{ url: 'u', time: '2026-12-23T00:00:00Z', run: '2026-12-21T00:00:00Z', variables: ['wind_speed_10m'] }]
    }
  ],
  places: [],
  progress: { basemap: { bytes: 1, done: 1, total: 1 }, weather: { bytes: 1, done: 1, total: 1 }, points: { bytes: 0, done: 0, total: 0 } },
  missing: [],
  complete: true,
  erased: false,
  persisted: true,
  ...patch
});

describe('tiles', () => {
  it('counts the measured regions', () => {
    expect(zoomCeiling(BRITTANY)).toBe(12);
    expect(upTo(BRITTANY, 12)).toBe(1427);
    expect(regionTiles(BRITTANY)).toHaveLength(1427);
    expect(zoomCeiling(WIDE)).toBe(11);
    expect(upTo(WIDE, 11)).toBe(1303);
    expect(regionTiles(WIDE)).toHaveLength(1303);
  });

  it('stops at zoom 14 for a harbour', () => {
    const harbour: RegionBBox = [-4.6, 48.3, -4.4, 48.5];
    expect(zoomCeiling(harbour)).toBe(14);
    expect(Math.max(...regionTiles(harbour).map((t) => t.z))).toBe(14);
  });
});

describe('bbox validation', () => {
  it('gives each refusal its own reason', () => {
    expect(validateBBox(BRITTANY)).toBeNull();
    expect(validateBBox([-8, 46, 1, 48])).toBe('too-wide');
    expect(validateBBox([-5, 42, -2, 49])).toBe('too-tall');
    expect(validateBBox([178, -18, -179, -16])).toBe('antimeridian');
    expect(validateBBox([178, -18, 181, -16])).toBe('antimeridian');
    expect(validateBBox([-5, 48, -2, 47])).toBe('invalid');
  });
});

describe('step selection', () => {
  const t0 = Date.parse('2026-12-22T00:00:00Z');
  const run = (lastHour: number) => Array.from({ length: lastHour / 3 + 1 }, (_, i) => ({ time: new Date(t0 + i * 3 * HOUR) }));
  const hours = (s: { time: Date }[]) => s.map((x) => (x.time.getTime() - t0) / HOUR);
  const now = new Date(t0 + 7 * HOUR);

  it('takes the step before now through now + 48 h', () => {
    const r = selectSteps(run(144), now, 48);
    expect(hours(r.steps)[0]).toBe(6);
    expect(hours(r.steps).at(-1)).toBe(54);
    expect(r.steps).toHaveLength(17);
    expect(r.shortenedEnd).toBeNull();
    expect(hours(selectSteps(run(144), now, 24).steps).at(-1)).toBe(30);
  });

  it('stops at the end of a short run and reports it', () => {
    const r = selectSteps(run(30), now, 48);
    expect(hours(r.steps).at(-1)).toBe(30);
    expect(r.shortenedEnd?.getTime()).toBe(t0 + 30 * HOUR);
  });
});

describe('estimates and budgets', () => {
  const ecmwf = { fileBytes: 43.3e6, variableCount: 121, rawVariables: 3, steps: 17 };

  it('estimates the measured weather file', () => {
    expect(estimateWeatherBytes(ecmwf) / 36e6).toBeGreaterThan(0.95);
    expect(estimateWeatherBytes(ecmwf) / 36e6).toBeLessThan(1.05);
    expect(estimateStepBytes({ fileBytes: 100_000, variableCount: 4, rawVariables: 2 })).toBe(100_000);
    expect(rawVariableCount(['wind', 'gust', 'waves'], 'atmosphere')).toBe(3);
    expect(rawVariableCount(['wind', 'gust', 'waves'], 'waves')).toBe(2);
  });

  it('adds up the parts of a region', () => {
    const e = estimateRegion({ bbox: BRITTANY, sources: [ecmwf], places: 12 });
    expect(e.basemap).toBe(estimateBasemapBytes(BRITTANY));
    expect(e.basemap / 26.5e6).toBeGreaterThan(0.85);
    expect(e.basemap / 26.5e6).toBeLessThan(1.15);
    expect(e.points).toBe(1_440_000);
    expect(e.total).toBe(e.basemap + e.weather + e.points);
  });

  it('refuses each crossed budget with its own reason', () => {
    const est = (weather: number): SizeEstimate => ({ basemap: 20e6, weather, points: 0, total: 20e6 + weather });
    expect(checkBudgets({ estimate: est(60e6), otherRegionsBytes: 0 })).toBeNull();
    expect(checkBudgets({ estimate: est(151e6), otherRegionsBytes: 0 })).toBe('weather-budget');
    expect(checkBudgets({ estimate: est(60e6), otherRegionsBytes: 430e6 })).toBe('regions-budget');
    expect(checkBudgets({ estimate: est(60e6), otherRegionsBytes: 0, storage: { quota: 200e6, usage: 110e6 } })).toBe('storage-quota');
    expect(checkBudgets({ estimate: { ...est(0), basemap: 51e6 }, otherRegionsBytes: 0 })).toBe('basemap-budget');
    expect(checkBudgets({ estimate: est(0), places: 13, otherRegionsBytes: 0 })).toBe('places-budget');
  });
});

describe('region state', () => {
  const before = new Date('2026-12-22T00:00:00Z');
  const after = new Date('2026-12-24T00:00:00Z');

  it('derives the state from the manifest and the clock', () => {
    expect(regionState(manifest(), before)).toBe('complete');
    expect(regionState(manifest(), after)).toBe('expired');
    expect(regionState(manifest({ missing: ['tile'] }), before)).toBe('incomplete');
    expect(regionState(manifest({ complete: false }), after)).toBe('incomplete');
    expect(regionState(manifest({ erased: true }), before)).toBe('erased');
  });
});

describe('contract with the service worker', () => {
  it('uses the same literals as public/sw.js', () => {
    const sw = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
    expect(regionCacheName('abc')).toBe('kornog-offline-abc');
    for (const literal of [OFFLINE_CACHE_PREFIX, META_SIZE_HEADER, META_MODIFIED_HEADER]) expect(sw).toContain(literal);
  });
});

describe('raster tiles', () => {
  it('count against the tile limit and in the basemap estimate', () => {
    for (const bbox of [[-5.5, 47.2, -2.5, 48.9], [-6, 46, -1, 49.5]] as RegionBBox[]) {
      const ceiling = basemapZoomCeiling(bbox);
      expect(ceiling).toBe(zoomCeiling(bbox));
      expect(regionTiles(bbox, ceiling).length + rasterTiles(bbox).length).toBeLessThanOrEqual(REGION_LIMITS.maxTiles);
      expect(Math.max(...rasterTiles(bbox).map((t) => t.z))).toBe(REGION_LIMITS.naturalEarthMaxZoom);
      expect(estimateRasterBytes(bbox)).toBe(rasterTiles(bbox).length * REGION_LIMITS.rasterTileBytes);
    }
  });
});
