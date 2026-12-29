/**
 * The way round, computed off the main thread: a worker keeps the land mask of the current route,
 * reads the tiles and answers with plain data. Asking again drops the request before it. Where
 * Workers do not exist, the same service runs inline.
 */
import { L } from '../../i18n';
import { KM_PER_NM, pathLength, type LatLon } from '../geo';
import type { LandInput } from './isochrone';
import type { Reduced } from './clearance';
import { keepOuts, type PlacedMark } from './keep-out';
import { LAND, cellsWhere, segmentClear } from './land-grid';
import { COAST_MARGIN_KM, LandUnavailableError, routeByWater, type ReadTile, type TileSource, type WaterRoute, type WaterRouteOk } from './land-tiles';
import { isOcean, OCEAN_NM, oceanCan, oceanRoute, type OceanStage } from './ocean';
import type { Snap, WaterPathFail, WaterPoint } from './water-path';

export interface WaterAnswerOk {
  ok: true;
  path: WaterPoint[];
  snaps: Snap[];
  /** Part of the path could not be checked (a tile is missing). */
  unknown: boolean;
  /** The user's legs, by index, whose straight line touches land. */
  crossed: number[];
  /** Some other straight leg could not be checked entirely. */
  straightUnknown: boolean;
  /** The user's legs, by index, clear of the coast but bent to keep off the ground of a charted danger. */
  zoneLegs: number[];
  /** Set by the page: some files of marks could not be read, so not every known danger was kept off. */
  marksUnread?: boolean;
  /** Distance from the coast asked for, km. */
  marginKm: number;
  /** Where the path, and the user's straight legs, come closer to the coast than that. */
  reduced: Reduced[];
  direct: Reduced[];
  cellKm: number;
  fineZoom: number;
  /** Set on an ocean crossing, and only there: the canals and straits it takes, in order (ids of ocean-passages.ts). */
  passages?: string[];
}
export type WaterAnswer = WaterAnswerOk | WaterPathFail;

export type WaterCall =
  | { op: 'solve'; points: LatLon[]; source: TileSource; marginKm?: number; marks?: PlacedMark[] }
  /** Path recomputed after `check` found new land. */
  | { op: 'again' }
  /** Fine tiles read along another path: did they show new land, were they all read? */
  | { op: 'check'; path: LatLon[] }
  | { op: 'mask' };

export interface CheckAnswer {
  changed: boolean;
  checked: boolean;
  reduced: Reduced[];
}

/** From this length on, in a straight line, places no water joins in the area round them are looked for by the oceans, NM. */
const DETOUR_NM = 100;

export interface WaterService {
  handle(call: WaterCall): Promise<unknown>;
  /** Stop the solve under way. */
  abort(): void;
}

export function createWaterService(readTile?: ReadTile, onStage?: (stage: OceanStage) => void): WaterService {
  let route: WaterRouteOk | null = null;
  let ctl = new AbortController();
  const plain = async (first: WaterRoute): Promise<WaterAnswer> => {
    let r = first;
    let crossed: number[] = [];
    let straightUnknown = false;
    // The user's straight legs may be followed as they are: those that look clear get the fine tiles too
    for (;;) {
      if (!r.ok) {
        route = null;
        return r;
      }
      const { grid, check, checked } = r;
      const water = cellsWhere(grid, (s) => s !== LAND);
      const users = r.path.filter((p) => p.user !== undefined);
      crossed = [];
      const clear: LatLon[][] = [];
      users.slice(1).forEach((p, i) => (segmentClear(grid, water, users[i], p) ? clear.push([users[i], p]) : crossed.push(i)));
      let changed = false;
      for (const leg of clear) if (await check(leg)) changed = true;
      straightUnknown = clear.some((leg) => !checked(leg));
      if (!changed) break;
      // New land: the way round and the mask handed to the search must know it. Ends, as each tile is read once
      r = await r.again();
    }
    route = r;
    const users = r.path.filter((p) => p.user !== undefined);
    return { ok: true, path: r.path, snaps: r.snaps, unknown: r.unknown, crossed, straightUnknown, zoneLegs: r.zoneLegs, marginKm: r.marginKm, reduced: r.reduced(r.path), direct: r.reduced(users), cellKm: r.cellKm, fineZoom: r.fineZoom };
  };
  return {
    abort: () => ctl.abort(),
    async handle(call) {
      if (call.op === 'solve') {
        ctl.abort();
        const own = (ctl = new AbortController());
        route = null;
        const zones = call.marks?.length ? keepOuts(call.marks) : undefined;
        const marginKm = call.marginKm ?? COAST_MARGIN_KM;
        const near = { signal: own.signal, readTile, marginKm, zones };
        /** By the oceans. No mask is kept: the search by isochrones is for shorter routes. */
        const byOceans = async (): Promise<WaterAnswer> => {
          const far = await oceanRoute(call.points, call.source, { ...near, onStage });
          return far.ok ? { ...far, straightUnknown: false, marginKm, direct: [] } : far;
        };
        let r: WaterRoute | null = null;
        if (isOcean(call.points)) {
          const far = await byOceans();
          own.signal.throwIfAborted();
          if (far.ok || far.reason === 'inland') return far;
          // An inner sea may be closed at the scale of the world: the ordinary search has a look too
        } else if (oceanCan(call.points)) {
          // Two places on either side of a land: their way by water may be an ocean crossing, though the straight line is not
          const first = await routeByWater(call.points, call.source, { ...near, farKm: OCEAN_NM * KM_PER_NM });
          own.signal.throwIfAborted();
          if (first.ok || first.reason !== 'far') r = first;
          if (!first.ok && (first.reason === 'far' || (first.reason === 'no-way' && pathLength(call.points) >= DETOUR_NM * KM_PER_NM))) {
            const far = await byOceans().catch((e: unknown) => {
              // Offline, the map of the world may be missing where the waters of the route are saved
              if (e instanceof LandUnavailableError) return null;
              throw e;
            });
            own.signal.throwIfAborted();
            if (far?.ok) return far;
          }
        }
        r ??= await routeByWater(call.points, call.source, near);
        own.signal.throwIfAborted();
        const answer = await plain(r);
        own.signal.throwIfAborted();
        return answer;
      }
      if (!route) return null;
      if (call.op === 'again') return plain(await route.again());
      if (call.op === 'mask') return { grid: route.grid, passable: route.passable } satisfies LandInput;
      const held = route;
      const changed = await held.check(call.path);
      return { changed, checked: held.checked(call.path), reduced: held.reduced(call.path) } satisfies CheckAnswer;
    }
  };
}

