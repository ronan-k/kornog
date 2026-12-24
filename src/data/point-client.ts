/**
 * Client for the Open-Meteo point APIs, called straight from the browser.
 *
 * The free tier counts weighted calls per IP: a request costs
 * locations × max(1, series / 10) × max(1, days / 14), where series = variables × models × members.
 * The client estimates that cost up front, keeps a local ledger under conservative ceilings,
 * honours `retry-after`, shares identical requests in flight and caches responses.
 */
import { L } from '../i18n';
import type { CachedEntry, ResponseCache } from './cache';
import { withTimeout } from './timeout';

export const API = {
  forecast: 'https://api.open-meteo.com/v1/forecast',
  /** Forecasts older than three months: same questions and same answers as the forecast. */
  pastForecast: 'https://historical-forecast-api.open-meteo.com/v1/forecast',
  ensemble: 'https://ensemble-api.open-meteo.com/v1/ensemble',
  marine: 'https://marine-api.open-meteo.com/v1/marine',
  air: 'https://air-quality-api.open-meteo.com/v1/air-quality',
  geocoding: 'https://geocoding-api.open-meteo.com/v1/search',
  elevation: 'https://api.open-meteo.com/v1/elevation',
  runMeta: (domain: string) => `https://api.open-meteo.com/data/${domain}/static/meta.json`
} as const;

export class RateLimitedError extends Error {
  /** `until`: when the spent quota is renewed (UTC ms), if the service said which one it is. */
  constructor(public retryAfterSeconds: number, public local = false, public until?: number) {
    super(local ? L('Quota local atteint', 'Local quota reached') : L('Limite de requêtes atteinte', 'Request limit reached'));
    this.name = 'RateLimitedError';
  }
}
export class NetworkError extends Error {
  name = 'NetworkError';
}
export class UpstreamError extends Error {
  name = 'UpstreamError';
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** « Daily API request limit exceeded »: the end of that day or hour, in UTC as the service counts. */
function quotaRenewal(reason: string, now: number): number | undefined {
  const period = /^daily/i.test(reason) ? 86_400_000 : /^hourly/i.test(reason) ? 3_600_000 : 0;
  return period ? (Math.floor(now / period) + 1) * period : undefined;
}

export interface CostInput {
  locations?: number;
  variables: number;
  models?: number;
  members?: number;
  days: number;
}

export function estimateCost({ locations = 1, variables, models = 1, members = 1, days }: CostInput): number {
  const series = variables * models * members;
  // Each factor has its own floor: under 10 series still counts as one, under 14 days as 14
  return locations * Math.max(1, series / 10) * Math.max(1, days / 14);
}

export const CEILINGS = { minute: 500, hour: 4000, day: 8000 } as const;

interface LedgerEntry {
  t: number;
  c: number;
}

export interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const LEDGER_KEY = 'kornog.budget.v1';

/** Local ledger of weighted calls over the last 24 h. */
export class Budget {
  private entries: LedgerEntry[] = [];
  blockedUntil = 0;
  /** When the quota that is spent is renewed, 0 when unknown. Said to the user; it holds nothing back. */
  private renewedAt = 0;

  constructor(private storage: Storage | undefined, private now: () => number = Date.now) {
    try {
      const raw = storage?.getItem(LEDGER_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { e?: LedgerEntry[]; b?: number; u?: number };
        this.entries = Array.isArray(parsed.e) ? parsed.e.filter((x) => typeof x.t === 'number' && typeof x.c === 'number') : [];
        this.blockedUntil = typeof parsed.b === 'number' ? parsed.b : 0;
        this.renewedAt = typeof parsed.u === 'number' ? parsed.u : 0;
      }
    } catch {
      this.entries = [];
    }
    this.prune();
  }

  private prune() {
    const cutoff = this.now() - 86_400_000;
    this.entries = this.entries.filter((e) => e.t > cutoff);
  }

  private save() {
    try {
      this.storage?.setItem(LEDGER_KEY, JSON.stringify({ e: this.entries, b: this.blockedUntil, u: this.renewedAt }));
    } catch {
      // ignore quota errors
    }
  }

  used(windowMs: number): number {
    const cutoff = this.now() - windowMs;
    let sum = 0;
    for (const e of this.entries) if (e.t > cutoff) sum += e.c;
    return sum;
  }

  usage() {
    this.prune();
    return { minute: this.used(60_000), hour: this.used(3_600_000), day: this.used(86_400_000) };
  }

