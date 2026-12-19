/**
 * Prefetch of the neighbouring timeline steps. Once the current step is on screen and the map is
 * still, the files of the next steps (and the previous one) are read into the block cache at the
 * lowest priority, so stepping or playing the timeline finds its data already local.
 *
 * What is kept is a ledger of the warmed steps, at most `budget` of them (oldest dropped first):
 * the bytes themselves live in the block cache, which has its own size budget, and nothing decoded
 * is held in memory. Any user-visible load cancels the run; it starts again from the new state.
 */
import { LOAD_PRIORITY, type LoadGate } from './load-priority';

export interface PrefetchFile {
  /** Plain https URL of the .om file. */
  url: string;
  variable: string;
}

/** One timeline step: the files its layers read. */
export interface PrefetchTarget {
  key: string;
  files: PrefetchFile[];
}

export interface PrefetchDeps {
  warm: (file: PrefetchFile, signal: AbortSignal) => Promise<void>;
  gate: LoadGate;
  /** False when prefetching would cost the user: hidden tab, data saver, slow connection. */
  allowed: () => boolean;
  /** Resolves once the map is idle enough to spend bandwidth on something nobody asked for yet. */
  settle: (signal: AbortSignal) => Promise<void>;
  /** Steps remembered as warmed. @default 6 */
  budget?: number;
  warn?: (message: string, error: unknown) => void;
}

/** Saver mode and 2G-class links get no prefetch; a hidden tab neither. */
export function prefetchAllowed(nav: { connection?: { saveData?: boolean; effectiveType?: string } }, doc: { visibilityState: string }): boolean {
  if (doc.visibilityState === 'hidden') return false;
  const c = nav.connection;
  if (c?.saveData) return false;
  if (c?.effectiveType && /(^|-)2g$/.test(c.effectiveType)) return false;
  return true;
}

function isAbort(e: unknown): boolean {
  return (e as { name?: string })?.name === 'AbortError';
}

export class StepPrefetcher {
  /** Abort handle of the step being read. */
  private ctl: AbortController | null = null;
  private current: string | null = null;
  private queue: PrefetchTarget[] = [];
  private worker: Promise<void> | null = null;
  /** Warmed steps, oldest first. */
  private done = new Set<string>();
  private budget: number;

  constructor(private deps: PrefetchDeps) {
    this.budget = deps.budget ?? 6;
  }

  get warmed(): string[] {
    return [...this.done];
  }

  /** Stop everything (a read in flight is aborted). */
  cancel(): void {
    this.queue = [];
    this.ctl?.abort();
  }

  /**
   * Prefetch `targets` in order instead of whatever was queued. The step being read carries on
   * when the new list still wants it (a playing timeline re-plans every tick), otherwise it is
   * aborted. Resolves when the queue is empty.
   */
  run(targets: readonly PrefetchTarget[]): Promise<void> {
    if (!this.deps.allowed() || targets.length === 0) {
      this.cancel();
      return this.worker ?? Promise.resolve();
    }
    this.queue = [...targets];
    if (this.worker) {
      if (this.current !== null && !targets.some((t) => t.key === this.current)) this.ctl?.abort();
      return this.worker;
    }
    const worker = this.drain().finally(() => {
      if (this.worker === worker) this.worker = null;
    });
    this.worker = worker;
    return worker;
  }

  private remember(key: string) {
    this.done.delete(key);
    this.done.add(key);
    while (this.done.size > this.budget) this.done.delete(this.done.values().next().value as string);
  }

  private async drain() {
    for (let target = this.queue.shift(); target; target = this.queue.shift()) {
      if (this.done.has(target.key)) {
        this.remember(target.key);
        continue;
      }
      const ctl = new AbortController();
      this.ctl = ctl;
      this.current = target.key;
      try {
        await this.read(target, ctl.signal);
      } finally {
        this.ctl = null;
        this.current = null;
      }
    }
  }

  private async read(target: PrefetchTarget, signal: AbortSignal) {
    try {
      await this.deps.settle(signal);
      // Anything more urgent still loading goes first; look again until the way is clear
      while (!signal.aborted && this.deps.gate.pending(LOAD_PRIORITY.prefetch) > 0) await this.deps.gate.wait(LOAD_PRIORITY.prefetch);
      if (signal.aborted) return;
      const end = this.deps.gate.start(LOAD_PRIORITY.prefetch);
      try {
        for (const file of target.files) await this.deps.warm(file, signal);
      } finally {
        end();
      }
      if (!signal.aborted) this.remember(target.key);
    } catch (e) {
      if (signal.aborted || isAbort(e)) return;
      // A step that cannot be fetched now is simply not warmed: stepping onto it will say so
      this.deps.warn?.(`[kornog] prefetch of ${target.key} failed`, e);
    }
  }
}
