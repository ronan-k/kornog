/**
 * Run resolver: turns each domain's published runs into an ordered list of steps, each knowing
 * which run produced it. The latest run wins where runs overlap; when the latest run is a short
 * one (ECMWF 06Z/18Z stop at +144 h), the previous complete 00Z/12Z run extends the horizon.
 */

import { L } from '../i18n';
import type { RegionManifest, RunDescription } from '../offline/regions';
import { withTimeout } from './timeout';

export const S3_BASE = 'https://openmeteo.s3.amazonaws.com/data_spatial';

export interface RunMeta {
  reference: Date;
  validTimes: Date[];
  variables: Set<string>;
  completed: boolean;
}

export interface Step {
  /** Valid time (UTC). */
  time: Date;
  /** Reference time of the run that produced this step. */
  run: Date;
}

export interface DomainRuns {
  domain: string;
  latest: RunMeta;
  /** Ordered steps across the merged runs. */
  steps: Step[];
  variables: Set<string>;
  /** Earlier run that extends the horizon, when used. */
  extension?: RunMeta;
  /** Set when the runs were rebuilt from a saved region; `savedAt` is its download time (epoch ms). */
  offline?: { savedAt: number };
}

/** The run description a saved region holds for a domain. */
export interface StoredRuns {
  latest: RunDescription;
  extension?: RunDescription;
  /** Download time of the region, epoch milliseconds. */
  savedAt: number;
}

export interface OfflineRunProvider {
  runsFor(domain: string): StoredRuns | undefined;
}

export class RunMetaError extends Error {}

