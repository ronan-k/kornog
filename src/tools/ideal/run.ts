/**
 * The whole answer for one sail: past wind and stream, course, coast, the ideal route in three winds,
 * and the comparison. Reuses the route search and the land mask of the route tool.
 */
import type { AppContext } from '../../app';
import { narrowsNear } from '../../data/streams';
import type { LatLon } from '../geo';
import type { TrackPoint } from '../logbook';
import type { Polar, SailSettings } from '../polars';
import { CurrentGrid } from '../routing/current';
import type { IsochroneResult, LandInput } from '../routing/isochrone';
import { findTileSource } from '../routing/land-tiles';
import { runIsochrone, type RunRequest } from '../routing/runner';
import { WaterRouter } from '../routing/water-router';
import { WindGrid, type WindGridData } from '../routing/wind';
import { CALM_KN, compare, idealRoute, meanWind, WIND_ERROR_KN, type Comparison, type Conditions, type Ideal } from './compare';
import { courseRefusal, guessMarks, placeAt, steps, trackRefusal, type CourseRefusal, type TrackRefusal } from './track';
import { raceGrid, readPast, type Past, type PastRefusal, shifted } from './wind';

const HOUR = 3_600_000;
const COAST_TIMEOUT_MS = 30_000;
const ROUNDS = 3;

export type Refusal = TrackRefusal | CourseRefusal | PastRefusal | 'calm' | 'no-route';

export interface Answer {
  ok: true;
  comparison: Comparison;
  /** Start, marks and finish: when she was there. */
  times: number[];
  ideal: LatLon[];
  meanKn: number;
  stream: boolean;
  /** The route was kept off the coast drawn on the map. */
  coast: boolean;
  /** Narrows on the way, where the stream runs harder than the model says. */
  narrows: string[];
}
export type Judged = Answer | { ok: false; why: Refusal; /** Marks read before the refusal. */ times?: number[] };

export interface RaceQuestion {
  /** From the start to the finish. */
  points: TrackPoint[];
  /** Times of the marks; null to read them from the track. */
  marks: number[] | null;
  polar: Polar;
  sail: SailSettings;
}

export interface JudgeDeps {
  client: AppContext['client'];
  map: AppContext['map'];
  now?: () => number;
  /** For the tests. */
  search?: (r: RunRequest, o: { signal?: AbortSignal }) => Promise<IsochroneResult>;
  router?: Pick<WaterRouter, 'solve' | 'again' | 'check' | 'mask' | 'destroy'> | null;
}

export class RaceJudge {
  /** The wind of the last sail judged: another mark or another boat asks nothing more of the network. */
  private held: { key: string; past: Past } | null = null;

  constructor(private deps: JudgeDeps) {}

  private async past(points: TrackPoint[], signal: AbortSignal): Promise<Past> {
    const [from, to] = [points[0].t, points[points.length - 1].t];
    const grid = raceGrid(points);
    // With a weaker wind the ideal route may end later than she did
    const until = to + Math.max(3 * HOUR, (to - from) / 2);
    const key = JSON.stringify([grid, Math.floor(from / HOUR), Math.floor(until / HOUR)]);
    if (this.held?.key === key) return this.held.past;
    const past = await readPast(this.deps.client, grid, from, until, (this.deps.now ?? Date.now)(), signal);
    this.held = past.ok ? { key, past } : null;
    return past;
  }

  async judge(q: RaceQuestion, signal: AbortSignal, said: (step: 'wind' | 'coast' | 'route') => void): Promise<Judged> {
    const { points } = q;
    const bad = trackRefusal(points);
    if (bad) return { ok: false, why: bad };
    said('wind');
    const past = await this.past(points, signal);
    if (!past.ok) return past;
    const grid = new WindGrid(past.wind);
    const wind = (p: LatLon, t: number) => grid.at(p, t);
    const all = steps(points);
    const meanKn = meanWind(all, wind);
    if (meanKn === null) return { ok: false, why: 'no-wind' };
    const times = [points[0].t, ...(q.marks ?? guessMarks(points, wind)), points[points.length - 1].t];
    if (meanKn < CALM_KN) return { ok: false, why: 'calm', times };
    const places = times.map((t) => placeAt(points, t));
    const odd = courseRefusal(places);
    if (odd) return { ok: false, why: odd, times };

    // Nobody races under engine
    const sail = { ...q.sail, motorBelowKn: null };
    const maxMs = 3 * (times[times.length - 1] - times[0]);
    const search = this.deps.search ?? runIsochrone;
    const route = (data: WindGridData, at: LatLon[], land: LandInput | null): Promise<Ideal> =>
      idealRoute(at, times[0], maxMs, (start, end, departureMs, stepMs, limit) => search({ start, end, departureMs, stepMs, maxMs: limit, polar: q.polar, efficiency: sail.efficiency, settings: sail, grid: data, current: past.stream, land }, { signal }));

    said('coast');
    const { ideal, at, land } = await this.offTheCoast(places, (p, mask) => {
      said('route');
      return route(past.wind, p, mask);
    }, signal);
    if (!ideal.ok) return { ok: false, why: 'no-route', times };
    const [weaker, stronger] = await Promise.all([-WIND_ERROR_KN, WIND_ERROR_KN].map(async (kn): Promise<Conditions | null> => {
      const data = shifted(past.wind, kn);
      const g = new WindGrid(data);
      const r = await route(data, at, land);
      return r.ok ? { wind: (p, t) => g.at(p, t), ideal: r } : null;
    }));
    signal.throwIfAborted();
    const stream = past.stream && new CurrentGrid(past.stream);
    return {
      ok: true,
      comparison: compare({ points, times, boat: { polar: q.polar, sail }, current: (p, t) => stream?.at(p, t) ?? null, forecast: { wind, ideal }, weaker, stronger }),
      times,
      ideal: ideal.path,
      meanKn,
      stream: !!stream,
      coast: land !== null,
      narrows: [...new Set(all.flatMap((s) => narrowsNear(s.a.lat, s.a.lon)?.name ?? []))]
    };
  }

  /** The route on the land mask, searched again while the finest tiles along it show more land; without a mask when no coast could be read. */
  private async offTheCoast(places: LatLon[], route: (places: LatLon[], land: LandInput | null) => Promise<Ideal>, signal: AbortSignal): Promise<{ ideal: Ideal; at: LatLon[]; land: LandInput | null }> {
    const open = async () => ({ ideal: await route(places, null), at: places, land: null });
    const router = this.deps.router === undefined ? new WaterRouter() : this.deps.router;
    if (!router) return open();
    // Tiles that never come must not hold the answer
    const timer = setTimeout(() => router.destroy(), COAST_TIMEOUT_MS);
    const stop = () => router.destroy();
    signal.addEventListener('abort', stop, { once: true });
    try {
      let way = await router.solve(places, await findTileSource(this.deps.map, signal)).catch(() => null);
      clearTimeout(timer);
      signal.throwIfAborted();
      for (let round = 1; way?.ok && round <= ROUNDS; round++) {
        const at = way.path.filter((p) => p.user !== undefined).map((p) => ({ lat: p.lat, lon: p.lon }));
        const land = await router.mask();
        if (!land || at.length !== places.length) break;
        const ideal = await route(at, land);
        if (!ideal.ok) return { ideal, at, land };
        const seen = await router.check(ideal.path);
        if (!seen?.changed) return { ideal, at, land };
        way = await router.again();
      }
    } catch {
      signal.throwIfAborted();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      router.destroy();
    }
    return open();
  }
}
