/**
 * Value under the pointer: the shown field's value (and direction for vector fields) in the
 * user's units, read from the data already in memory — no request. Clicking the map opens the
 * point forecast unless a tool owns the clicks.
 */
import { getValueFromLatLong } from '@openmeteo/weather-map-layer';
import type { MapMouseEvent } from 'maplibre-gl';
import type { AppContext } from '../app';
import { compass, formatNumber, unitLabel } from '../data/units';
import type { WeatherController } from '../layers/controller';
import { h } from './dom';

const coordFmt = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 });

export function formatCoords(lat: number, lon: number): string {
  return `${coordFmt.format(Math.abs(lat))}° ${lat >= 0 ? 'N' : 'S'}, ${coordFmt.format(Math.abs(lon))}° ${lon >= 0 ? 'E' : 'O'}`;
}

export function attachProbe(ctx: AppContext, controller: WeatherController, host: HTMLElement): void {
  const map = ctx.map!;
  const tip = h('div.probe', { 'aria-hidden': 'true', hidden: true });
  host.append(tip);
  let frame = 0;
  let last: MapMouseEvent | null = null;
  let seq = 0;

  const show = async (e: MapMouseEvent) => {
    const url = controller.fieldUrl;
    const status = controller.status;
    if (!url || status.kind !== 'ready') {
      tip.hidden = true;
      return;
    }
    const id = ++seq;
    const { lat, lng } = e.lngLat.wrap();
    try {
      const { value, direction } = await getValueFromLatLong(lat, lng, url, map.getZoom());
      if (id !== seq) return;
      if (value === undefined || Number.isNaN(value)) {
        tip.hidden = true;
        return;
      }
      const prefs = ctx.settings.get().units;
      const layer = status.layer;
      const v = `${formatNumber(value, layer.unit, prefs)} ${unitLabel(layer.unit, prefs, layer.rate)}`;
      tip.textContent = direction !== undefined && !Number.isNaN(direction) ? `${v}, ${compass(direction)}` : v;
      tip.style.transform = `translate(${e.point.x + 14}px, ${e.point.y + 14}px)`;
      tip.hidden = false;
    } catch {
      tip.hidden = true;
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
    tip.hidden = true;
  });
  // The field can change under a resting cursor (time step, model, layer): read it again, or hide
  // the old value while nothing is ready. The seq guard drops reads superseded by this one.
  controller.subscribe((s) => {
    if (s.kind === 'ready' && last) void show(last);
    else {
      seq++;
      tip.hidden = true;
    }
  });
  map.on('click', (e) => {
    if (ctx.activeTool) return;
    const { lat, lng } = e.lngLat.wrap();
    const point = ctx.store.get().point;
    ctx.store.update({ point: { lat, lon: lng, tab: point?.tab ?? 'forecast' } });
  });
}
