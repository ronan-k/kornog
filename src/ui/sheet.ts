/**
 * Bottom sheets with three snap points (peek, half, full) on small screens. The handle is a real
 * button: drag it, tap it to go one step up, or use the arrow keys. The sheet's own content scrolls
 * (never the page behind), and only once the sheet is full height.
 */
import { L } from '../i18n';
import { h } from './dom';

export type Snap = 'peek' | 'half' | 'full';
const ORDER: Snap[] = ['peek', 'half', 'full'];
/** Share of the viewport height taken at each snap point (mirrored by --sheet-* in tokens.css). */
export const SNAP_FRACTIONS: Record<Snap, number> = { peek: 0.3, half: 0.55, full: 0.92 };
const LABELS: Record<Snap, string> = { peek: L('réduite', 'small'), half: L('à moitié', 'half height'), full: L('en plein écran', 'full height') };

/** Nearest snap for a released drag. `velocity` is px/ms, positive when moving down. */
export function settleSnap(heightPx: number, viewportPx: number, velocity: number, fractions: Record<Snap, number> = SNAP_FRACTIONS): Snap {
  const FLICK = 0.6;
  const projected = heightPx - velocity * 160;
  let best: Snap = 'peek';
  let bestD = Infinity;
  for (const s of ORDER) {
    const d = Math.abs(projected - fractions[s] * viewportPx);
    if (d < bestD) {
      best = s;
      bestD = d;
    }
  }
  // A quick flick always moves at least one step, even when it was short
  const here = ORDER.reduce((a, s) => (Math.abs(heightPx - fractions[s] * viewportPx) < Math.abs(heightPx - fractions[a] * viewportPx) ? s : a), 'peek' as Snap);
  if (Math.abs(velocity) > FLICK && best === here) {
    const i = ORDER.indexOf(here) + (velocity < 0 ? 1 : -1);
    return ORDER[Math.min(ORDER.length - 1, Math.max(0, i))];
  }
  return best;
}

export function cycleSnap(s: Snap): Snap {
  return ORDER[(ORDER.indexOf(s) + 1) % ORDER.length];
}

/** Adds a handle as the sheet's first child and wires the drag. `fractions`: a sheet with heights of its own (its styles mirror them). Returns helpers to set the snap. */
export function attachSheet(el: HTMLElement, initial: Snap = 'half', fractions: Record<Snap, number> = SNAP_FRACTIONS): { handle: HTMLButtonElement; setSnap: (s: Snap) => void } {
  const handle = h('button.sheet__handle', { type: 'button' }, h('span.sheet__grip', { 'aria-hidden': 'true' })) as HTMLButtonElement;
  const setSnap = (s: Snap) => {
    el.dataset.snap = s;
    el.style.removeProperty('--sheet-h');
    handle.setAttribute('aria-label', L(`Taille du panneau : ${LABELS[s]}. Toucher pour agrandir, glisser pour ajuster`, `Panel size: ${LABELS[s]}. Tap to enlarge, drag to adjust`));
  };
  el.classList.add('sheet');
  // The content may ask for the room it needs: a list of suggestions, a result
  el.addEventListener('sheet-snap', (e) => setSnap((e as CustomEvent<Snap>).detail));
  setSnap(initial);
  el.prepend(handle);

  let startY = 0;
  let startH = 0;
  let lastY = 0;
  let lastT = 0;
  let velocity = 0;
  let moved = false;
  handle.addEventListener('pointerdown', (e) => {
    startY = lastY = e.clientY;
    startH = el.getBoundingClientRect().height;
    lastT = e.timeStamp;
    velocity = 0;
    moved = false;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    const dy = e.clientY - startY;
    if (Math.abs(dy) > 4) moved = true;
    if (!moved) return;
    const dt = Math.max(1, e.timeStamp - lastT);
    velocity = (e.clientY - lastY) / dt;
    lastY = e.clientY;
    lastT = e.timeStamp;
    const max = fractions.full * innerHeight;
    el.dataset.dragging = '';
    el.style.setProperty('--sheet-h', `${Math.min(max, Math.max(fractions.peek * innerHeight * 0.6, startH - dy))}px`);
  });
  const end = (e: PointerEvent) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    handle.releasePointerCapture(e.pointerId);
    delete el.dataset.dragging;
    if (!moved) return;
    setSnap(settleSnap(el.getBoundingClientRect().height, innerHeight, velocity, fractions));
    // The click that follows a drag must not also cycle the snap
    handle.dataset.justDragged = '1';
    setTimeout(() => delete handle.dataset.justDragged, 0);
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('click', () => {
    if (handle.dataset.justDragged) return;
    setSnap(cycleSnap((el.dataset.snap as Snap) ?? 'half'));
  });
  handle.addEventListener('keydown', (e) => {
    const i = ORDER.indexOf((el.dataset.snap as Snap) ?? 'half');
    if (e.key === 'ArrowUp') setSnap(ORDER[Math.min(2, i + 1)]);
    else if (e.key === 'ArrowDown') setSnap(ORDER[Math.max(0, i - 1)]);
    else return;
    e.preventDefault();
  });
  return { handle, setSnap };
}
