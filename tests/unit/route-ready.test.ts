import { describe, expect, it, vi } from 'vitest';
import { createRouteReady, type ReadyDeps, type ReadyPlan } from '../../src/tools/route-ready';
import type { DownloadPlan, DownloadResult, DownloadState } from '../../src/offline/downloader';
import type { RegionManifest } from '../../src/offline/regions';
import { routeKey } from '../../src/offline/route-pack';

const NOW = Date.parse('2026-12-23T14:05:00Z');
const HOUR = 3_600_000;
const TRACK = [{ lat: 48.38, lon: -4.5 }, { lat: 48.28, lon: -4.6 }];
const URL_A = 'https://api.open-meteo.com/v1/forecast?latitude=48.38&longitude=-4.5&forecast_days=2';
const TILE = 'https://tiles.openfreemap.org/planet/v1/9/249/177.pbf';
const PLAN: ReadyPlan = { name: 'Brest – Camaret', track: TRACK, answers: [{ url: URL_A, cost: 1 }], fetchedAt: NOW, stale: false };
const id = routeKey(TRACK);
const none = { bytes: 0, done: 0, total: 0 };

const manifest = (patch: Partial<RegionManifest> = {}): RegionManifest => ({
  id,
  name: PLAN.name,
  bbox: [-5, 48, -4, 49],
  createdAt: NOW,
  savedAt: NOW,
  windowHours: 48,
  layers: [],
  sources: [],
  places: [],
  route: { track: TRACK, answers: PLAN.answers },
  progress: { basemap: { bytes: 6_000_000, done: 10, total: 10 }, weather: none, points: { bytes: 200_000, done: 4, total: 4 } },
  missing: [],
  complete: true,
  erased: false,
  persisted: true,
  ...patch
});