  /** Seconds to wait before `cost` fits under every ceiling (0 when it fits now). */
  waitFor(cost: number): number {
    this.prune();
    const now = this.now();
    let wait = Math.max(0, this.blockedUntil - now);
    const windows: [number, number][] = [
      [60_000, CEILINGS.minute],
      [3_600_000, CEILINGS.hour],
      [86_400_000, CEILINGS.day]
    ];
    for (const [ms, ceiling] of windows) {
      if (cost > ceiling) return Infinity;
      let used = this.used(ms);
      if (used + cost <= ceiling) continue;
      // Find when enough old entries leave the window
      const inWindow = this.entries.filter((e) => e.t > now - ms).sort((a, b) => a.t - b.t);
      for (const e of inWindow) {
        used -= e.c;
        if (used + cost <= ceiling) {
          wait = Math.max(wait, e.t + ms - now);
          break;
        }
      }
    }
    return Math.ceil(wait / 1000);
  }

  record(cost: number) {
    this.entries.push({ t: this.now(), c: cost });
    this.save();
  }

  /** Replace the last recorded estimate with the server's measured cost. */
  correctLast(estimate: number, actual: number) {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (this.entries[i].c === estimate) {
        this.entries[i].c = actual;
        this.save();
        return;
      }
    }
  }

  /** Seconds left of a refusal by the service itself (0 when there is none). */
  refusedFor(): number {
    return Math.max(0, Math.ceil((this.blockedUntil - this.now()) / 1000));
  }

  block(seconds: number, renewedAt?: number) {
    this.blockedUntil = Math.max(this.blockedUntil, this.now() + seconds * 1000);
    if (renewedAt) this.renewedAt = renewedAt;
    this.save();
  }

  get renewal(): number | undefined {
    return this.renewedAt > this.now() ? this.renewedAt : undefined;
  }

  /** The service answered: whatever quota was spent no longer is. */
  accepted() {
    if (!this.renewedAt) return;
    this.renewedAt = 0;
    this.save();
  }
}

export interface GetOptions {
  /** Estimated weighted cost; 0 for unmetered endpoints (geocoding, run metadata). */
  cost: number;
  /** Max age of a cached response before refetching. */
  ttlMs?: number;
  signal?: AbortSignal;
  /** Without network, the answer kept for a place this near will do: `awayKm` then says how far it is. */
  nearKm?: number;
  /** Asked by the app itself, in the background: a refusal is not announced again. */
  quiet?: boolean;
  /** How long the service may take, when it is known to be slow (15 s otherwise). */
  timeoutMs?: number;
}

export interface Result<T> {
  data: T;
  stale: boolean;
  fetchedAt: number;
  /** Set when the answer is that of another place, this far. */
  awayKm?: number;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Longest a request may wait in the queue for budget before failing with RateLimitedError. */
const MAX_QUEUE_WAIT_S = 60;
/** The same when the service itself refuses: longer than this, the user is told instead of left waiting. */
const MAX_REFUSED_WAIT_S = 5;
/** A request that has not answered after this long counts as a network failure. */
const REQUEST_TIMEOUT_MS = 15_000;

export class PointClient {
  readonly budget: Budget;
  /** With the signal of the caller who started it, which is not that of those who join. */
  private inflight = new Map<string, { answer: Promise<Result<unknown>>; signal?: AbortSignal }>();
  private listeners = new Set<(e: RateLimitedError) => void>();

  constructor(
    private opts: {
      cache: ResponseCache;
      fetcher?: Fetcher;
      storage?: Storage;
      now?: () => number;
      sleep?: (ms: number) => Promise<void>;
      /** With no network, a cached answer is an offline copy however recent, and says so. */
      offline?: () => boolean;
    }
  ) {
    this.budget = new Budget(opts.storage, opts.now);
  }

  /** Notified whenever a request is refused for quota reasons (drives the notice centre). */
  onRateLimited(listener: (e: RateLimitedError) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: RateLimitedError) {
    for (const l of this.listeners) l(e);
  }

  /** The copy in memory, whatever its age, and no request. It is a copy: always said to be one. */
  async peek<T>(url: string): Promise<Result<T> | null> {
    const cached = await this.opts.cache.get<T>(url);
    return cached ? { data: cached.data, stale: true, fetchedAt: cached.savedAt } : null;
  }

  async get<T>(url: string, options: GetOptions): Promise<Result<T>> {
    const now = (this.opts.now ?? Date.now)();
    const cached = await this.opts.cache.get<T>(url);
    if (cached && now - cached.savedAt < (options.ttlMs ?? 30 * 60_000)) {
      return { data: cached.data, stale: this.opts.offline?.() ?? false, fetchedAt: cached.savedAt };
    }
    const joined = this.inflight.get(url);
    const again = (e: unknown) => {
      // The one who started it gave up, not this caller
      if (!joined?.signal?.aborted || options.signal?.aborted) throw e;
      return this.join<T>(url, options, cached);
    };
    return this.join<T>(url, options, cached).catch(again).catch(async (e: unknown) => {
      // No answer at all: what was kept for a route may still do, as a copy
      const refused = options.signal?.aborted || (e instanceof UpstreamError && e.status < 500);
      const kept = refused ? undefined : await this.opts.cache.near?.<T>(url, options.nearKm);
      if (!kept) throw e;
      return { data: kept.data, stale: true, fetchedAt: kept.savedAt, ...(kept.awayKm === undefined ? {} : { awayKm: kept.awayKm }) };
    });
  }

