/**
 * Map loading bar (Nielsen #1, visibility of system status): a slim bar on the top edge of the map
 * that shows whenever something the user asked for is loading — layer, model, time step, level,
 * split view, basemap, radar or satellite frames, point-panel tabs.
 *
 * Every source reports to one reference-counted LoadingTracker with begin(key) / end(key); the bar
 * only reads the tracker. It complements the per-component indicators (legend, chips, skeletons),
 * it never replaces them, and error notices stay where they are.
 */
import { L } from '../i18n';
import { h } from './dom';

export interface LoadingSnapshot {
  /** At least one key is pending. */
  active: boolean;
  /** Parts finished and started since the bar last went idle (N of M). */
  done: number;
  total: number;
  /** A part of the current session failed. */
  error: boolean;
}

export interface LoadingTrackerOptions {
  /** A key still pending after this long is cleared and logged: a load must never stick. */
  safetyMs?: number;
  warn?: (message: string) => void;
}

interface Pending {
  count: number;
  timer: ReturnType<typeof setTimeout>;
}

export class LoadingTracker {
  private keys = new Map<string, Pending>();
  private done = 0;
  private total = 0;
  private error = false;
  private listeners = new Set<(s: LoadingSnapshot) => void>();
  private safetyMs: number;
  private warn: (message: string) => void;

  constructor(opts: LoadingTrackerOptions = {}) {
    this.safetyMs = opts.safetyMs ?? 60_000;
    this.warn = opts.warn ?? ((m) => console.warn(m));
  }

  /** Something started loading. Calls nest: each begin needs its own end. */
  begin(key: string): void {
    if (this.keys.size === 0) {
      // A new session: the N-of-M count and the error flag start over
      this.done = 0;
      this.total = 0;
      this.error = false;
    }
    const entry = this.keys.get(key);
    if (entry) clearTimeout(entry.timer);
    this.keys.set(key, { count: (entry?.count ?? 0) + 1, timer: setTimeout(() => this.expire(key), this.safetyMs) });
    this.total++;
    this.emit();
  }

  /** One begin of this key finished (successfully, superseded or aborted). Extra ends are ignored. */
  end(key: string): void {
    const entry = this.keys.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.count--;
    this.done++;
    if (entry.count <= 0) this.keys.delete(key);
    else entry.timer = setTimeout(() => this.expire(key), this.safetyMs);
    this.emit();
  }

  /** One begin of this key finished with an error the user should see. */
  fail(key: string): void {
    if (!this.keys.has(key)) return;
    this.error = true;
    this.end(key);
  }

  /** Run `work` under `key`: the key ends however the work settles (try/finally). */
  async track<T>(key: string, work: () => Promise<T>): Promise<T> {
    this.begin(key);
    let ok = false;
    try {
      const result = await work();
      ok = true;
      return result;
    } finally {
      if (ok) this.end(key);
      else this.fail(key);
    }
  }

  /** Number of pending begins across all keys. */
  get pending(): number {
    let n = 0;
    for (const e of this.keys.values()) n += e.count;
    return n;
  }

  isPending(key: string): boolean {
    return this.keys.has(key);
  }

  snapshot(): LoadingSnapshot {
    return { active: this.keys.size > 0, done: this.done, total: this.total, error: this.error };
  }