export interface WorkerReply {
  /** Absent on a word about where a long search stands. */
  id?: number;
  stage?: OceanStage;
  value?: unknown;
  error?: { name: string; message: string };
}

const rebuilt = (e: { name: string; message: string }) => (e.name === 'LandUnavailableError' ? new LandUnavailableError() : Object.assign(new Error(e.message), { name: e.name }));

export class WaterRouter {
  private worker: Worker | null = null;
  private inline: WaterService | null = null;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private nextId = 1;

  constructor(private opts: { readTile?: ReadTile; onStage?: (stage: OceanStage) => void } = {}) {}

  private call(call: WaterCall): Promise<unknown> {
    if (typeof Worker === 'undefined' || this.opts.readTile) {
      this.inline ??= createWaterService(this.opts.readTile, this.opts.onStage);
      return this.inline.handle(call);
    }
    if (!this.worker) {
      this.worker = new Worker(new URL('./water.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<WorkerReply>) => {
        if (e.data.id === undefined) {
          if (e.data.stage) this.opts.onStage?.(e.data.stage);
          return;
        }
        const w = this.waiting.get(e.data.id);
        this.waiting.delete(e.data.id);
        if (e.data.error) w?.reject(rebuilt(e.data.error));
        else w?.resolve(e.data.value);
      };
      // A worker that fails to load leaves the coast unchecked, which the caller says
      this.worker.onerror = () => {
        const lost = [...this.waiting.values()];
        this.waiting.clear();
        for (const w of lost) w.reject(new LandUnavailableError());
        this.destroy();
      };
    }
    const id = this.nextId++;
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      worker.postMessage({ id, call });
    });
  }

  /** The points joined by water; an earlier request still running is rejected with an AbortError. */
  solve(points: LatLon[], source: TileSource, marginKm?: number, marks?: PlacedMark[]): Promise<WaterAnswer> {
    return this.call({ op: 'solve', points: points.map((p) => ({ lat: p.lat, lon: p.lon })), source, marginKm, marks }) as Promise<WaterAnswer>;
  }
  again(): Promise<WaterAnswer | null> {
    return this.call({ op: 'again' }) as Promise<WaterAnswer | null>;
  }
  check(path: LatLon[]): Promise<CheckAnswer | null> {
    return this.call({ op: 'check', path: path.map((p) => ({ lat: p.lat, lon: p.lon })) }) as Promise<CheckAnswer | null>;
  }
  /** The mask of the last route found, for the isochrone search. */
  mask(): Promise<LandInput | null> {
    return this.call({ op: 'mask' }) as Promise<LandInput | null>;
  }
  destroy(): void {
    this.inline?.abort();
    this.worker?.terminate();
    this.worker = null;
    this.inline = null;
    const left = [...this.waiting.values()];
    this.waiting.clear();
    for (const w of left) w.reject(rebuilt({ name: 'AbortError', message: L('Calcul annulé.', 'Calculation cancelled.') }));
  }
}
