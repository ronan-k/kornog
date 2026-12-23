/**
 * Distance measurement, plus the pieces every map tool shares: one active tool at a time, map
 * waypoints drawn as GeoJSON ('tool-' sources and layers) that are added by click or tap, moved
 * by drag and removed from the tool panel.
 */
import { L, LOCALE } from '../i18n';
import type { GeoJSONSource, Map as MapLibreMap, MapLayerMouseEvent, MapLayerTouchEvent, MapMouseEvent, MapTouchEvent } from 'maplibre-gl';
import type { AppContext } from '../app';
import { compass } from '../data/units';
import { clear, h, icon, token } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { bearing, densify, formatDistance, formatLatLon, haversine, type LatLon } from './geo';
import { insertBetween, movePoint, takeHandoff, toRouteHandoff } from './waypoint-ops';

/* ------------------------------------------------------------------ tool mode */

let activeStop: (() => void) | null = null;

/** Closes the tool that is open, whichever it is. */
export const closeTool = (): void => activeStop?.();

/**
 * Enter tool mode: stops the tool already running, marks `ctx.activeTool`, and wires Escape.
 * `back`: see `toolBack` in app.ts.
 * Returns the idempotent stop function, which runs `teardown` once.
 */
export function claimTool(ctx: AppContext, name: 'measure' | 'route' | 'race', teardown: () => void, back: (() => boolean) | null = null): () => void {
  activeStop?.();
  let stopped = false;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      stop();
    }
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    document.removeEventListener('keydown', onKey);
    teardown();
    if (activeStop === stop) activeStop = null;
    if (ctx.activeTool === name) ctx.activeTool = ctx.toolBack = null;
  };
  document.addEventListener('keydown', onKey);
  ctx.activeTool = name;
  activeStop = stop;
  ctx.toolBack = back;
  return stop;
}

/* ------------------------------------------------------------------ waypoints */

const emptyFc = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] });

/**
 * Waypoints on the map for one tool. Sources and layers are named `tool-<prefix>-…` and are
 * re-added after a basemap swap (theme change replaces the style).
 */
export class Waypoints {
  points: LatLon[] = [];
  private ids: { line: string; points: string; hover: string };
  private dragIndex = -1;
  private hover: LatLon | null = null;
  private prevCursor = '';
  private offs: (() => void)[] = [];

  constructor(private map: MapLibreMap | null, prefix: string, private onChange: () => void, /** The tool's own use of a point added (screen point when tapped); true when it took it. */ private place?: (p: LatLon, screen?: { x: number; y: number }) => boolean) {
    this.ids = { line: `tool-${prefix}-line`, points: `tool-${prefix}-points`, hover: `tool-${prefix}-hover` };
    if (!map) return;
    this.prevCursor = map.getCanvas().style.cursor;
    map.getCanvas().style.cursor = 'crosshair';
    this.addLayers();
    const onClick = (e: MapMouseEvent) => {
      if (this.hitPoint(e.point)) return;
      this.add({ lat: e.lngLat.lat, lon: ((e.lngLat.lng + 540) % 360) - 180 }, e.point);
    };
    const onDown = (e: MapLayerMouseEvent | MapLayerTouchEvent) => {
      if ('points' in e && e.points.length !== 1) return;
      const i = Number(e.features?.[0]?.properties?.index);
      if (!Number.isInteger(i)) return;
      e.preventDefault(); // keeps the map from panning while the point moves
      this.dragIndex = i;
      map.getCanvas().style.cursor = 'grabbing';
    };
    const onMove = (e: MapMouseEvent | MapTouchEvent) => {
      if (this.dragIndex < 0) return;
      this.points[this.dragIndex] = { lat: e.lngLat.lat, lon: ((e.lngLat.lng + 540) % 360) - 180 };
      this.render();
    };
    const onUp = () => {
      if (this.dragIndex < 0) return;
      this.dragIndex = -1;
      map.getCanvas().style.cursor = 'crosshair';
      this.render();
      this.onChange();
    };
    const onStyle = () => this.addLayers();
    map.on('click', onClick);
    map.on('mousedown', this.ids.points, onDown);
    map.on('touchstart', this.ids.points, onDown);
    map.on('mousemove', onMove);
    map.on('touchmove', onMove);
    map.on('mouseup', onUp);
    map.on('touchend', onUp);
    map.on('style.load', onStyle);
    this.offs.push(() => {
      map.off('click', onClick);
      map.off('mousedown', this.ids.points, onDown);
      map.off('touchstart', this.ids.points, onDown);
      map.off('mousemove', onMove);
      map.off('touchmove', onMove);
      map.off('mouseup', onUp);
      map.off('touchend', onUp);
      map.off('style.load', onStyle);
    });
  }

