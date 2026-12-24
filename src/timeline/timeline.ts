/**
 * The timeline, drawn like barograph paper: an hour ruler with day labels, night bands for the
 * place at the map centre, the "now" mark and the seam where an older run takes over. Play is the
 * one emphasised control. The ruler is a slider: ←/→ one step, PageUp/PageDown one day, Home/End.
 */
import { L, LOCALE } from '../i18n';
import type { AppContext } from '../app';
import { runSeams, type Step } from '../data/runs';
import type { MapStatus, WeatherController } from '../layers/controller';
import { debounced, h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { nightIntervals } from './sun';

const SVG = 'http://www.w3.org/2000/svg';
const PLAY_MS = 900;
/** A drag or key repeat moves the thumb at once but loads the field only once it settles. */
const COMMIT_MS = 150;

const dayFmt = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric' });
const longFmt = new Intl.DateTimeFormat(LOCALE, { weekday: 'long', day: 'numeric', month: L<'long' | 'short'>('long', 'short'), hour: '2-digit', minute: '2-digit' });
const shortFmt = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const runFmt = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', timeZone: 'UTC' });
const savedFmt = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** The readout's date: full on wide screens (« Samedi 19 décembre à 19:00 »), short on narrow ones (« sam. 19 déc. 19:00 »). */
export function formatStepTime(time: Date, narrow: boolean): string {
  if (narrow) return shortFmt.format(time).replace(/,/g, '');
  const text = longFmt.format(time);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Hours to the next step (to the one before at the end): what « Pas suivant » moves by. */
export function stepHours(steps: readonly Step[], i: number): number | null {
  const [a, b] = steps[i + 1] ? [steps[i], steps[i + 1]] : [steps[i - 1], steps[i]];
  return a && b ? Math.round((b.time.getTime() - a.time.getTime()) / 3_600_000) : null;
}

export function relativeLabel(time: Date, now = new Date()): string {
  const hours = Math.round((time.getTime() - now.getTime()) / 3_600_000);
  if (hours === 0) return L('maintenant', 'now');
  const abs = Math.abs(hours);
  const span = abs < 48 ? `${abs} h` : L(`${Math.round(abs / 24)} jours`, `${Math.round(abs / 24)} days`);
  return hours > 0 ? L(`dans ${span}`, `in ${span}`) : L(`il y a ${span}`, `${span} ago`);
}

const HOUR = 3_600_000;

/**
 * The timeline on « now », as long as its step is still the nearest: said as on the tile of a place,
 * « Maintenant, 3 h ». A map every three hours is often of another hour, which is told beside it as
 * the map's. null: the step is not now, or no longer.
 */
export function nowWords(step: Step, everyH: number | null, now: number): { title: string; map: string; at: Date } | null {
  const t = step.time.getTime();
  if (Math.abs(t - now) > (Math.max(1, everyH ?? 1) * HOUR) / 2) return null;
  // The nearest hour, the earlier of two as near: the one the tile shows
  const at = new Date(Math.ceil(now / HOUR - 0.5) * HOUR);
  const hour = L(`${step.time.getHours()} h`, `${String(step.time.getHours()).padStart(2, '0')}:00`);
  return at.getTime() === t ? { title: L(`Maintenant, ${hour}`, `Now, ${hour}`), map: '', at } : { title: L('Maintenant', 'Now'), map: L(`carte de ${hour}`, `map for ${hour}`), at };
}

/**
 * Time spans (UTC ms) of the downloaded window: each stored step covers half the way to its
 * neighbours, so adjoining steps join and a missing one leaves a gap.
 */
export function offlineSpans(steps: readonly Step[], stored: readonly number[]): [number, number][] {
  const have = new Set(stored);
  const spans: [number, number][] = [];
  for (let i = 0; i < steps.length; i++) {
    const t = steps[i].time.getTime();
    if (!have.has(t)) continue;
    const from = (t + (steps[i - 1]?.time.getTime() ?? t)) / 2;
    const to = (t + (steps[i + 1]?.time.getTime() ?? t)) / 2;
    const previous = spans[spans.length - 1];
    if (previous && previous[1] === from) previous[1] = to;
    else spans.push([from, to]);
  }
  return spans;
}

export class Timeline {
  readonly el: HTMLElement;
  private ruler: HTMLElement;
  private svgEl: SVGSVGElement;
  private playBtn: HTMLButtonElement;
  private timeLabel: HTMLElement;
  /** Narrow screens get a shorter date so the readout is never truncated. */
  private narrow = matchMedia('(max-width: 767px), (pointer: coarse) and (max-height: 500px)');
  /** Called with the hour on screen, at once while the thumb moves. */
  onTime: ((time: Date | null) => void) | null = null;
  private relLabel: HTMLElement;
  private runLabel: HTMLElement;
  private stepLabel = h('span.timeline__step');
  private steps: Step[] = [];
  /** End of the chosen model's forecast when the ruler goes beyond it (UTC ms), with its label. */
  private horizon: { end: number; label: string } | null = null;
  private index = -1;
  /** Downloaded steps drawn on the ruler, to redraw only when they change. */
  private stored = '';
  private playing = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private status: MapStatus | null = null;
  private dragging = false;
  /** Size of the ruler when it was last drawn: measuring it while the thumb moves would hold the page. */
  private size = { width: 0, height: 0 };
  /** Index waiting to be committed to the store while dragging or holding a key. */
  private pendingIndex: number | null = null;
  private commit = debounced(() => {
    const i = this.pendingIndex;
    this.pendingIndex = null;
    const step = i === null ? undefined : this.steps[i];
    if (step) this.ctx.store.update({ time: step.time.toISOString() });
  }, COMMIT_MS);

  constructor(private ctx: AppContext, controller: WeatherController) {
    this.playBtn = h('button.btn.timeline__play', { type: 'button', 'aria-label': L('Lancer l’animation', 'Play the animation'), onclick: () => this.toggle() }, icon(ICONS.play));
    const prev = h('button.btn.btn--icon', { type: 'button', 'aria-label': L('Pas précédent', 'Previous step'), onclick: () => this.step(-1) }, icon(ICONS.prev));
    const next = h('button.btn.btn--icon', { type: 'button', 'aria-label': L('Pas suivant', 'Next step'), onclick: () => this.step(1) }, icon(ICONS.next));
    this.timeLabel = h('span.timeline__time', null, '—');
    this.narrow.addEventListener('change', () => this.updateReadout());
    this.relLabel = h('span.timeline__rel', null, '');
    this.runLabel = h('span.timeline__run', null, '');
    this.svgEl = svg('svg', { class: 'timeline__svg', 'aria-hidden': 'true' });
    this.ruler = h(
      'div.timeline__ruler',
      {
        role: 'slider',
        tabindex: 0,
        'aria-label': L('Heure de la prévision', 'Forecast time'),
        'aria-valuemin': 0,
        'aria-valuemax': 0,
        'aria-valuenow': 0,
        onkeydown: (e: KeyboardEvent) => this.onKey(e),
        onpointerdown: (e: PointerEvent) => this.onPointer(e, 'down'),
        onpointermove: (e: PointerEvent) => this.onPointer(e, 'move'),
        onpointerup: (e: PointerEvent) => this.onPointer(e, 'up'),
        onkeyup: () => this.commit.flush(),
        onpointercancel: () => {
          this.dragging = false;
          this.commit.flush();
        }
      },
      this.svgEl
    );
    this.el = h(
      'section.timeline.surface',
      { 'aria-label': L('Frise temporelle', 'Timeline') },
      h('div.timeline__controls', null, this.playBtn, prev, next),
      h('div.timeline__readout', null, this.timeLabel, h('span.timeline__sub', null, this.relLabel, this.stepLabel, this.runLabel)),
      this.ruler
    );

    controller.subscribe((s) => this.onStatus(s));
    new ResizeObserver(() => this.draw()).observe(this.ruler);
    ctx.store.on(['lat', 'lon'], () => this.draw());
    document.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if (e.key === ' ' && !t.closest('input, textarea, select, button, [role="slider"], [role="tab"], [contenteditable]')) {
        e.preventDefault();
        this.toggle();
      }
    });
    // « Now » moves on under a step that does not
    setInterval(() => this.updateReadout(), 60_000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.pause();
      else this.updateReadout();
    });
  }

  private onStatus(s: MapStatus) {
    this.status = s;
    this.el.classList.toggle('is-offline', !!s.offline);
    const stored = s.offline?.steps.join() ?? '';
    // The ruler spans the chosen model and, beyond its end, the models that take over
    const steps = s.timeline.length ? s.timeline : s.steps;
    const horizon = s.horizonEnd === undefined ? null : { end: s.horizonEnd, label: L(`fin ${s.chosen.short}`, `end of ${s.chosen.short}`) };
    const changed = steps !== this.steps || horizon?.end !== this.horizon?.end || horizon?.label !== this.horizon?.label || stored !== this.stored;
    this.stored = stored;
    this.steps = steps;
    this.horizon = horizon;
    // A status for an older commit must not pull the thumb back while the user is still moving it
    if (this.pendingIndex === null) this.index = s.timeline.length ? s.timelineIndex : s.stepIndex;
    if (changed) this.draw();
    else this.drawThumb();
    this.updateReadout();
    if (this.playing && s.kind === 'ready') this.scheduleNext();
    if (s.kind === 'unavailable' || s.kind === 'error') this.pause();
  }

  private updateReadout() {
    const step = this.steps[this.index];
    const hours = stepHours(this.steps, this.index);
    // While the thumb moves, or on an hour chosen by hand, the step says its date
    const now = step && this.pendingIndex === null && this.ctx.store.get().time === null ? nowWords(step, hours, Date.now()) : null;
    this.el.classList.toggle('is-now', !!now);
    this.onTime?.(now?.at ?? step?.time ?? null);
    this.ruler.setAttribute('aria-valuemax', String(Math.max(0, this.steps.length - 1)));
    this.ruler.setAttribute('aria-valuenow', String(Math.max(0, this.index)));
    if (!step) {
      this.timeLabel.textContent = '—';
      this.relLabel.textContent = '';
      this.stepLabel.textContent = '';
      this.runLabel.textContent = '';
      this.ruler.setAttribute('aria-valuetext', L('Aucune donnée', 'No data'));
      return;
    }
    // The step comes from the model: said when it is not the hour one expects
    const every = hours !== null && hours > 1 ? hours : null;
    this.timeLabel.textContent = now ? now.title : formatStepTime(step.time, this.narrow.matches);
    this.relLabel.textContent = now ? now.map : relativeLabel(step.time);
    this.stepLabel.textContent = !every ? '' : now?.map ? L(`une toutes les ${every} h`, `one every ${every} h`) : L(`une carte toutes les ${every} h`, `a map every ${every} h`);
    // The download time only belongs to a step that is actually in the saved region
    const offline = this.status?.offline;
    const saved = offline?.steps.includes(step.time.getTime()) ? L(` · téléchargée le ${savedFmt.format(offline.savedAt)}`, ` · downloaded ${savedFmt.format(offline.savedAt)}`) : '';
    this.runLabel.textContent = L(`prévision du ${runFmt.format(step.run)} UTC${saved}`, `forecast of ${runFmt.format(step.run)} UTC${saved}`);
    this.ruler.setAttribute('aria-valuetext', now ? [now.title, now.map].filter(Boolean).join(', ') : `${longFmt.format(step.time)}, ${relativeLabel(step.time)}`);
  }

  /** Position of a time on the ruler, 0..width. */
  private x(t: number, width: number): number {
    const a = this.steps[0].time.getTime();
    const b = this.steps[this.steps.length - 1].time.getTime();
    return ((t - a) / (b - a || 1)) * width;
  }

  private draw() {
    const svgEl = this.svgEl;
    while (svgEl.firstChild) svgEl.firstChild.remove();
    const width = this.ruler.clientWidth;
    const height = this.ruler.clientHeight;
    this.size = { width, height };
    // Folded away, or too low to hold the day labels
    if (!width || height < 20 || this.steps.length < 2) return;
    svgEl.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svgEl.setAttribute('width', String(width));
    svgEl.setAttribute('height', String(height));
    const a = this.steps[0].time.getTime();
    const b = this.steps[this.steps.length - 1].time.getTime();
    const { lat, lon } = this.ctx.store.get();
    const base = height - 14;

    // Night bands
    for (const [s, e] of nightIntervals(a, b, lat, lon)) {
      svgEl.append(svg('rect', { class: 'tl-night', x: this.x(s, width), y: 0, width: Math.max(1, this.x(e, width) - this.x(s, width)), height: base }));
    }
    // Beyond the chosen model's horizon: shaded, with a mark saying where it stops
    if (this.horizon && this.horizon.end > a && this.horizon.end < b) {
      const x = this.x(this.horizon.end, width);
      svgEl.append(svg('rect', { class: 'tl-beyond', x, y: 0, width: Math.max(1, width - x), height: base }));
      svgEl.append(svg('line', { class: 'tl-horizon', x1: x, x2: x, y1: 0, y2: base }));
      if (width >= 360) {
        const left = width - x < this.horizon.label.length * 6 + 8;
        const label = svg('text', { class: 'tl-horizon-label', x: left ? x - 4 : x + 4, y: 22, 'text-anchor': left ? 'end' : 'start' });
        label.textContent = this.horizon.label;
        svgEl.append(label);
      }
    }
    // Hour ticks and day labels (local time)
    const pxPerHour = width / ((b - a) / 3_600_000);
    const tickEvery = pxPerHour >= 6 ? 1 : pxPerHour >= 2 ? 3 : 6;
    // Day labels: full « dim. 20 » when there is room, the day number alone when tight, never overlapping
    const pxPerDay = pxPerHour * 24;
    const labelWidth = pxPerDay >= 58 ? 52 : 18;
    let lastLabel = -Infinity;
    const first = new Date(a);
    first.setMinutes(0, 0, 0);
    for (let t = first.getTime(); t <= b; t += 3_600_000) {
      if (t < a) continue;
      const d = new Date(t);
      const hr = d.getHours();
      if (hr % tickEvery !== 0) continue;
      const x = this.x(t, width);
      const major = hr === 0;
      const mid = hr % 6 === 0;
      svgEl.append(svg('line', { class: major ? 'tl-tick tl-tick--day' : 'tl-tick', x1: x, x2: x, y1: major ? 0 : mid ? base - 9 : base - 5, y2: base }));
      if (major) {
        const label = svg('text', { class: 'tl-day', x: x + 3, y: height - 2 });
        label.textContent = labelWidth > 20 ? dayFmt.format(d) : String(d.getDate());
        if (x + labelWidth < width && x - lastLabel >= labelWidth + 6) {
          svgEl.append(label);
          lastLabel = x;
        }
      }
    }
    svgEl.append(svg('line', { class: 'tl-base', x1: 0, x2: width, y1: base, y2: base }));
    // Downloaded window, while offline
    for (const [from, to] of offlineSpans(this.steps, this.status?.offline?.steps ?? [])) {
      const x = this.x(from, width);
      svgEl.append(svg('rect', { class: 'tl-offline', x, y: base - 4, width: Math.max(2, this.x(to, width) - x), height: 4, style: 'fill: var(--color-accent-fill)' }));
    }
    // Run seams
    for (const i of runSeams(this.steps)) {
      // The horizon mark already says that another model takes over here
      if (this.horizon && this.steps[i - 1].time.getTime() === this.horizon.end) continue;
      const x = this.x(this.steps[i].time.getTime(), width);
      svgEl.append(svg('line', { class: 'tl-seam', x1: x, x2: x, y1: 2, y2: base }));
      // Label on the side with room; dropped when the ruler is too narrow for it
      const text = L(`prévision du ${runFmt.format(this.steps[i].run)}`, `forecast of ${runFmt.format(this.steps[i].run)} UTC`);
      const room = text.length * 6;
      if (width < 360) continue;
      const left = x + 4 + room > width;
      const label = svg('text', { class: 'tl-seam-label', x: left ? x - 4 : x + 4, y: 11, 'text-anchor': left ? 'end' : 'start' });
      label.textContent = text;
      svgEl.append(label);
    }
    // Now
    const now = Date.now();
    if (now >= a && now <= b) {
      const x = this.x(now, width);
      svgEl.append(svg('line', { class: 'tl-now', x1: x, x2: x, y1: 0, y2: base }));
    }
    // Thumb
    svgEl.append(svg('g', { class: 'tl-thumb' }));
    this.drawThumb();
  }

  private drawThumb() {
    const g = this.svgEl.querySelector('.tl-thumb');
    const step = this.steps[this.index];
    if (!g || !step) return;
    while (g.firstChild) g.firstChild.remove();
    const { width, height } = this.size;
    const base = height - 14;
    const x = this.x(step.time.getTime(), width);
    g.append(svg('line', { class: 'tl-thumb-line', x1: x, x2: x, y1: 0, y2: base }));
    g.append(svg('path', { class: 'tl-thumb-head', d: `M${x - 6},0 L${x + 6},0 L${x},8 Z` }));
    const loading = this.status?.kind === 'loading' || this.status?.kind === 'resolving';
    this.el.classList.toggle('is-loading', loading);
  }

  /** `defer` updates the thumb now and the store after a short pause (drag, key repeat). */
  private setIndex(i: number, announce = false, defer = false) {
    if (!this.steps.length) return;
    const index = Math.max(0, Math.min(this.steps.length - 1, i));
    if (index === this.index) return;
    this.index = index;
    this.drawThumb();
    this.updateReadout();
    this.pendingIndex = index;
    this.commit();
    if (!defer) this.commit.flush();
    if (announce) this.ctx.announce(this.ruler.getAttribute('aria-valuetext') ?? '');
  }

  step(delta: number): void {
    this.pause();
    this.setIndex(this.index + delta);
  }

  /** Index of the step about `hours` away from the current one (steps can be 1, 3 or 6 h apart). */
  private offsetBy(hours: number): number {
    const t = this.steps[this.index].time.getTime() + hours * 3_600_000;
    let best = this.index;
    for (let i = 0; i < this.steps.length; i++) if (Math.abs(this.steps[i].time.getTime() - t) < Math.abs(this.steps[best].time.getTime() - t)) best = i;
    return best;
  }

  private onKey(e: KeyboardEvent) {
    if (!this.steps.length) return;
    const map: Record<string, () => number> = {
      ArrowLeft: () => this.index - 1,
      ArrowDown: () => this.index - 1,
      ArrowRight: () => this.index + 1,
      ArrowUp: () => this.index + 1,
      PageUp: () => this.offsetBy(24),
      PageDown: () => this.offsetBy(-24),
      Home: () => 0,
      End: () => this.steps.length - 1
    };
    if (e.key === ' ') {
      e.preventDefault();
      this.toggle();
      return;
    }
    const fn = map[e.key];
    if (!fn) return;
    e.preventDefault();
    this.pause();
    this.setIndex(fn(), true, e.repeat);
  }

  private onPointer(e: PointerEvent, phase: 'down' | 'move' | 'up') {
    if (phase === 'down') {
      this.dragging = true;
      this.pause();
      this.ruler.setPointerCapture(e.pointerId);
    }
    if (!this.dragging) return;
    if (phase === 'up') this.dragging = false;
    if (this.steps.length < 2) {
      if (phase === 'up') this.commit.flush();
      return;
    }
    const rect = this.ruler.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const a = this.steps[0].time.getTime();
    const b = this.steps[this.steps.length - 1].time.getTime();
    const t = a + f * (b - a);
    let best = 0;
    for (let i = 1; i < this.steps.length; i++) if (Math.abs(this.steps[i].time.getTime() - t) < Math.abs(this.steps[best].time.getTime() - t)) best = i;
    this.setIndex(best, false, phase !== 'up');
    if (phase === 'up') this.commit.flush();
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  play(): void {
    if (this.steps.length < 2) return;
    this.playing = true;
    this.ctx.playing = true;
    this.playBtn.replaceChildren(icon(ICONS.pause));
    this.playBtn.setAttribute('aria-label', L('Mettre l’animation en pause', 'Pause the animation'));
    this.el.classList.add('is-playing');
    // Shorter cross-fade while playing keeps the motion readable
    if (this.index >= this.steps.length - 1) this.setIndex(0);
    else this.scheduleNext();
  }

  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    this.ctx.playing = false;
    clearTimeout(this.timer);
    this.playBtn.replaceChildren(icon(ICONS.play));
    this.playBtn.setAttribute('aria-label', L('Lancer l’animation', 'Play the animation'));
    this.el.classList.remove('is-playing');
  }

  /** Advance once the current step is shown, so playback never outruns the downloads. */
  private scheduleNext() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (!this.playing) return;
      if (this.status?.kind !== 'ready') return; // resumed by onStatus when ready
      if (this.index >= this.steps.length - 1) {
        this.pause();
        return;
      }
      this.setIndex(this.index + 1);
    }, PLAY_MS);
  }
}
