/**
 * What drives a TimeWindow: gestures on a chart (pinch, sideways drag, wheel, trackpad, double
 * click) and the bar of presets and zoom buttons above the charts. Vertical swipes are never
 * taken: on a phone the finger that lands on a chart must still scroll the page.
 */
import { L } from '../i18n';
import { h } from '../ui/dom';
import { panSpan, pinchSpan, ZOOM_STEP, type Fingers, type Preset, type Span, type TimeWindow } from './time-window';

/** Sideways travel before a finger is taken for a pan; a mouse is more precise. */
const SLOP_TOUCH = 8;
const SLOP_MOUSE = 3;

/** Attach the gestures to the plot area. The returned function detaches them. */
export function attachGestures(over: HTMLElement, win: TimeWindow): () => void {
  const off = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, passive = true) =>
    over.addEventListener(type, fn, { signal: off.signal, passive });
  over.style.touchAction = 'pan-y';
  over.classList.add('is-zoomable');

  const fingers = new Map<number, { x: number; y: number }>();
  let start: { x: number; y: number; span: Span } | null = null;
  let pinch: { from: Fingers; span: Span } | null = null;
  let dragging = false;
  /** Clicked with the mouse: the plain wheel zooms until the pointer leaves the chart. */
  let armed = false;

  const width = () => Math.max(1, over.clientWidth);
  const pair = (): Fingers => {
    const [a, b] = [...fingers.values()];
    const left = over.getBoundingClientRect().left;
    return { ax: a.x - left, ay: a.y, bx: b.x - left, by: b.y };
  };
  const timeAt = (clientX: number) => {
    const s = win.span!;
    return s.min + ((clientX - over.getBoundingClientRect().left) / width()) * (s.max - s.min);
  };
  const restart = () => {
    const only = [...fingers.values()][0];
    dragging = false;
    pinch = null;
    start = only && win.span ? { ...only, span: win.span } : null;
    over.classList.remove('is-dragging');
  };

  on('pointerdown', (e) => {
    if (!win.span || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (e.pointerType === 'mouse') armed = true;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 2) {
      pinch = { from: pair(), span: win.span };
      start = null;
    } else restart();
  });
  on('pointermove', (e) => {
    const f = fingers.get(e.pointerId);
    if (!f || !win.full) return;
    f.x = e.clientX;
    f.y = e.clientY;
    if (pinch && fingers.size === 2) {
      win.show(pinchSpan(pinch.span, pinch.from, pair(), width(), win.full));
      return;
    }
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (!dragging) {
      if (Math.abs(dx) < (e.pointerType === 'mouse' ? SLOP_MOUSE : SLOP_TOUCH) || Math.abs(dx) <= Math.abs(dy)) return;
      dragging = true;
      over.classList.add('is-dragging');
      over.setPointerCapture(e.pointerId);
    }
    win.show(panSpan(start.span, (-dx / width()) * (start.span.max - start.span.min), win.full));
  });
  const lift = (e: PointerEvent) => {
    if (!fingers.delete(e.pointerId)) return;
    // One finger left after a pinch: it goes on as a drag from where it is
    restart();
  };
  on('pointerup', lift);
  on('pointercancel', lift);
  on('pointerleave', (e) => {
    if (e.pointerType === 'mouse' && !dragging) armed = false;
  });
  on('dblclick', (e) => win.span && win.zoom(2, timeAt(e.clientX)));
  on(
    'wheel',
    (e) => {
      if (!win.span) return;
      const s = win.span;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        win.pan((e.deltaX / width()) * (s.max - s.min));
      } else if (e.ctrlKey || e.metaKey || armed) {
        e.preventDefault();
        // A trackpad pinch arrives as a wheel with Ctrl and small steps; a notched wheel sends about 100
        const strength = Math.abs(e.deltaY) < 30 ? 0.012 : 0.003;
        win.zoom(Math.exp(-e.deltaY * strength), timeAt(e.clientX));
      }
    },
    false
  );
  // Safari's own pinch would zoom the whole page
  over.addEventListener('gesturestart', (e) => e.preventDefault(), { signal: off.signal });
  return () => off.abort();
}

const PRESETS: { id: Preset; label: string }[] = [
  { id: 'today', label: L('Aujourd’hui', 'Today') },
  { id: '48h', label: '48 h' },
  { id: 'all', label: L('Tout', 'All') }
];

export interface ZoomBar {
  el: HTMLElement;
  destroy(): void;
}

/** Presets, − and +, for every chart below. Arrow keys inside the bar move through time. */
export function createZoomBar(win: TimeWindow): ZoomBar {
  const presets = PRESETS.map((p) => ({ id: p.id, el: h('button.zoombar__preset', { type: 'button', 'aria-pressed': 'false', onclick: () => win.setPreset(p.id) }, p.label) }));
  // aria-disabled, not disabled: a button that vanishes from the tab order would drop the focus
  const zoomButton = (label: string, sign: string, factor: number) =>
    h('button.zoombar__step', { type: 'button', 'aria-label': label, title: label, onclick: () => win.zoom(factor) }, h('span', { 'aria-hidden': 'true' }, sign));
  const out = zoomButton(L('Dézoomer', 'Zoom out'), '−', 1 / ZOOM_STEP);
  const closer = zoomButton(L('Zoomer', 'Zoom in'), '+', ZOOM_STEP);
  const el = h(
    'div.zoombar',
    { role: 'group', 'aria-label': L('Période affichée par les graphiques. Flèches gauche et droite pour se déplacer.', 'Period shown by the graphs. Left and right arrows to move.') },
    h('div.zoombar__presets', null, presets.map((p) => p.el)),
    h('span.zoombar__hint', null, L('Glisser pour se déplacer. Cliquer puis molette, ou Ctrl + molette, pour zoomer.', 'Drag to move. Click then scroll, or Ctrl + scroll, to zoom.')),
    h('div.zoombar__steps', null, out, closer)
  );
  el.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (win.key(e.key)) e.preventDefault();
  });
  const sync = () => {
    for (const p of presets) p.el.setAttribute('aria-pressed', String(win.preset === p.id));
    out.setAttribute('aria-disabled', String(win.atWidest));
    closer.setAttribute('aria-disabled', String(win.atClosest));
  };
  sync();
  const stop = win.subscribe(sync);
  return { el, destroy: stop };
}