  private hitPoint(p: { x: number; y: number }): boolean {
    if (!this.map?.getLayer(this.ids.points)) return false;
    const pad = 6;
    return this.map.queryRenderedFeatures([[p.x - pad, p.y - pad], [p.x + pad, p.y + pad]], { layers: [this.ids.points] }).length > 0;
  }

  private addLayers() {
    const map = this.map;
    if (!map) return;
    const accent = token('--color-accent', '--color-text');
    const halo = token('--color-surface-solid', '--color-bg');
    const highlight = token('--color-chart-now', '--color-accent');
    for (const id of [this.ids.line, this.ids.points, this.ids.hover]) {
      if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: emptyFc() });
    }
    if (!map.getLayer(this.ids.line))
      map.addLayer({ id: this.ids.line, type: 'line', source: this.ids.line, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': accent, 'line-width': 3, 'line-dasharray': [2, 1.5] } });
    if (!map.getLayer(this.ids.points))
      map.addLayer({
        id: this.ids.points,
        type: 'circle',
        source: this.ids.points,
        // Large radius so a finger can grab the point
        paint: { 'circle-radius': ['case', ['get', 'end'], 9, 7], 'circle-color': accent, 'circle-stroke-color': halo, 'circle-stroke-width': 3 }
      });
    if (!map.getLayer(this.ids.hover))
      map.addLayer({ id: this.ids.hover, type: 'circle', source: this.ids.hover, paint: { 'circle-radius': 8, 'circle-color': highlight, 'circle-stroke-color': halo, 'circle-stroke-width': 3 } });
    this.render();
  }

  add(p: LatLon, screen?: { x: number; y: number }) {
    if (this.place?.(p, screen)) return;
    this.points = [...this.points, p];
    this.render();
    this.onChange();
  }

  removeAt(i: number) {
    this.points = this.points.filter((_, k) => k !== i);
    this.render();
    this.onChange();
  }

  /** Replace the whole list (a move, an insertion, an import, a hand-over from another tool). */
  replace(points: LatLon[]) {
    this.points = points.map((p) => ({ ...p }));
    this.render();
    this.onChange();
  }

  setHover(p: LatLon | null) {
    this.hover = p;
    const src = this.map?.getSource(this.ids.hover) as GeoJSONSource | undefined;
    src?.setData(p ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }] } : emptyFc());
  }

  render() {
    const map = this.map;
    if (!map) return;
    const line = map.getSource(this.ids.line) as GeoJSONSource | undefined;
    const pts = map.getSource(this.ids.points) as GeoJSONSource | undefined;
    const coords = densify(this.points).map((p) => [p.lon, p.lat]);
    line?.setData(coords.length > 1 ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } }] } : emptyFc());
    pts?.setData({
      type: 'FeatureCollection',
      features: this.points.map((p, i) => ({ type: 'Feature', properties: { index: i, end: i === 0 || i === this.points.length - 1 }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }))
    });
    this.setHover(this.hover);
  }

  destroy() {
    for (const off of this.offs) off();
    this.offs = [];
    const map = this.map;
    if (!map) return;
    map.getCanvas().style.cursor = this.prevCursor;
    for (const id of [this.ids.hover, this.ids.points, this.ids.line]) {
      if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(id)) map.removeSource(id);
    }
  }
}

/** Whether lengths show in miles (the user chose feet for heights). */
export function imperial(ctx: AppContext): boolean {
  return ctx.settings.get().units.length === 'ft';
}

/** The shared tool panel frame: title, hint, body, actions with « Terminer ». */
export function toolPanel(title: string, hint: string, onDone: () => void): { root: HTMLElement; body: HTMLElement; actions: HTMLElement } {
  const body = h('div.tool__body');
  const actions = h('div.tool__actions', null, h('button.btn', { type: 'button', onclick: onDone }, icon(ICONS.check), L('Terminer', 'Done')));
  const root = h('section.tool.surface', { 'aria-label': title }, h('header.tool__head', null, h('h2.tool__title', { tabindex: '-1' }, title), h('p.tool__hint.muted.small', null, hint)), body, actions);
  return { root, body, actions };
}

/**
 * Rebuild a waypoint list without dropping the keyboard: the control that had the focus inside
 * `host` (recognised by its `data-tool-…` attribute) gets it back, else « Ajouter ».
 */
