/**
 * Marker of the selected point: a ring with a halo that reads on any weather colour, placed where
 * the user asked for a forecast. It follows `state.point`, goes away with the panel and is a DOM
 * marker, so a basemap swap (theme change) leaves it alone. When the open panel would hide it, the
 * map eases so the point lands in the free part of the screen.
 */
import { L } from '../i18n';
import * as maplibregl from 'maplibre-gl';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { AppContext } from '../app';
import { h } from '../ui/dom';

export interface Size {
  width: number;
  height: number;
}
export interface Box extends Size {
  left: number;
  top: number;
}

/** Top bar (search, tools) and bottom block (timeline, legend) that also cover part of the map. */
const TOP_CLEARANCE = 72;
const BOTTOM_CLEARANCE = 150;

/**
 * Where to put a point (pixels from the map's top-left) so it is not under the panel: null when it
 * is already in the free area, else the offset from the map centre to ease it to (the centre of the
 * free area). A panel as wide as the map is a bottom sheet; a narrower one is a right-hand panel.
 */
export function offsetToReveal(point: { x: number; y: number }, map: Size, panel: Box | null, margin = 32): [number, number] | null {
  if (!panel) return null;
  const sheet = panel.width >= map.width * 0.8;
  const x0 = margin;
  const x1 = (sheet ? map.width : panel.left) - margin;
  const y0 = TOP_CLEARANCE;
  const y1 = (sheet ? panel.top : map.height - BOTTOM_CLEARANCE) - margin;
  if (point.x >= x0 && point.x <= x1 && point.y >= y0 && point.y <= y1) return null;
  const tx = (x0 + Math.max(x0, x1)) / 2;
  const ty = (y0 + Math.max(y0, y1)) / 2;
  return [tx - map.width / 2, ty - map.height / 2];
}

export function bindPointMarker(ctx: AppContext, map: MapLibreMap, panel: HTMLElement, host: HTMLElement): () => void {
  let marker: maplibregl.Marker | null = null;
  let button: HTMLButtonElement | null = null;

  const create = () => {
    button = h(
      'button.point-marker',
      {
        type: 'button',
        'aria-label': L('Point sélectionné', 'Selected point'),
        title: L('Point sélectionné', 'Selected point'),
        // A click on the marker must not place a new point under it
        onclick: (e: MouseEvent) => {
          e.stopPropagation();
          panel.querySelector<HTMLElement>('.point-panel__title')?.focus();
        }
      },
      h('span.point-marker__ring', { 'aria-hidden': 'true' }),
      h('span.point-marker__dot', { 'aria-hidden': 'true' })
    );
    marker = new maplibregl.Marker({ element: button, anchor: 'center' });
  };

  const reveal = (lon: number, lat: number) => {
    if (panel.hidden) return;
    // A flight to a searched place is under way: moving now would stop it at the zoom it left from
    if (map.isMoving()) {
      map.once('moveend', () => {
        const now = ctx.store.get().point;
        if (now && now.lon === lon && now.lat === lat) requestAnimationFrame(() => reveal(lon, lat));
      });
      return;
    }
    const p = map.project([lon, lat]);
    const box: Box = { left: panel.offsetLeft, top: panel.offsetTop, width: panel.offsetWidth, height: panel.offsetHeight };
    const size: Size = { width: host.clientWidth, height: host.clientHeight };
    const offset = offsetToReveal(p, size, box);
    if (!offset) return;
    map.easeTo({ center: [lon, lat], offset, duration: ctx.settings.reducedMotion() ? 0 : 600 });
  };

  let frame = 0;
  const sync = () => {
    const point = ctx.store.get().point;
    if (!point) {
      marker?.remove();
      marker = null;
      button = null;
      cancelAnimationFrame(frame);
      return;
    }
    if (!marker) create();
    marker!.setLngLat([point.lon, point.lat]).addTo(map);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => reveal(point.lon, point.lat));
  };
  const unsub = ctx.store.on(['point'], sync);
  sync();
  return () => {
    unsub();
    marker?.remove();
  };
}
