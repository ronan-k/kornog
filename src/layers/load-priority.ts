/**
 * Load order of the map: the wind of the current step comes first, then the coloured field, then
 * isolines, then anything prefetched for neighbouring steps. A sailor scrubbing the timeline wants
 * the wind before the temperature or the rain, so the less urgent loads wait for the more urgent
 * ones to land (or fail, or be superseded) before they start.
 */

/** Lower number = more urgent. */
export const LOAD_PRIORITY = { wind: 0, field: 1, isolines: 2, prefetch: 3 } as const;
export type LoadPriority = (typeof LOAD_PRIORITY)[keyof typeof LOAD_PRIORITY];

/** Jobs in the order they should be started: by priority, request order kept inside a priority. */
export function planLoads<T extends { priority: number }>(jobs: readonly T[]): T[] {
  return jobs.map((job, i) => ({ job, i })).sort((a, b) => a.job.priority - b.job.priority || a.i - b.i).map((x) => x.job);
}

export interface LoadGateOptions {
  /** A wait never lasts longer than this: a stuck wind load must not freeze the other layers. */
  maxWaitMs?: number;
}

/** Tracks the loads in flight; a load of a given priority waits for every more urgent one. */
export class LoadGate {
  private active = new Map<symbol, number>();
  private waiters = new Set<() => void>();
  private maxWaitMs: number;

  constructor(options: LoadGateOptions = {}) {
    this.maxWaitMs = options.maxWaitMs ?? 8000;
  }

  /** Declare a load in flight. Call the returned function when it ends, however it ends. */
  start(priority: number): () => void {
    const key = Symbol('load');
    this.active.set(key, priority);
    return () => {
      if (!this.active.delete(key)) return;
      for (const w of [...this.waiters]) w();
    };
  }

  /** Number of loads in flight that are more urgent than `priority`. */
  pending(priority: number): number {
    let n = 0;
    for (const p of this.active.values()) if (p < priority) n++;
    return n;
  }

  /** Resolves once nothing more urgent than `priority` is loading (or after the maximum wait). */
  wait(priority: number): Promise<void> {
    if (this.pending(priority) === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve();
      };
      const check = () => {
        if (this.pending(priority) === 0) finish();
      };
      const timer = setTimeout(finish, this.maxWaitMs);
      this.waiters.add(check);
    });
  }
}