export function keepToolFocus(host: HTMLElement, rebuild: () => void): void {
  const active = document.activeElement as HTMLElement | null;
  const key = active && host.contains(active) ? Object.entries(active.dataset).find(([k]) => k.startsWith('tool')) : undefined;
  rebuild();
  if (!key) return;
  const attr = `data-${key[0].replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
  const again = host.querySelector<HTMLElement>(`[${attr}="${key[1]}"]:not([disabled])`) ?? host.querySelector<HTMLElement>('[data-tool-add]');
  again?.focus({ preventScroll: true });
}

/** Focus a control of the rebuilt list by its data attribute and index, else the add button. */
function focusRow(kind: 'remove' | 'up' | 'down' | 'insert', i: number): void {
  const attr = { remove: 'data-tool-remove', up: 'data-tool-up', down: 'data-tool-down', insert: 'data-tool-insert' }[kind];
  const el = document.querySelector<HTMLElement>(`[${attr}="${i}"]:not([disabled])`) ?? document.querySelector<HTMLElement>(`[data-tool-remove="${i}"]`) ?? document.querySelector<HTMLElement>('[data-tool-add]');
  el?.focus();
}

/**
 * The waypoint list: per point a move up, move down and remove button (Alt+↑ and Alt+↓ move the
 * point the focus is in), an insert button between two points, and a keyboard way to add the map centre.
 */
export function waypointList(ctx: AppContext, wp: Waypoints, describe: (i: number) => (Node | string)[]): HTMLElement {
  const ol = h('ol.tool__points');
  if (wp.points.length === 0) {
    ol.append(h('li.tool__empty.muted.small', null, L('Aucun point pour l’instant.', 'No points yet.')));
  }
  const last = wp.points.length - 1;
  const move = (i: number, dir: 1 | -1, keep: 'up' | 'down' | 'remove') => {
    const r = movePoint(wp.points, i, dir);
    if (r.index === i) return;
    wp.replace(r.points);
    ctx.announce(L(`Point ${i + 1} déplacé en position ${r.index + 1} sur ${wp.points.length}.`, `Point ${i + 1} moved to position ${r.index + 1} of ${wp.points.length}.`));
    focusRow(keep, r.index);
  };
  wp.points.forEach((p, i) => {
    const label = `Point ${i + 1}`;
    const li = h(
      'li.tool__point',
      null,
      h('span.tool__badge', { 'aria-hidden': 'true' }, String(i + 1)),
      h('span.tool__point-text', null, h('span.sr-only', null, L(`${label} : `, `${label}: `)), h('span.tool__coords.small.muted', null, formatLatLon(p.lat, p.lon)), ...describe(i)),
      h(
        'span.tool__point-actions',
        null,
        h('button.btn.btn--icon.tool__move', { type: 'button', 'aria-label': L(`Monter le point ${i + 1}`, `Move point ${i + 1} up`), title: L('Monter', 'Move up'), disabled: i === 0, dataset: { toolUp: String(i) }, onclick: () => move(i, -1, 'up') }, h('span', { 'aria-hidden': 'true' }, '↑')),
        h('button.btn.btn--icon.tool__move', { type: 'button', 'aria-label': L(`Descendre le point ${i + 1}`, `Move point ${i + 1} down`), title: L('Descendre', 'Move down'), disabled: i === last, dataset: { toolDown: String(i) }, onclick: () => move(i, 1, 'down') }, h('span', { 'aria-hidden': 'true' }, '↓')),
        h(
          'button.btn.btn--icon',
          {
            type: 'button',
            'aria-label': L(`Retirer le point ${i + 1}`, `Remove point ${i + 1}`),
            title: L('Retirer ce point', 'Remove this point'),
            dataset: { toolRemove: String(i) },
            onclick: () => {
              wp.removeAt(i);
              ctx.announce(L(`Point ${i + 1} retiré.`, `Point ${i + 1} removed.`));
              // The list was rebuilt: keep focus on the next remove button, or on « Ajouter »
              focusRow('remove', Math.min(i, wp.points.length - 1));
            }
          },
          icon(ICONS.trash)
        )
      )
    );
    li.addEventListener('keydown', (e) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      move(i, e.key === 'ArrowUp' ? -1 : 1, 'remove');
    });
    ol.append(li);
    if (i < last)
      ol.append(
        h(
          'li.tool__between',
          null,
          h(
            'button.btn.tool__insert',
            {
              type: 'button',
              'aria-label': L(`Insérer un point entre le point ${i + 1} et le point ${i + 2}`, `Insert a point between point ${i + 1} and point ${i + 2}`),
              dataset: { toolInsert: String(i) },
              onclick: () => {
                const r = insertBetween(wp.points, i);
                wp.replace(r.points);
                ctx.announce(L(`Point inséré entre les points ${i + 1} et ${i + 3} : c’est maintenant le point ${r.index + 1}.`, `Point inserted between points ${i + 1} and ${i + 3}: it is now point ${r.index + 1}.`));
                focusRow('remove', r.index);
              }
            },
            icon(ICONS.plus),
            L('Insérer un point', 'Insert a point')
          )
        )
      );
  });
  const addCentre = ctx.map
    ? h(
        'button.btn',
        {
          type: 'button',
          dataset: { toolAdd: '' },
          onclick: () => {
            const c = ctx.map!.getCenter();
            wp.add({ lat: c.lat, lon: ((c.lng + 540) % 360) - 180 });
            ctx.announce(L(`Point ${wp.points.length} ajouté au centre de la carte.`, `Point ${wp.points.length} added at the centre of the map.`));
          }
        },
        icon(ICONS.plus),
        L('Ajouter le centre de la carte', 'Add the centre of the map')
      )
    : null;
  return h('div.tool__waypoints', null, ol, addCentre);
}

/**
 * Switch to the other tool with the same points, in the same order: the toolbar button of that
 * tool owns the start and stop of tools, so it is the one pressed.
 */
export function convertTo(other: 'measure' | 'route', points: LatLon[]): boolean {
  const button = document.querySelector<HTMLElement>(`[data-tool="${other}"]`);
  if (!button) return false;
  toRouteHandoff(other, points);
  button.click();
  return true;
}

/* ------------------------------------------------------------------ measure */

const degFmt = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

export function startMeasure(ctx: AppContext, host: HTMLElement, initial?: LatLon[]): () => void {
  let wp: Waypoints;
  const stop = claimTool(ctx, 'measure', () => {
    wp.destroy();
    clear(host);
    unsubscribeSettings();
    ctx.announce(L('Mesure terminée.', 'Measurement finished.'));
  });
  const panel = toolPanel(L('Mesurer une distance', 'Measure a distance'), L('Touchez la carte pour poser des points, faites-les glisser pour les déplacer.', 'Tap the map to place points, drag them to move them.'), stop);
  const total = h('p.tool__total', { 'aria-live': 'polite' });

  const render = () =>
    keepToolFocus(panel.body, () => {
      const mi = imperial(ctx);
      clear(panel.body);
      const list = waypointList(ctx, wp, (i) => {
        if (i === 0) return [];
        const a = wp.points[i - 1];
        const b = wp.points[i];
        const brg = bearing(a, b);
        return [h('span.tool__segment', null, L(`${formatDistance(haversine(a, b), mi)} depuis le point ${i}, cap ${degFmt.format(brg)}° (${compass(brg)})`, `${formatDistance(haversine(a, b), mi)} from point ${i}, course ${degFmt.format(brg)}° (${compass(brg)})`))];
      });
      let sum = 0;
      for (let i = 1; i < wp.points.length; i++) sum += haversine(wp.points[i - 1], wp.points[i]);
      total.textContent = wp.points.length < 2 ? L('Posez au moins deux points.', 'Place at least two points.') : L(`Distance totale : ${formatDistance(sum, mi)}`, `Total distance: ${formatDistance(sum, mi)}`);
      const convert = h('button.btn', { type: 'button', disabled: wp.points.length < 2, onclick: () => convertTo('route', wp.points) }, icon(ICONS.route), L('Transformer en itinéraire', 'Turn into a route'));
      panel.body.append(total, list, h('div.tool__convert', null, convert, h('p.muted.small', null, L('Ouvre l’itinéraire avec ces mêmes points, dans le même ordre.', 'Opens the route with these same points, in the same order.'))));
    });

  wp = new Waypoints(ctx.map, 'measure', render);
  const handed = initial ?? takeHandoff('measure');
  if (handed?.length) wp.points = handed;
  wp.render();
  const unsubscribeSettings = ctx.settings.subscribe(render);
  clear(host);
  host.append(panel.root);
  render();
  ctx.announce(L('Mesure de distance : touchez la carte pour poser des points.', 'Measuring a distance: tap the map to place points.'));
  return stop;
}