  subscribe(listener: (s: LoadingSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private expire(key: string) {
    const entry = this.keys.get(key);
    if (!entry) return;
    this.warn(`[kornog] loading "${key}" still pending after ${Math.round(this.safetyMs / 1000)} s: cleared`);
    this.done += entry.count;
    this.keys.delete(key);
    this.emit();
  }

  private emit() {
    const s = this.snapshot();
    for (const l of this.listeners) l(s);
  }
}

export interface LoadingBarOptions {
  /** Show only after this delay, so instant or cached loads never flash. */
  showDelayMs?: number;
  /** Once shown, stay at least this long. */
  minVisibleMs?: number;
  /** Announce to screen readers only when loading takes longer than this. */
  announceAfterMs?: number;
  /** Time at 100 % (or in the danger colour) before fading out. */
  holdMs?: number;
  /** Matches the CSS fade-out. */
  fadeMs?: number;
}

type Phase = 'idle' | 'waiting' | 'shown' | 'finishing';

/** The bar itself: reads a tracker, writes ARIA, never owns any loading state. */
export class LoadingBar {
  readonly el: HTMLElement;
  private fill: HTMLElement;
  private live: HTMLElement;
  private phase: Phase = 'idle';
  private shownAt = 0;
  private announced = false;
  private showTimer: ReturnType<typeof setTimeout> | undefined;
  private announceTimer: ReturnType<typeof setTimeout> | undefined;
  private finishTimer: ReturnType<typeof setTimeout> | undefined;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;
  private o: Required<LoadingBarOptions>;

  /** `busyTarget` gets aria-busy while loading (the map region). */
  constructor(tracker: LoadingTracker, private busyTarget: HTMLElement | null, opts: LoadingBarOptions = {}) {
    this.o = { showDelayMs: 150, minVisibleMs: 400, announceAfterMs: 1000, holdMs: 250, fadeMs: 300, ...opts };
    this.fill = h('div.loadbar__fill');
    this.el = h('div.loadbar', { role: 'progressbar', 'aria-label': L('Chargement de la carte', 'Loading the map'), 'aria-valuemin': '0', 'aria-valuemax': '100', hidden: true }, this.fill);
    // Kept outside the progressbar: a hidden bar must not silence the announcement
    this.live = h('p.sr-only', { 'aria-live': 'polite' });
    tracker.subscribe((s) => this.update(s));
  }

  /** Bar and its live region, to append together. */
  get nodes(): HTMLElement[] {
    return [this.el, this.live];
  }

  private update(s: LoadingSnapshot) {
    if (s.active) this.onActive(s);
    else this.onIdle(s);
  }

  private onActive(s: LoadingSnapshot) {
    this.busyTarget?.setAttribute('aria-busy', 'true');
    if (this.phase === 'idle' || this.phase === 'finishing') {
      // A new load while the previous one fades: take the bar back instead of flashing it
      const wasVisible = this.phase === 'finishing';
      this.clearTimers();
      this.el.dataset.state = 'loading';
      this.announced = false;
      if (wasVisible) this.reveal();
      else {
        this.phase = 'waiting';
        this.showTimer = setTimeout(() => this.reveal(), this.o.showDelayMs);
      }
      this.announceTimer = setTimeout(() => {
        this.announced = true;
        this.say(L('Chargement de la carte…', 'Loading the map…'));
      }, this.o.announceAfterMs);
    }
    this.setProgress(s);
  }

  private reveal() {
    this.phase = 'shown';
    this.shownAt = performance.now();
    this.el.hidden = false;
    this.el.classList.remove('is-leaving');
  }

  private onIdle(s: LoadingSnapshot) {
    this.busyTarget?.removeAttribute('aria-busy');
    if (this.phase === 'idle' || this.phase === 'finishing') return;
    clearTimeout(this.showTimer);
    clearTimeout(this.announceTimer);
    if (this.announced) this.say(s.error ? L('Le chargement de la carte a échoué.', 'The map failed to load.') : L('Carte chargée.', 'Map loaded.'));
    this.announced = false;
    if (this.phase === 'waiting' && !s.error) {
      // Fast load: nothing was shown, nothing to take away
      this.phase = 'idle';
      return;
    }
    // Shown, or failed: fill to the end (or turn to the danger colour), hold, then fade out
    const wasShown = this.phase === 'shown';
    this.phase = 'finishing';
    if (!wasShown) {
      this.shownAt = performance.now();
      this.el.hidden = false;
      this.el.classList.remove('is-leaving');
    }
    this.el.dataset.state = s.error ? 'error' : 'done';
    this.el.dataset.mode = 'determinate';
    this.el.setAttribute('aria-valuenow', '100');
    this.el.style.setProperty('--loadbar-progress', '1');
    const left = Math.max(0, this.o.minVisibleMs - (performance.now() - this.shownAt));
    const hold = s.error ? Math.max(this.o.holdMs, 1200) : this.o.holdMs;
    this.finishTimer = setTimeout(() => {
      this.el.classList.add('is-leaving');
      this.hideTimer = setTimeout(() => {
        this.phase = 'idle';
        this.el.hidden = true;
        this.el.classList.remove('is-leaving');
        delete this.el.dataset.state;
      }, this.o.fadeMs);
    }, Math.max(left, hold));
  }

  /** Determinate when the session has several parts (N of M), indeterminate otherwise. */
  private setProgress(s: LoadingSnapshot) {
    if (s.total >= 2) {
      // Never show 100 % while something is still pending
      const p = Math.min(0.95, Math.max(0.05, s.done / s.total));
      this.el.dataset.mode = 'determinate';
      this.el.setAttribute('aria-valuenow', String(Math.round(p * 100)));
      this.el.setAttribute('aria-valuetext', L(`${s.done} sur ${s.total} éléments chargés`, `${s.done} of ${s.total} items loaded`));
      this.el.style.setProperty('--loadbar-progress', String(p));
    } else {
      this.el.dataset.mode = 'indeterminate';
      this.el.removeAttribute('aria-valuenow');
      this.el.removeAttribute('aria-valuetext');
      this.el.style.removeProperty('--loadbar-progress');
    }
  }

  private say(text: string) {
    this.live.textContent = '';
    setTimeout(() => (this.live.textContent = text), 50);
  }

  private clearTimers() {
    for (const t of [this.showTimer, this.announceTimer, this.finishTimer, this.hideTimer]) clearTimeout(t);
  }
}
