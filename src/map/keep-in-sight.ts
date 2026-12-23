/**
 * Frame some places in the part of the map that stays visible, and frame them again when what is
 * drawn over the map changes (a panel opening, the tools turning into a column), for as long as the
 * sailor has not moved the map.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';
import { visiblePadding, type Cover, type Padding } from './fit-padding';

/** Room around the places: enough for a marker and the line of credits above the timeline. */
const MARGIN = 40;

/** What the app draws over a wide map. The tool's own panel is on the left, whatever its height. */
function covers(panel: Element | null): { el: Element; side: Cover['side'] }[] {
  const all = (selector: string, side: Cover['side']) => [...document.querySelectorAll(selector)].map((el) => ({ el, side }));
  const toolbar = [...document.querySelectorAll('.toolbar')].map((el) => {
    const b = el.getBoundingClientRect();
    return { el, side: b.width > b.height ? ('top' as const) : ('right' as const) };
  });
  return [...(panel?.isConnected ? [{ el: panel, side: 'left' as const }] : []), ...toolbar, ...all('.top-left', 'top'), ...all('.point-panel', 'right'), ...all('.bottom', 'bottom')];
}

export interface Sight {
  /** Frame the places again now. */
  frame(): void;
  /** Stop watching. */
  release(): void;
}

export function keepInSight(map: MapLibreMap, panel: HTMLElement, fit: (padding: Padding) => void): Sight {
  let kept: string | null = null; // the view as the last fit left it
  let applied = '';
  let moving = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const view = () => {
    const c = map.getCenter();
    return `${c.lng.toFixed(3)},${c.lat.toFixed(3)},${map.getZoom().toFixed(2)}`;
  };
  const padding = () => visiblePadding(map.getContainer().getBoundingClientRect(), covers(panel).map(({ el, side }) => ({ box: el.getBoundingClientRect(), side })), MARGIN);
  const watched = new Set<Element>();
  const resizes = new ResizeObserver(() => later());
  // The place panel comes and goes: a class on the chrome says so
  const classes = new MutationObserver(() => later());

  function frame() {
    for (const { el } of covers(panel)) {
      if (watched.has(el)) continue;
      watched.add(el);
      resizes.observe(el);
    }
    const next = padding();
    applied = JSON.stringify(next);
    moving = true;
    kept = 'on its way';
    map.once('moveend', () => {
      moving = false;
      if (kept !== null) kept = view();
    });
    fit(next);
  }

  /** A hand on the map (a drag, a tap to add a point, the wheel, an arrow key): it is the sailor's again. */
  const touched = () => (kept = null);
  const hands = ['pointerdown', 'wheel', 'keydown'] as const;
  for (const type of hands) map.getCanvasContainer().addEventListener(type, touched, { passive: true });

  function release() {
    for (const type of hands) map.getCanvasContainer().removeEventListener(type, touched);
    clearTimeout(timer);
    resizes.disconnect();
    classes.disconnect();
    window.removeEventListener('resize', later);
  }

  /** Once the layout has settled, and only if the view is still ours. */
  function later() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!panel.isConnected) return release();
      if (moving) return later();
      if (kept !== view()) return;
      if (JSON.stringify(padding()) !== applied) frame();
    }, 250);
  }

  const chrome = document.querySelector('.chrome');
  if (chrome) classes.observe(chrome, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('resize', later);
  resizes.observe(map.getContainer());
  return { frame, release };
}