function setup(kept: RegionManifest | null = null, patch: Partial<ReadyDeps> = {}) {
  const world = { kept, offline: false, now: NOW, end: (_r: DownloadResult): void => {}, tell: (_s: DownloadState): void => {} };
  const watchers: (() => void)[] = [];
  const sized: DownloadPlan = { mode: 'create', manifest: manifest({ complete: false }), estimate: { basemap: 7_600_000, weather: 0, points: 400_000, total: 8_000_000 }, refusal: null, coverage: [], tiles: 200, stepBytes: {} };
  const downloads = {
    planRoute: vi.fn(async () => sized),
    start: vi.fn(() => new Promise<DownloadResult>((r) => (world.end = r))),
    cancel: vi.fn(),
    pruneRoutes: vi.fn(async (): Promise<string[]> => []),
    subscribe: vi.fn((l: (s: DownloadState) => void) => {
      world.tell = l;
      return () => {};
    })
  };
  const connectivity = {
    get state() {
      return world.offline ? 'offline' : 'online';
    },
    browserOffline: false,
    subscribe: (l: () => void) => {
      watchers.push(l);
      return () => {};
    }
  } as unknown as ReadyDeps['connectivity'];
  const onRenewed = vi.fn();
  const ready = createRouteReady({ downloads, store: { get: () => world.kept ?? undefined, subscribe: () => () => {} }, connectivity, announce: vi.fn(), inUse: () => ['sailing'], marksKnown: () => true, onRenewed, now: () => world.now, ...patch });
  document.body.replaceChildren(ready.root);
  const text = () => ready.root.textContent!.replace(/[\u00a0\u202f]/g, ' ');
  const button = () => ready.root.querySelector<HTMLButtonElement>('button:not([hidden])');
  const goOffline = () => {
    world.offline = true;
    for (const w of watchers) w();
  };
  return { ready, world, downloads, onRenewed, text, button, goOffline };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('what a route takes to sea', () => {
  it('says what is missing and its size, and one tap takes it', async () => {
    const t = setup();
    expect(t.ready.root.hidden).toBe(true);
    t.ready.show(PLAN);
    await settle();
    expect(t.text()).toContain('Sans réseau, il manquera la carte');
    expect(t.text()).toContain('prévision du 23 décembre');
    expect(t.button()!.textContent).toMatch(/Tout garder.*8,0.Mo/);
    t.button()!.click();
    await settle();
    expect(t.downloads.start).toHaveBeenCalledOnce();
    const progress = { basemap: { bytes: 1, done: 5, total: 10 }, weather: none, points: { bytes: 0, done: 0, total: 10 } };
    t.world.tell({ regionId: id, status: 'downloading', phase: 'basemap', progress, expected: { basemap: 1, weather: 0, points: 0, total: 1 } });
    expect(t.text()).toContain('25 %');
    t.world.kept = manifest();
    t.world.end({ status: 'complete', regionId: id });
    await settle();
    expect(t.text()).toContain('Prêt à partir sans réseau');
    expect(t.text()).toContain('6,2 Mo');
    expect(t.text()).toContain('Sans les profondeurs');
    expect(t.button()).toBeNull();
    expect(t.downloads.pruneRoutes).toHaveBeenCalledWith(['sailing']);
    expect(t.onRenewed).not.toHaveBeenCalled();
  });

  it('names the older route that made room for this one, on the line and aloud', async () => {
    const announce = vi.fn();
    const t = setup(null, { announce });
    t.downloads.pruneRoutes.mockResolvedValue(['Audierne – Le Guilvinec']);
    t.ready.show(PLAN);
    t.button()!.click();
    await settle();
    t.world.kept = manifest();
    t.world.end({ status: 'complete', regionId: id });
    await settle();
    expect(t.text()).toContain('Prêt à partir sans réseau');
    expect(t.text()).toContain('« Audierne – Le Guilvinec » a été retirée');
    expect(announce.mock.calls.flat().join()).toContain('Audierne – Le Guilvinec');
    // The plan made again is the same route: still said
    t.ready.show({ ...PLAN, fetchedAt: NOW + 1 });
    expect(t.text()).toContain('a été retirée');
    t.ready.show({ ...PLAN, track: [...TRACK].reverse() });
    expect(t.text()).not.toContain('a été retirée');
  });

  it('names what a cut download left out', () => {
    const t = setup(manifest({ missing: [TILE, URL_A], stopReason: 'missing-items' }));
    t.ready.show(PLAN);
    expect(t.text()).toContain('il manquera une partie de la carte et la prévision');
    expect(t.button()!.textContent).toContain('Compléter');
  });

  it('kept for another departure, asks for its forecast', () => {
    const t = setup(manifest());
    t.ready.show({ ...PLAN, answers: [{ url: URL_A.replace('days=2', 'days=4'), cost: 1 }] });
    expect(t.text()).toContain('il manquera la prévision de ce départ');
    expect(t.button()!.textContent).toContain('Compléter');
  });

  it('an old forecast is said to be old and can be renewed; the plan is then made again', async () => {
    const t = setup(manifest({ savedAt: NOW - 9 * HOUR }));
    t.ready.show({ ...PLAN, fetchedAt: NOW - 9 * HOUR });
    expect(t.text()).toContain('il y a 9 h');
    expect(t.text()).not.toContain('Prêt à partir');
    t.button()!.click();
    await settle();
    t.world.kept = manifest();
    t.world.end({ status: 'complete', regionId: id });
    await settle();
    expect(t.onRenewed).toHaveBeenCalledOnce();
  });

  it('without network, says what there is with its age and offers nothing it cannot do', () => {
    const t = setup(manifest());
    t.ready.show({ ...PLAN, answers: [{ url: URL_A.replace('days=2', 'days=3'), cost: 1 }], stale: true });
    t.world.now = NOW + 20 * HOUR;
    t.goOffline();
    expect(t.text()).toContain('Hors ligne');
    expect(t.text()).toContain('il y a 20 h');
    expect(t.text()).not.toContain('Prêt');
    expect(t.button()).toBeNull();
    t.world.kept = null;
    t.goOffline();
    expect(t.text()).toContain('Hors ligne. Il manque la carte autour de la route et les balises et dangers');
    expect(t.button()).toBeNull();
  });

  it('does not promise marks where none were surveyed, nor stays when there is no plan', () => {
    const t = setup(manifest(), { marksKnown: () => false });
    t.ready.show(PLAN);
    expect(t.text()).toContain('balises et dangers non relevés sur une partie de la route');
    t.ready.show(null);
    expect(t.ready.root.hidden).toBe(true);
  });

  it('a download that fails says why and can be tried again', async () => {
    const t = setup();
    t.ready.show(PLAN);
    t.button()!.click();
    await settle();
    t.world.end({ status: 'incomplete', regionId: id, stopReason: 'storage-full' });
    await settle();
    expect(t.text()).toContain('Le stockage de l’appareil est plein.');
    expect(t.button()).not.toBeNull();
  });
});
