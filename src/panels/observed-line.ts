/**
 * « Observé 16 nd, raf. 20 · Portzic, 4 km, il y a 8 min »: one line near the forecast wind. Only a
 * fresh station close by and near sea level deserves that place; the others are in the « Observé » block.
 */
import { L } from '../i18n';
import '../styles/observed.css';
import type { AppContext } from '../app';
import { nearestFreshObservation, REFRESH_MS, type NearStation } from '../data/observations';
import { formatNumber, formatValue } from '../data/units';
import { clear, h } from '../ui/dom';
import { age, kilometres } from './observed';

const CLOSE_KM = 15;

export interface ObservedLineDeps {
  near?: (lat: number, lon: number) => Promise<NearStation | null>;
  visible?: (el: HTMLElement) => boolean;
}

/** Returns what stops it; a line taken off the page without it stops at its next turn. */
export function fillObservedLine(el: HTMLElement, ctx: AppContext, place: { lat: number; lon: number }, deps: ObservedLineDeps = {}): () => void {
  const near = deps.near ?? nearestFreshObservation;
  const visible = deps.visible ?? ((e) => !document.hidden && (e.checkVisibility?.({ contentVisibilityAuto: false }) ?? true));
  let shown: NearStation | null = null;
  let stopped = false;

  const draw = () => {
    clear(el);
    if (!shown || shown.km > CLOSE_KM || shown.high) return;
    const { units } = ctx.settings.get();
    const gust = shown.gust === null ? '' : L(`, raf. ${formatNumber(shown.gust, 'speed', units)}`, `, gusts ${formatNumber(shown.gust, 'speed', units)}`);
    el.append(h('strong', null, L(`Observé ${formatValue(shown.speed, 'speed', units)}${gust}`, `Observed ${formatValue(shown.speed, 'speed', units)}${gust}`)), ` · ${shown.name}, ${kilometres(shown.km)}, ${age(shown.ageS)}`);
  };
  const load = async () => {
    const found = await near(place.lat, place.lon);
    if (stopped) return;
    shown = found;
    draw();
  };
  const stopSettings = ctx.settings.subscribe?.(draw);
  const timer = setInterval(() => {
    if (!el.isConnected) stop();
    else if (visible(el)) void load();
  }, REFRESH_MS);
  const stop = () => {
    stopped = true;
    clearInterval(timer);
    stopSettings?.();
  };
  void load();
  return stop;
}
