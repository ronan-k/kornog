/**
 * Value under the pointer: the shown field's value (and direction for vector fields) in the
 * user's units, read from the data already in memory — no request. Clicking the map opens the
 * point forecast unless a tool owns the clicks.
 */
import { L } from '../i18n';
import { getValueFromLatLong } from '@openmeteo/weather-map-layer';
import type { MapMouseEvent } from 'maplibre-gl';
import type { AppContext } from '../app';
import { compass, unitLabel } from '../data/units';
import type { WeatherController } from '../layers/controller';
import { bandOf } from '../layers/depth/bands';
import { h } from './dom';
import { layerNumber, layerPrefs } from './layer-units';

/** A depth in words, rounded to the shallow side. */
/** Wind and waves are named by where they come from, a current by where it sets. */
export function directionText(layer: string, from: number): string {
  return layer === 'currents' ? L(`vers ${compass(from + 180)}`, `setting ${compass(from + 180)}`) : compass(from);
}

export function depthLabel(depth: number): string {
  const band = bandOf(depth);
  if (band < 0) return L('profondeur inconnue', 'depth unknown');
  if (band === 0) return L('découvre à basse mer', 'dries at low water');
  return depth < 1 ? L('fond de moins de 1 m', 'depth under 1 m') : L(`fond env. ${Math.floor(depth)} m`, `depth approx. ${Math.floor(depth)} m`);
}

export function attachProbe(ctx: AppContext, controller: WeatherController, host: HTMLElement, depthAt: (lat: number, lon: number) => number | null = () => null): void {
  const map = ctx.map!;
  const tip = h('div.probe', { 'aria-hidden': 'true', hidden: true });
  host.append(tip);
  let frame = 0;
  let last: MapMouseEvent | null = null;
  let seq = 0;

  // The read is async and several can land within one frame (cursor, time step, layer): the DOM is
  // written once per frame, from the latest state, so text, position and visibility change together.
  type Paint = { hidden: true } | { hidden: false; text: string; x: number; y: number };
  let paint: Paint | null = null;
  let paintFrame = 0;
  const schedule = (p: Paint) => {
    paint = p;
    if (paintFrame) return;
    paintFrame = requestAnimationFrame(() => {
      paintFrame = 0;
      const p2 = paint;
      paint = null;
      if (!p2) return;
      if (p2.hidden) {
        tip.hidden = true;
        return;
      }
      tip.textContent = p2.text;
      tip.style.transform = `translate(${p2.x}px, ${p2.y}px)`;
      tip.hidden = false;
    });
  };
  const hide = () => schedule({ hidden: true });

  const show = async (e: MapMouseEvent) => {
    const url = controller.fieldUrl;
    const status = controller.status;
    const id = ++seq;
    const { lat, lng } = e.lngLat.wrap();
    const depth = depthAt(lat, lng);
    const ground = depth === null ? [] : [depthLabel(depth)];
    const say = (parts: string[]) => (parts.length ? schedule({ hidden: false, text: parts.join(', '), x: e.point.x + 14, y: e.point.y + 14 }) : hide());
    if (!url || status.kind !== 'ready') return say(ground);
    try {
      const { value, direction } = await getValueFromLatLong(lat, lng, url, map.getZoom());
      if (id !== seq) return;
      if (value === undefined || Number.isNaN(value)) return say(ground);
      const layer = status.layer;
      const prefs = layerPrefs(layer, ctx.settings.get().units);
      const v = `${layerNumber(layer, value, prefs)} ${unitLabel(layer.unit, prefs, layer.rate)}`;
      say([direction !== undefined && !Number.isNaN(direction) ? `${v}, ${directionText(layer.id, direction)}` : v, ...ground]);
    } catch {
      if (id === seq) say(ground);
    }
  };

  map.on('mousemove', (e) => {
    last = e;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (last) void show(last);
    });
  });
  map.getCanvasContainer().addEventListener('mouseleave', () => {
    seq++;
    last = null;
    hide();
  });
  // The field can change under a resting cursor (time step, model, layer): read it again, or hide
  // the old value while nothing is ready. The seq guard drops reads superseded by this one.
  controller.subscribe((s) => {
    if (s.kind === 'ready' && last) void show(last);
    else {
      seq++;
      hide();
    }
  });
  // Keyboard: Enter on the map stands for a tap at its centre (a forecast, or a point of the open tool)
  map.getCanvas().addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target !== map.getCanvas()) return;
    e.preventDefault();
    if (ctx.activeTool) {
      document.querySelector<HTMLElement>('.tool-host [data-tool-add]')?.click();
      return;
    }
    const c = map.getCenter().wrap();
    ctx.store.update({ point: { lat: c.lat, lon: c.lng, tab: ctx.store.get().point?.tab ?? 'forecast' } });
    setTimeout(() => document.querySelector<HTMLElement>('.point-panel__title')?.focus(), 0);
  });
  map.on('click', (e) => {
    if (ctx.activeTool) return;
    const { lat, lng } = e.lngLat.wrap();
    const point = ctx.store.get().point;
    ctx.store.update({ point: { lat, lon: lng, tab: point?.tab ?? 'forecast' } });
  });
}