/** A latest.json / meta.json request answered with an HTTP error status. */
export class RunHttpError extends RunMetaError {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

/**
 * Whether a failure is a definite "this domain is not published": the file is absent (404/403) or
 * the document is not a valid run description. Anything else (fetch rejection, timeout, 5xx, a body
 * cut short) is a connection problem that a later call may overcome.
 */
function isDefinitiveMiss(e: unknown): boolean {
  if (e instanceof RunHttpError) return e.status === 404 || e.status === 403;
  return e instanceof RunMetaError || e instanceof SyntaxError;
}

function parseDate(s: unknown): Date {
  if (typeof s !== 'string') throw new RunMetaError(L('date manquante', 'date missing'));
  // S3 times come as "2026-12-19T06:00Z" or "2026-12-19T06:00:00Z"
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new RunMetaError(L(`date invalide: ${s}`, `invalid date: ${s}`));
  return d;
}

/** Validates a latest.json / meta.json document; throws RunMetaError on anything unexpected. */
export function parseRunMeta(json: unknown): RunMeta {
  if (!json || typeof json !== 'object') throw new RunMetaError(L('document vide', 'empty document'));
  const j = json as Record<string, unknown>;
  if (!Array.isArray(j.valid_times) || j.valid_times.length === 0) throw new RunMetaError(L('valid_times manquant', 'valid_times missing'));
  if (!Array.isArray(j.variables)) throw new RunMetaError(L('variables manquant', 'variables missing'));
  const validTimes = j.valid_times.map(parseDate).sort((a, b) => a.getTime() - b.getTime());
  return {
    reference: parseDate(j.reference_time),
    validTimes,
    variables: new Set(j.variables.filter((v): v is string => typeof v === 'string')),
    completed: j.completed !== false
  };
}

/** The form in which a run is stored in a region manifest. */
export function describeRun(meta: RunMeta): RunDescription {
  return {
    reference: meta.reference.toISOString(),
    validTimes: meta.validTimes.map((t) => t.toISOString()),
    variables: [...meta.variables],
    completed: meta.completed
  };
}

/** Reverse of describeRun; throws RunMetaError when the stored description is not usable. */
export function runFromDescription(d: RunDescription): RunMeta {
  return parseRunMeta({ reference_time: d.reference, valid_times: d.validTimes, variables: d.variables, completed: d.completed });
}

/** Run descriptions of the saved regions, as the resolver's offline provider. */
export function storedRunsProvider(regions: { regionForDomain(domain: string): Pick<RegionManifest, 'savedAt' | 'sources'> | undefined }): OfflineRunProvider {
  return {
    runsFor(domain) {
      const region = regions.regionForDomain(domain);
      const source = region?.sources.find((s) => s.domain === domain);
      return region && source ? { latest: source.latest, extension: source.extension, savedAt: region.savedAt } : undefined;
    }
  };
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** S3 folder of a run, e.g. "2026/12/19/0600Z". */
export function runPath(reference: Date): string {
  return `${reference.getUTCFullYear()}/${pad(reference.getUTCMonth() + 1)}/${pad(reference.getUTCDate())}/${pad(reference.getUTCHours())}${pad(reference.getUTCMinutes())}Z`;
}

/** Concrete `.om` file URL for one valid time of one run. */
export function omFileUrl(domain: string, run: Date, time: Date): string {
  const t = `${time.getUTCFullYear()}-${pad(time.getUTCMonth() + 1)}-${pad(time.getUTCDate())}T${pad(time.getUTCHours())}${pad(time.getUTCMinutes())}`;
  return `${S3_BASE}/${domain}/${runPath(run)}/${t}.om`;
}

/** Merge the latest run with an older, longer run: newest run wins, older run only adds later times. */
export function mergeRuns(latest: RunMeta, extension?: RunMeta): Step[] {
  const steps: Step[] = latest.validTimes.map((time) => ({ time, run: latest.reference }));
  if (extension && extension.reference < latest.reference) {
    const last = latest.validTimes[latest.validTimes.length - 1].getTime();
    for (const time of extension.validTimes) if (time.getTime() > last) steps.push({ time, run: extension.reference });
  }
  return steps;
}

/** Previous 00Z/12Z run reference before a run that is not itself 00Z/12Z, else undefined. */
export function previousMainRun(reference: Date): Date | undefined {
  const h = reference.getUTCHours();
  if (h % 12 === 0) return undefined;
  return new Date(reference.getTime() - (h % 12) * 3_600_000);
}

/** Indices where the producing run changes, for the timeline seam markers. */
export function runSeams(steps: Step[]): number[] {
  const seams: number[] = [];
  for (let i = 1; i < steps.length; i++) if (steps[i].run.getTime() !== steps[i - 1].run.getTime()) seams.push(i);
  return seams;
}

/** Nearest step index to a time (ties go to the earlier step). */
export function nearestStepIndex(steps: Step[], time: Date): number {
  if (steps.length === 0) return -1;
  const t = time.getTime();
  let lo = 0;
  let hi = steps.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (steps[mid].time.getTime() < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && t - steps[lo - 1].time.getTime() <= steps[lo].time.getTime() - t) return lo - 1;
  return lo;
}

/** Length in hours of the step ending at index i (first step uses the gap to the next). */
export function stepHours(steps: Step[], i: number): number {
  if (steps.length < 2) return 1;
  const a = i === 0 ? steps[0] : steps[i - 1];
  const b = i === 0 ? steps[1] : steps[i];
  return Math.max(0.25, (b.time.getTime() - a.time.getTime()) / 3_600_000);
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** A stalled S3 request must end as a failure, not leave a domain loading forever. */
const FETCH_TIMEOUT_MS = 10_000;

async function fetchJson(fetcher: Fetcher, url: string, signal?: AbortSignal): Promise<unknown> {
  const r = await fetcher(url, { signal: withTimeout(signal, FETCH_TIMEOUT_MS), cache: 'no-cache' });
  if (!r.ok) throw new RunHttpError(r.status);
  return r.json();
}

export type DomainState = { status: 'ready'; runs: DomainRuns } | { status: 'unavailable'; reason: string } | { status: 'loading'; promise: Promise<DomainRuns | null> };

/**
 * Caches resolved runs per domain, extends short runs with the previous main run, and polls for
 * newer runs. Listeners hear about a newer run instead of the data being swapped under the user.
 */
export class RunResolver {
  private states = new Map<string, DomainState>();
  private newRunListeners = new Set<(domain: string, runs: DomainRuns) => void>();
  private pending = new Map<string, DomainRuns>();
  /** Last transient failure per domain (not cached as a state: the next resolve() retries). */
  private failures = new Map<string, string>();
  /** Counts dropOffline() calls, to tell a request that started before one. */
  private drops = 0;

  constructor(
    private fetcher: Fetcher = (u, i) => fetch(u, i),
    private offline?: OfflineRunProvider
  ) {}

  state(domain: string): DomainState | undefined {
    return this.states.get(domain);
  }

  /** Reason of the last connection failure of a domain, until a later resolve() succeeds. */
  transientFailure(domain: string): string | undefined {
    return this.failures.get(domain);
  }

  get(domain: string): DomainRuns | undefined {
    const s = this.states.get(domain);
    return s?.status === 'ready' ? s.runs : undefined;
  }

  /** Resolve a domain once; concurrent callers share the request. Returns null when unavailable. */
  resolve(domain: string, signal?: AbortSignal): Promise<DomainRuns | null> {
    const s = this.states.get(domain);
    if (s?.status === 'ready') return Promise.resolve(s.runs);
    if (s?.status === 'unavailable') return Promise.resolve(null);
    if (s?.status === 'loading') return s.promise;
    const drops = this.drops;
    const promise = this.load(domain, signal).then(
      (runs) => {
        this.states.set(domain, { status: 'ready', runs });
        this.failures.delete(domain);
        return runs;
      },
      (e: unknown) => {
        const reason = e instanceof Error ? e.message : String(e);
        if (signal?.aborted) {
          // A caller abort must not poison the cache
          this.states.delete(domain);
        } else if (isDefinitiveMiss(e)) {
          this.states.set(domain, { status: 'unavailable', reason });
          this.failures.delete(domain);
        } else {
          const stored = this.storedRuns(domain);
          if (stored) {
            // Connectivity came back while this request was failing: answer, but do not keep the flag
            if (drops === this.drops) this.states.set(domain, { status: 'ready', runs: stored });
            else this.states.delete(domain);
            this.failures.delete(domain);
            return stored;
          }
          // Connection trouble (rejection, timeout, 5xx): not cached, the next resolve() retries
          this.states.delete(domain);
          this.failures.set(domain, reason);
        }
        return null;
      }
    );
    this.states.set(domain, { status: 'loading', promise });
    return promise;
  }

  /** Forget an unavailable domain so a later call retries it (used by "Réessayer"). */
  retry(domain: string): void {
    if (this.states.get(domain)?.status === 'unavailable') this.states.delete(domain);
  }

  /** Forget the runs rebuilt from a saved region, so the next resolve() goes to the network. */
  dropOffline(): string[] {
    this.drops++;
    const dropped: string[] = [];
    for (const [domain, s] of this.states) {
      if (s.status !== 'ready' || !s.runs.offline) continue;
      this.states.delete(domain);
      this.pending.delete(domain);
      dropped.push(domain);
    }
    return dropped;
  }

  /**
   * With no network: a live run whose files no region holds gives way to the region's run. Returns
   * the domains changed; dropOffline() undoes it.
   */
  preferStored(): string[] {
    const changed: string[] = [];
    for (const [domain, s] of this.states) {
      if (s.status !== 'ready' || s.runs.offline) continue;
      const stored = this.storedRuns(domain);
      if (!stored || stored.latest.reference.getTime() === s.runs.latest.reference.getTime()) continue;
      this.states.set(domain, { status: 'ready', runs: stored });
      this.pending.delete(domain);
      changed.push(domain);
    }
    return changed;
  }

  private storedRuns(domain: string): DomainRuns | undefined {
    try {
      const stored = this.offline?.runsFor(domain);
      if (!stored) return undefined;
      const latest = runFromDescription(stored.latest);
      const extension = stored.extension && runFromDescription(stored.extension);
      return { domain, latest, extension, steps: mergeRuns(latest, extension), variables: latest.variables, offline: { savedAt: stored.savedAt } };
    } catch {
      // An unreadable description is the same as none
      return undefined;
    }
  }

  private async load(domain: string, signal?: AbortSignal): Promise<DomainRuns> {
    const latest = parseRunMeta(await fetchJson(this.fetcher, `${S3_BASE}/${domain}/latest.json`, signal));
    let extension: RunMeta | undefined;
    const prev = previousMainRun(latest.reference);
    if (prev) {
      try {
        const meta = parseRunMeta(await fetchJson(this.fetcher, `${S3_BASE}/${domain}/${runPath(prev)}/meta.json`, signal));
        const lastLatest = latest.validTimes[latest.validTimes.length - 1].getTime();
        if (meta.completed && meta.validTimes[meta.validTimes.length - 1].getTime() > lastLatest) extension = meta;
      } catch {
        // The extension is a bonus: without it the latest run alone is still valid.
      }
    }
    return { domain, latest, extension, steps: mergeRuns(latest, extension), variables: latest.variables };
  }

  onNewRun(listener: (domain: string, runs: DomainRuns) => void): () => void {
    this.newRunListeners.add(listener);
    return () => this.newRunListeners.delete(listener);
  }

  /** Check the given domains for a newer run; newer runs are held until accepted. */
  async poll(domains: string[]): Promise<void> {
    await Promise.all(
      domains.map(async (domain) => {
        const current = this.get(domain);
        if (!current) return;
        try {
          const latest = parseRunMeta(await fetchJson(this.fetcher, `${S3_BASE}/${domain}/latest.json`));
          if (latest.reference.getTime() <= current.latest.reference.getTime()) return;
          const fresh = await this.load(domain);
          this.pending.set(domain, fresh);
          for (const l of this.newRunListeners) l(domain, fresh);
        } catch {
          // Polling failures are silent; the current run stays valid.
        }
      })
    );
  }

  hasPending(domain: string): boolean {
    return this.pending.has(domain);
  }

  /** Switch the given domains to their pending newer runs. */
  acceptPending(domains: string[]): void {
    const accepted: string[] = [];
    for (const d of domains) {
      const fresh = this.pending.get(d);
      if (fresh) {
        this.states.set(d, { status: 'ready', runs: fresh });
        this.pending.delete(d);
        accepted.push(d);
      }
    }
    if (accepted.length) for (const l of this.acceptedListeners) l(accepted);
  }

  dismissPending(domains: string[]): void {
    for (const d of domains) this.pending.delete(d);
  }

  private acceptedListeners = new Set<(domains: string[]) => void>();

  /** Hear when pending runs were accepted, so every map showing those domains reloads. */
  onAccepted(listener: (domains: string[]) => void): () => void {
    this.acceptedListeners.add(listener);
    return () => this.acceptedListeners.delete(listener);
  }
}

