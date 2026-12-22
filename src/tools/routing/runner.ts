/**
 * Runs the isochrone search in a Web Worker (the front grows to hundreds of points over dozens of
 * steps: well over 100 ms), with progress and cancellation; inline where Workers do not exist.
 */
import { L } from '../../i18n';
import type { LatLon } from '../geo';
import type { Polar, SailSettings } from '../polars';
import { isochroneErrorText, isochroneRoute, type IsochroneProgress, type IsochroneResult, type LandInput } from './isochrone';
import { CurrentGrid, type CurrentGridData } from './current';
import { WindGrid, type WindGridData } from './wind';

/** Everything the search needs, as plain data that survives structured cloning. */
export interface RunRequest {
  start: LatLon;
  end: LatLon;
  departureMs: number;
  polar: Polar;
  efficiency: number;
  /** Pro settings, plain data. */
  settings?: Partial<SailSettings>;
  stepMs: number;
  headingStepDeg?: number;
  maxMs?: number;
  grid: WindGridData;
  /** Surface current on the same area; absent = routing without current. */
  current?: CurrentGridData | null;
  /** Land mask; absent = routing without a check of the coast. */
  land?: LandInput | null;
}

export interface RunOptions {
  onProgress?: (p: IsochroneProgress) => void;
  signal?: AbortSignal;
}

const abortError = () => Object.assign(new Error(L('Calcul annulé.', 'Calculation cancelled.')), { name: 'AbortError' });

export function runIsochroneInline(req: RunRequest, onProgress?: (p: IsochroneProgress) => void, isCancelled?: () => boolean): IsochroneResult {
  const grid = new WindGrid(req.grid);
  const current = req.current ? new CurrentGrid(req.current) : null;
  return isochroneRoute({
    start: req.start,
    end: req.end,
    departureMs: req.departureMs,
    polar: req.polar,
    efficiency: req.efficiency,
    settings: req.settings,
    stepMs: req.stepMs,
    headingStepDeg: req.headingStepDeg,
    maxMs: req.maxMs,
    wind: (p, t) => grid.at(p, t),
    current: current ? (p, t) => current.at(p, t) : undefined,
    land: req.land ?? undefined,
    onProgress,
    isCancelled
  });
}

export function runIsochrone(req: RunRequest, opts: RunOptions = {}): Promise<IsochroneResult> {
  const { signal, onProgress } = opts;
  if (signal?.aborted) return Promise.reject(abortError());
  if (typeof Worker === 'undefined') {
    return new Promise((resolve, reject) => {
      const result = runIsochroneInline(req, onProgress, () => signal?.aborted === true);
      if (signal?.aborted) reject(abortError());
      else resolve(result);
    });
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./isochrone.worker.ts', import.meta.url), { type: 'module' });
    const finish = () => {
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
    };
    const onAbort = () => {
      finish();
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (e: MessageEvent<{ type: 'progress'; progress: IsochroneProgress } | { type: 'done'; result: IsochroneResult }>) => {
      if (e.data.type === 'progress') onProgress?.(e.data.progress);
      else {
        finish();
        const { result } = e.data;
        // The worker may speak another language than the page
        resolve(result.ok ? result : { ...result, error: { ...result.error, message: isochroneErrorText(result.error) } });
      }
    };
    worker.onerror = (e) => {
      finish();
      reject(new Error(e.message || L('Le calcul du routage a échoué.', 'The routing calculation failed.')));
    };
    worker.postMessage(req);
  });
}
