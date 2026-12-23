/**
 * Air quality, UV and pollen, folded inside « Prévision ». Asked for only once opened: the free
 * quota is shared by every visitor.
 */
import { L } from '../i18n';
import { h } from '../ui/dom';
import type { TabView } from './charts';

/** A saved address on the air: how long it is kept in sight while the forecast above it is drawn, ms. */
const HOLD_MS = 6000;

export interface AirFold {
  el: HTMLDetailsElement;
  /** Opens or folds it from the address; `reveal` also brings it into view. */
  set: (open: boolean, reveal?: boolean) => void;
  render: () => void;
  suspend: () => void;
  destroy: () => void;
}

export function createAirFold(create: () => TabView, onToggle: (open: boolean) => void): AirFold {
  let view: TabView | null = null;
  let letGo: (() => void) | null = null;
  const el = h('details.air-fold', null, h('summary', null, L('Qualité de l’air, UV et pollens', 'Air quality, UV and pollen'))) as HTMLDetailsElement;
  const load = () => {
    if (view || !el.open) return;
    view = create();
    el.append(view.el);
  };
  el.addEventListener('toggle', () => {
    load();
    onToggle(el.open);
  });

  /** What is above still grows while it loads: stay on the fold until the sailor moves. */
  const hold = () => {
    letGo?.();
    const show = () => el.scrollIntoView?.({ block: 'start' });
    show();
    if (typeof ResizeObserver === 'undefined' || !el.parentElement) return;
    const sizes = new ResizeObserver(show);
    for (const sibling of el.parentElement.children) if (sibling !== el) sizes.observe(sibling);
    const stop = () => letGo?.();
    const timer = setTimeout(stop, HOLD_MS);
    const moves = ['pointerdown', 'wheel', 'keydown'] as const;
    for (const m of moves) document.addEventListener(m, stop, { capture: true, passive: true });
    letGo = () => {
      letGo = null;
      sizes.disconnect();
      clearTimeout(timer);
      for (const m of moves) document.removeEventListener(m, stop, { capture: true });
    };
  };

  return {
    el,
    set: (open, reveal = false) => {
      if (el.open !== open) el.open = open;
      load();
      if (open && reveal) requestAnimationFrame(hold);
    },
    render: () => view?.render(),
    suspend: () => {
      letGo?.();
      view?.suspend?.();
    },
    destroy: () => {
      letGo?.();
      view?.destroy();
    }
  };
}
