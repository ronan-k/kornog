/**
 * The head start of the weather: the run index and the end of the first weather file are asked for
 * while the code of the map is still on its way, instead of after it.
 *
 * The files sit on the far side of an ocean (about 0.2 s per round trip), and reading one needs its
 * index (at its very end) before any wind can be asked for. index.html starts the first requests
 * (`EarlyStart`); this module goes on with them as soon as the first script runs, and the map takes
 * over what has arrived. Nothing here is shown to the user and nothing is trusted: the run always
 * comes from the published run index, and whatever fails is simply asked for again later.
 */
import { mergeRuns, nearestStepIndex, omFileUrl, parseRunMeta, previousMainRun, runPath, S3_BASE } from './runs';
import { withTimeout } from './timeout';

/** Blocks of the weather files are cut at this size, counted from the end of the file. */
export const OM_BLOCK_BYTES = 256 * 1024;
/** Requests that read the end of a file together: three short ones beat a long one over a far link. */
const TAIL_PARTS = 3;
/** A request with no answer after this long is asked a second time, and the first answer wins. */
export const HEDGE_MS = 1500;
const TIMEOUT_MS = 10_000;

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** What the inline script of index.html has asked for, by address. */
export interface EarlyStart {
  runs: Record<string, Promise<Response>>;
  /** Size in bytes of the files that may be the first one shown, null when the file does not exist. */
  sizes: Record<string, Promise<number | null>>;
}

/** The last block of a weather file, which holds its index. */
export interface FileTail {
  size: number;
  bytes: Uint8Array;
}

/**
 * Runs `ask`, and once more when nothing has come after `afterMs`: on a far server one connection
 * in a few stalls for seconds while the next one answers at once. The loser is aborted; aborting
 * `signal` later still ends the winner (the body of an answer, for instance).
 */
export function hedged<T>(ask: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal, afterMs = HEDGE_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const tries: AbortController[] = [];
    let failed = 0;
    let settled = false;
    const finish = (winner: AbortController | null, end: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const t of tries) if (t !== winner) t.abort();
      end();
    };
    const cancelled = () => {
      for (const t of tries) t.abort(signal?.reason);
      finish(null, () => reject(signal?.reason));
    };
    const start = () => {
      const ctl = new AbortController();
      tries.push(ctl);
      ask(ctl.signal).then(
        (value) => finish(ctl, () => resolve(value)),
        (e: unknown) => {
          // The other try may still answer
          if (++failed === tries.length) finish(null, () => reject(e));
        }
      );
    };
    const timer = setTimeout(start, afterMs);
    if (signal?.aborted) return cancelled();
    signal?.addEventListener('abort', cancelled, { once: true });
    start();
  });
}

/**
 * Bytes `from` to `to` (excluded) of a file. Only the start of the answer is asked for twice: a slow
 * link that is delivering must not carry everything double.
 */
export async function readRange(fetcher: Fetcher, url: string, from: number, to: number, signal?: AbortSignal): Promise<Uint8Array> {
  const r = await hedged((s) => fetcher(url, { headers: { Range: `bytes=${from}-${to - 1}` }, signal: s }), signal);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length !== to - from) throw new Error(`${bytes.length} bytes instead of ${to - from}`);
  return bytes;
}

/** Size of a file, null when it does not exist. */
export async function fileSize(fetcher: Fetcher, url: string, signal?: AbortSignal): Promise<number | null> {
  const r = await hedged((s) => fetcher(url, { method: 'HEAD', signal: s }), signal);
  const size = r.ok ? Number(r.headers.get('content-length')) : 0;
  return size > 0 ? size : null;
}

/** The last block of a file of known size, in a few requests at once. */
export async function readTail(fetcher: Fetcher, url: string, size: number, signal?: AbortSignal): Promise<FileTail> {
  const start = Math.max(0, size - OM_BLOCK_BYTES);
  const bytes = new Uint8Array(size - start);
  const part = Math.ceil(bytes.length / TAIL_PARTS);
  const reads: Promise<void>[] = [];
  for (let at = 0; at < bytes.length; at += part) {
    reads.push(readRange(fetcher, url, start + at, Math.min(size, start + at + part), signal).then((b) => bytes.set(b, at)));
  }
  await Promise.all(reads);
  return { size, bytes };
}

/** The file the map will show first. */
export interface EarlyFile {
  domain: string;
  url: string;
}

export interface EarlyDeps {
  fetch: Fetcher;
  /** What index.html started, if anything. */
  start?: EarlyStart;
  /** Whether the end of this file is already on the device: nothing is asked for then. */
  held?: (url: string) => Promise<boolean>;
}

export class EarlyWeather {
  private runs: Record<string, Promise<Response>>;
  private tails = new Map<string, Promise<FileTail | null>>();

  constructor(private deps: EarlyDeps) {
    this.runs = { ...deps.start?.runs };
  }

  /**
   * A fetcher that answers from the head start, once per address: a later call for the run index is
   * a new question and goes to the network. A head start that failed is asked again.
   */
  readonly fetcher: Fetcher = async (url, init) => {
    const early = this.runs[url];
    if (!early) return this.deps.fetch(url, init);
    delete this.runs[url];
    const signal = init?.signal;
    const given = new Promise<never>((_, reject) => {
      if (signal?.aborted) reject(signal.reason);
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const answer = await Promise.race([early.catch(() => null), given]);
    return answer?.ok ? answer : this.deps.fetch(url, init);
  };

  /**
   * Ask for the runs of `domain`, then for the end of the file valid nearest to `time` (now when
   * null). Resolves to that file as soon as it is known, null when there is none.
   */
  async begin(domain: string, time: string | null): Promise<EarlyFile | null> {
    const index = `${S3_BASE}/${domain}/latest.json`;
    const latest = (this.runs[index] ??= this.ask(index));
    try {
      const answer = await latest;
      if (!answer.ok) return null;
      const run = parseRunMeta(await answer.clone().json());
      // The runs are only complete with the previous long one, which nobody needs to wait for here
      const before = previousMainRun(run.reference);
      if (before) {
        const meta = `${S3_BASE}/${domain}/${runPath(before)}/meta.json`;
        this.runs[meta] ??= this.ask(meta);
        this.runs[meta].catch(() => {});
      }
      const steps = mergeRuns(run);
      const target = time ? new Date(time) : new Date();
      // Past the end of this run another file is shown, which only the map can choose
      if (target.getTime() > steps[steps.length - 1].time.getTime()) return null;
      const step = steps[nearestStepIndex(steps, target)];
      const url = omFileUrl(domain, step.run, step.time);
      if (await this.deps.held?.(url)) return { domain, url };
      const tail = this.readTail(url);
      this.tails.set(url, tail);
      return { domain, url };
    } catch {
      return null;
    }
  }

  /** The end of a file, when the head start asked for it; null when that failed. */
  tail(url: string): Promise<FileTail | null> | undefined {
    return this.tails.get(url);
  }

  private ask(url: string): Promise<Response> {
    return hedged((signal) => this.deps.fetch(url, { signal: withTimeout(signal, TIMEOUT_MS), cache: 'no-cache' }));
  }

  private async readTail(url: string): Promise<FileTail | null> {
    try {
      const size = (await this.deps.start?.sizes[url]?.catch(() => null)) ?? (await fileSize(this.deps.fetch, url));
      return size === null ? null : await readTail(this.deps.fetch, url, size);
    } catch {
      return null;
    }
  }
}
