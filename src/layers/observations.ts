/**
 * Radar and satellite loops over the forecast map. When the app state asks for observations, the
 * sources covering the view centre are offered, the finest one is shown by default, and its recent
 * frames are added as raster layers (one per frame, toggled by opacity so the loop is preloaded).
 * The loop control lives in `el`; the orchestrator mounts it above the timeline.
 */
import { L } from '../i18n';
import type { Map as MapLibreMap, MapSourceDataEvent } from 'maplibre-gl';
import type { AppContext } from '../app';
import type { AppState } from '../state/store';
import { withTimeout } from '../data/timeout';
import { h, icon, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import '../styles/observations.css';
import {
  formatAge,
  formatFrameTime,
  loadFrames,
  rasterSpec,
  sourcesAt,
  type FrameIO,
  type ObsFrame,
  type ObsKind,
  type ObsSource
} from './observation-sources';

const PREFIX = 'obs-';
const OPACITY = 0.85;
const FRAME_MS = 700;
/** Ticks the loop rests on its newest frame before starting over. */
const END_HOLD_TICKS = 2;
/** Tile errors, with no tile loaded yet, after which a source counts as down. */
const TILE_ERRORS_BEFORE_FALLBACK = 8;

const KIND_LABEL: Record<ObsKind, string> = { radar: 'radar', satellite: 'satellite' };

/** A stalled availability document or probe must fail so the cached promise is dropped and the next source is tried. */
const IO_TIMEOUT_MS = 10_000;
/** How long a source's frame list is trusted before it is read again. */
export const FRAME_CACHE_MS = 5 * 60_000;

export const frameIO: FrameIO = {
  async fetchText(url) {
    const r = await fetch(url, { signal: withTimeout(undefined, IO_TIMEOUT_MS) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  },
  now: () => new Date(),
  async probe(url) {
    try {
      return (await fetch(url, { method: 'HEAD', signal: withTimeout(undefined, IO_TIMEOUT_MS) })).ok;
    } catch {
      return false;
    }
  }
};

/** Availability documents are kept for FRAME_CACHE_MS per source; a failure is forgotten so a retry can work. */
const frameCache = new Map<string, { at: number; promise: Promise<ObsFrame[]> }>();
export function framesFor(
  source: ObsSource,
  loader: (s: ObsSource) => Promise<ObsFrame[]> = (s) => loadFrames(s, frameIO),
  now: () => number = Date.now
): Promise<ObsFrame[]> {
  const hit = frameCache.get(source.id);
  if (hit && now() - hit.at < FRAME_CACHE_MS) return hit.promise;
  const entry = { at: now(), promise: loader(source) };
  frameCache.set(source.id, entry);
  entry.promise.catch(() => {
    if (frameCache.get(source.id) === entry) frameCache.delete(source.id);
  });
  return entry.promise;
}

export class Observations {
  readonly el: HTMLElement;
  private map: MapLibreMap | null;
  private kind: ObsKind | null = null;
  private offered: ObsSource[] = [];
  private source: ObsSource | null = null;
  private frames: ObsFrame[] = [];
  private index = 0;
  private playing = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private ageTimer: ReturnType<typeof setInterval> | undefined;
  private refreshTimer: ReturnType<typeof setInterval> | undefined;
  /** A refresh tick fell in a hidden tab: run it as soon as the tab is visible again. */
  private refreshDue = false;
  private hold = 0;
  private token = 0;
  private failed = new Set<string>();
  private tileErrors = 0;
  private tilesLoaded = 0;

  private select: HTMLSelectElement;
  private summary: HTMLElement;
  private attribution: HTMLElement;
  private prevBtn: HTMLButtonElement;
  private playBtn: HTMLButtonElement;
  private nextBtn: HTMLButtonElement;
  private slider: HTMLInputElement;
  private clock: HTMLElement;
  private age: HTMLElement;
  private forecastTag: HTMLElement;
  private message: HTMLElement;
  private live: HTMLElement;

  constructor(private ctx: AppContext, private beforeId: string) {
    this.map = ctx.map;
    const selectId = uid('obs-source');
    this.select = h('select.select.obs__select', { id: selectId, onchange: () => this.pick(this.select.value) });
    this.summary = h('p.obs__summary');
    this.attribution = h('p.obs__attribution');
    this.prevBtn = h('button.btn.btn--icon', { type: 'button', 'aria-label': L('Image précédente', 'Previous image'), onclick: () => this.step(-1) }, icon(ICONS.prev));
    this.playBtn = h('button.btn.btn--icon', { type: 'button', onclick: () => this.toggle() }, icon(ICONS.play));
    this.nextBtn = h('button.btn.btn--icon', { type: 'button', 'aria-label': L('Image suivante', 'Next image'), onclick: () => this.step(1) }, icon(ICONS.next));
    this.slider = h('input.obs__slider', {
      type: 'range',
      min: '0',
      max: '0',
      step: '1',
      value: '0',
      'aria-label': L('Image affichée', 'Image shown'),
      oninput: () => {
        this.pause();
        this.show(Number(this.slider.value), true);
      }
    });
    this.clock = h('span.obs__clock');
    this.age = h('span.obs__age');
    this.forecastTag = h('span.obs__forecast', { hidden: true }, L('prévision', 'forecast'));
    this.message = h('p.obs__message', { role: 'status', hidden: true });
    this.live = h('p.sr-only', { 'aria-live': 'polite' });

    this.el = h(
      'section.obs.surface',
      { 'aria-label': L('Observations radar et satellite', 'Radar and satellite observations'), hidden: true },
      h(
        'div.obs__head',
        null,
        h('label.obs__label', { for: selectId }, 'Source'),
        this.select,
        h('div.obs__time', null, this.clock, this.forecastTag, this.age)
      ),
      h('div.obs__controls', null, this.prevBtn, this.playBtn, this.nextBtn, this.slider),
      this.summary,
      this.attribution,
      this.message,
      this.live
    );
    this.setPlayButton();
    this.setEnabled(false);

    ctx.store.on(['obs'], (s) => this.onObs(s));
    if (this.map) {
      this.map.on('moveend', () => this.onMove());
      this.map.on('error', (e) => this.onMapError(e as unknown as { sourceId?: string }));
      this.map.on('sourcedata', (e: MapSourceDataEvent) => {
        if (this.source && e.tile && e.sourceId?.startsWith(this.prefixFor(this.source))) this.tilesLoaded++;
      });
    }
    this.onObs(ctx.store.get());
  }

  /* ---------- State ---------- */

  private onObs(s: Readonly<AppState>) {
    const kind = s.obs === 'none' || !this.map ? null : s.obs;
    if (kind === this.kind) return;
    this.kind = kind;
    this.failed.clear();
    this.source = null;
    if (!kind) {
      this.token++;
      this.pause();
      clearInterval(this.ageTimer);
      this.stopRefresh();
      this.removeLayers();
      this.frames = [];
      this.el.hidden = true;
      return;
    }
    this.el.hidden = false;
    clearInterval(this.ageTimer);
    this.ageTimer = setInterval(() => this.renderTime(), 60_000);
    this.startRefresh();
    this.refreshOffer();
  }

  /* ---------- Refresh of an open loop ---------- */

  private startRefresh() {
    this.stopRefresh();
    this.refreshTimer = setInterval(() => this.refreshTick(), FRAME_CACHE_MS);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  private stopRefresh() {
    clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
    this.refreshDue = false;
    document.removeEventListener('visibilitychange', this.onVisibility);
  }

  private onVisibility = () => {
    if (!document.hidden && this.refreshDue) this.refreshTick();
  };

  /** No request from a hidden tab: the refresh is remembered and runs when the tab is shown again. */
  private refreshTick() {
    if (!this.kind) return;
    if (document.hidden) {
      this.refreshDue = true;
      return;
    }
    this.refreshDue = false;
    void this.refreshFrames();
  }

  /** Ask the current source for its frames again; reload the loop only when a newer frame exists. */
  private async refreshFrames() {
    const source = this.source;
    const token = this.token;
    if (!source || !this.frames.length) return;
    // The cache entry may be a few ms younger than the interval: force a real re-read
    frameCache.delete(source.id);
    let frames: ObsFrame[];
    try {
      frames = await framesFor(source);
    } catch {
      return; // keep the loop on screen; the next tick tries again
    }
    if (token !== this.token || this.source !== source || !frames.length) return;
    const newest = frames[frames.length - 1].time.getTime();
    if (newest === this.frames[this.frames.length - 1]?.time.getTime()) return;
    const wasPlaying = this.playing;
    this.token++;
    this.pause();
    this.removeLayers();
    this.tileErrors = 0;
    this.tilesLoaded = 0;
    this.applyFrames(source, frames);
    if (wasPlaying) this.play();
  }

  private onMove() {
    if (this.kind) this.refreshOffer();
  }

  /** Recompute the sources covering the centre; switch only when the shown one no longer covers it. */
  private refreshOffer() {
    if (!this.map || !this.kind) return;
    const c = this.map.getCenter();
    this.offered = sourcesAt(this.kind, c.lng, c.lat);
    if (!this.source || !this.offered.includes(this.source)) {
      const next = this.offered.find((s) => !this.failed.has(s.id));
      if (next) {
        this.showMessage(null);
        void this.load(next);
      } else {
        this.token++;
        this.pause();
        this.source = null;
        this.removeLayers();
        this.frames = [];
        this.setEnabled(false);
        this.renderTime();
        this.showMessage(
          this.offered.length
            ? L('Aucune source ne répond pour cette zone pour le moment.', 'No source is answering for this area at the moment.')
            : L(`Aucune source ${KIND_LABEL[this.kind]} ne couvre le centre de la carte.`, `No ${KIND_LABEL[this.kind]} source covers the centre of the map.`),
          'error'
        );
      }
    }
    this.renderSelect();
  }

  private pick(id: string) {
    const source = this.offered.find((s) => s.id === id);
    if (source && source !== this.source) {
      this.failed.delete(source.id);
      this.showMessage(null);
      void this.load(source);
    }
  }

  /** Load a source's frames, reported to the map loading bar (radar, satellite). */
  private async load(source: ObsSource) {
    this.ctx.loading.begin('obs');
    let outcome: 'error' | void = undefined;
    try {
      outcome = await this.loadNow(source);
    } finally {
      if (outcome === 'error') this.ctx.loading.fail('obs');
      else this.ctx.loading.end('obs');
    }
  }

  private async loadNow(source: ObsSource): Promise<'error' | void> {
    const token = ++this.token;
    this.pause();
    this.removeLayers();
    this.source = source;
    this.frames = [];
    this.tileErrors = 0;
    this.tilesLoaded = 0;
    this.setEnabled(false);
    this.renderSelect();
    this.renderSource();
    this.clock.textContent = L('Chargement…', 'Loading…');
    this.age.textContent = '';
    this.forecastTag.hidden = true;
    let frames: ObsFrame[];
    try {
      frames = await framesFor(source);
    } catch {
      if (token !== this.token) return;
      this.fail(source, L(`${source.name} ne répond pas pour le moment.`, `${source.name} is not answering at the moment.`));
      // A fallback source took over (and reports itself): only a dead end is a failure
      return this.source ? undefined : 'error';
    }
    if (token !== this.token) return;
    if (!frames.length) {
      this.fail(source, L(`${source.name} n’annonce aucune image récente.`, `${source.name} lists no recent image.`));
      return this.source ? undefined : 'error';
    }
    this.applyFrames(source, frames);
    if (frames.length > 1 && !this.ctx.settings.reducedMotion()) this.play();
  }

  /** Show a frame list: layers added, slider sized, newest observed frame selected. */
  private applyFrames(source: ObsSource, frames: ObsFrame[]) {
    this.frames = frames;
    // Start on the newest observed frame, not on a nowcast.
    let start = frames.length - 1;
    while (start > 0 && frames[start].forecast) start--;
    this.index = start;
    this.addLayers(source, frames);
    this.trackTiles();
    this.slider.max = String(frames.length - 1);
    this.setEnabled(frames.length > 1);
    this.show(start, false);
  }

  /** The source is down: say so, and move to the next covering source if there is one. */
  private fail(source: ObsSource, reason: string) {
    this.failed.add(source.id);
    this.pause();
    this.removeLayers();
    this.frames = [];
    this.source = null;
    const next = this.offered.find((s) => !this.failed.has(s.id));
    if (next) {
      this.showMessage(L(`${reason} Images ${next.name} affichées à la place.`, `${reason} Showing ${next.name} images instead.`), 'warning');
      void this.load(next);
    } else {
      this.setEnabled(false);
      this.renderSelect();
      this.renderTime();
      this.showMessage(L(`${reason} Aucune autre source ne couvre cette zone.`, `${reason} No other source covers this area.`), 'error');
    }
  }

  private onMapError(e: { sourceId?: string }) {
    const source = this.source;
    if (!source || !e.sourceId?.startsWith(this.prefixFor(source))) return;
    this.tileErrors++;
    if (this.tilesLoaded === 0 && this.tileErrors >= TILE_ERRORS_BEFORE_FALLBACK) {
      frameCache.delete(source.id);
      this.fail(source, L(`Les images ${source.name} ne se chargent pas.`, `The ${source.name} images are not loading.`));
    }
  }

  /* ---------- Map layers ---------- */

  private prefixFor(source: ObsSource) {
    return `${PREFIX}${source.id}-`;
  }

  private addLayers(source: ObsSource, frames: ObsFrame[]) {
    const map = this.map;
    if (!map) return;
    const before = map.getLayer(this.beforeId) ? this.beforeId : undefined;
    frames.forEach((frame, i) => {
      const id = `${this.prefixFor(source)}${i}`;
      map.addSource(id, rasterSpec(source, frame));
      map.addLayer(
        { id, type: 'raster', source: id, paint: { 'raster-opacity': i === this.index ? OPACITY : 0, 'raster-fade-duration': 0 } },
        before
      );
    });
  }

  /**
   * The frame list is only the first half of the wait: the images themselves arrive as tiles.
   * Keep the loading bar up until the map has drawn them (its next idle), begun before the 'obs'
   * key ends so the bar does not blink between the two.
   */
  private trackTiles() {
    const map = this.map;
    if (!map) return;
    this.ctx.loading.begin('obs-tiles');
    map.once('idle', () => this.ctx.loading.end('obs-tiles'));
  }

  private removeLayers() {
    const map = this.map;
    if (!map) return;
    const style = map.getStyle?.();
    if (!style) return;
    for (const l of style.layers) if (l.id.startsWith(PREFIX)) map.removeLayer(l.id);
    for (const id of Object.keys(style.sources)) if (id.startsWith(PREFIX)) map.removeSource(id);
  }

  /* ---------- Loop ---------- */

  private show(i: number, announce: boolean) {
    if (!this.source || !this.frames.length) return;
    const n = this.frames.length;
    const next = ((i % n) + n) % n;
    const map = this.map;
    if (map) {
      const prefix = this.prefixFor(this.source);
      if (map.getLayer(`${prefix}${this.index}`)) map.setPaintProperty(`${prefix}${this.index}`, 'raster-opacity', 0);
      if (map.getLayer(`${prefix}${next}`)) map.setPaintProperty(`${prefix}${next}`, 'raster-opacity', OPACITY);
    }
    this.index = next;
    this.slider.value = String(next);
    this.renderTime();
    if (announce) this.live.textContent = this.frameText();
  }

  private step(delta: number) {
    this.pause();
    this.show(this.index + delta, true);
  }

  private toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  private play() {
    if (this.playing || this.frames.length < 2) return;
    this.playing = true;
    this.hold = 0;
    this.timer = setInterval(() => {
      if (this.index === this.frames.length - 1 && this.hold < END_HOLD_TICKS) {
        this.hold++;
        return;
      }
      this.hold = 0;
      this.show(this.index + 1, false);
    }, FRAME_MS);
    this.setPlayButton();
  }

  private pause() {
    if (!this.playing) return;
    this.playing = false;
    clearInterval(this.timer);
    this.setPlayButton();
  }

  /* ---------- Rendering ---------- */

  private frameText(): string {
    const f = this.frames[this.index];
    if (!f) return '';
    const [at, age] = [formatFrameTime(f.time), formatAge(f.time, new Date())];
    return f.forecast ? L(`Prévision de ${at}, ${age}`, `Forecast for ${at}, ${age}`) : L(`Image de ${at}, ${age}`, `Image from ${at}, ${age}`);
  }

  private renderTime() {
    const f = this.frames[this.index];
    if (!f) {
      this.clock.textContent = this.source ? L('Chargement…', 'Loading…') : L('Aucune image', 'No image');
      this.age.textContent = '';
      this.forecastTag.hidden = true;
      this.slider.removeAttribute('aria-valuetext');
      return;
    }
    this.clock.textContent = formatFrameTime(f.time);
    this.age.textContent = formatAge(f.time, new Date());
    this.forecastTag.hidden = !f.forecast;
    this.slider.setAttribute('aria-valuetext', this.frameText());
  }

  private renderSelect() {
    const current = this.source?.id ?? '';
    this.select.replaceChildren(
      ...this.offered.map((s) =>
        h('option', { value: s.id, selected: s.id === current }, this.failed.has(s.id) ? L(`${s.name} (indisponible)`, `${s.name} (unavailable)`) : s.name)
      )
    );
    this.select.value = current;
    this.select.disabled = this.offered.length < 2;
  }

  private renderSource() {
    const s = this.source;
    this.summary.textContent = s?.summary ?? '';
    // Attribution strings are authored in observation-sources.ts, never taken from a response.
    this.attribution.innerHTML = s ? L(`Source : ${s.attribution}`, `Source: ${s.attribution}`) : '';
  }

  private setPlayButton() {
    this.playBtn.replaceChildren(icon(this.playing ? ICONS.pause : ICONS.play));
    this.playBtn.setAttribute('aria-label', this.playing ? L('Mettre l’animation en pause', 'Pause the animation') : L('Lire l’animation', 'Play the animation'));
  }

  private setEnabled(on: boolean) {
    for (const el of [this.prevBtn, this.playBtn, this.nextBtn, this.slider]) el.disabled = !on;
  }

  private showMessage(text: string | null, kind: 'warning' | 'error' = 'warning') {
    this.message.hidden = !text;
    this.message.textContent = text ?? '';
    this.message.dataset.kind = kind;
  }
}