  /** The request under way for this address, or a new one. */
  private join<T>(url: string, options: GetOptions, cached: CachedEntry<T> | undefined): Promise<Result<T>> {
    return (this.inflight.get(url)?.answer as Promise<Result<T>> | undefined) ?? this.ask<T>(url, options, cached);
  }

  private ask<T>(url: string, options: GetOptions, cached: CachedEntry<T> | undefined): Promise<Result<T>> {
    const p = this.fetchAndStore<T>(url, options, cached?.data, cached?.savedAt).finally(() => this.inflight.delete(url));
    this.inflight.set(url, { answer: p, signal: options.signal });
    return p;
  }

  private async fetchAndStore<T>(url: string, { cost, signal, quiet, timeoutMs = REQUEST_TIMEOUT_MS }: GetOptions, staleData?: T, staleAt?: number): Promise<Result<T>> {
    const stale = (): Result<T> | undefined => (staleData !== undefined ? { data: staleData, stale: true, fetchedAt: staleAt ?? 0 } : undefined);
    if (cost > 0) {
      // Too long to wait for: why, and null when the request may wait its turn
      const tooLong = (wait: number): RateLimitedError | null => {
        if (Number.isFinite(wait) && this.budget.refusedFor() > MAX_REFUSED_WAIT_S) return new RateLimitedError(wait, false, this.budget.renewal);
        return wait > MAX_QUEUE_WAIT_S ? new RateLimitedError(Number.isFinite(wait) ? wait : 3600, true) : null;
      };
      const sleep = this.opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
      // Other requests may have spent the budget while we slept: re-check until it fits, then record
      // synchronously so no other caller can slip in between the check and the record.
      for (let wait = this.budget.waitFor(cost); wait > 0; wait = this.budget.waitFor(cost)) {
        const err = tooLong(wait);
        if (err) {
          const s = stale();
          if (s) return s;
          if (!quiet) this.emit(err);
          throw err;
        }
        await sleep(wait * 1000);
      }
      this.budget.record(cost);
    }
    let response: Response;
    try {
      response = await (this.opts.fetcher ?? ((u, i) => fetch(u, i)))(url, { signal: withTimeout(signal, timeoutMs) });
    } catch (e) {
      // A caller abort must surface; a timeout (our own signal fired, the caller's did not) is a network failure.
      if (signal?.aborted) throw e;
      const s = stale();
      if (s) return s;
      throw new NetworkError(L('Connexion impossible', 'Connection failed'));
    }
    if (response.status === 429) {
      const retry = Number(response.headers.get('retry-after')) || 60;
      const { reason } = (await response.json().catch(() => ({}))) as { reason?: unknown };
      this.budget.block(retry, quotaRenewal(String(reason ?? ''), (this.opts.now ?? Date.now)()));
      const err = new RateLimitedError(retry, false, this.budget.renewal);
      if (!quiet) this.emit(err);
      const s = stale();
      if (s) return s;
      throw err;
    }
    if (!response.ok) {
      let reason = L(`Erreur ${response.status}`, `Error ${response.status}`);
      try {
        const body = (await response.json()) as { reason?: string };
        if (body?.reason) reason = body.reason;
      } catch {
        // keep default reason
      }
      if (response.status >= 500) {
        const s = stale();
        if (s) return s;
      }
      throw new UpstreamError(response.status, reason);
    }
    if (cost > 0) this.budget.accepted();
    const actual = Number(response.headers.get('x-ratelimit-cost'));
    if (cost > 0 && Number.isFinite(actual) && actual > 0 && actual !== cost) this.budget.correctLast(cost, actual);
    let data: T;
    try {
      data = (await response.json()) as T;
    } catch (e) {
      // The timeout signal stays attached to the body: a stalled or cut-off body is a connection
      // failure like one in the header phase. Only a caller abort surfaces as such.
      if (signal?.aborted) throw e;
      const s = stale();
      if (s) return s;
      if (e instanceof SyntaxError) throw new UpstreamError(response.status, L('Réponse illisible', 'Unreadable response'));
      throw new NetworkError(L('Connexion impossible', 'Connection failed'));
    }
    await this.opts.cache.set(url, data);
    return { data, stale: false, fetchedAt: (this.opts.now ?? Date.now)() };
  }
}

/** Build a query string, joining arrays with commas and dropping empty values. */
export function buildUrl(base: string, params: Record<string, string | number | boolean | (string | number)[] | undefined>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    const value = Array.isArray(v) ? v.join(',') : String(v);
    parts.push(`${k}=${encodeURIComponent(value).replace(/%2C/g, ',')}`);
  }
  return `${base}?${parts.join('&')}`;
}
