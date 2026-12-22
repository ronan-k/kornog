/**
 * Wind of the opened place at the hour of the timeline, for phones: the forecast sheet leaves the
 * timeline in sight, and this line says what the hour changes there. It sends the forecast panel's
 * own wind request, so both show the same numbers and share one call.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { estimateCost } from '../data/point-client';
import { beaufort, compass, formatValue, type UnitPrefs } from '../data/units';
import { forecastWindUrl, WIND_DAYS, WIND_VARIABLES } from '../data/wind-request';
import { h } from './dom';

type Series = (number | null)[] | undefined;
export interface PlaceWind {
  hourly: { time: number[]; wind_speed_10m?: Series; wind_gusts_10m?: Series; wind_direction_10m?: Series };
}

const UNKNOWN = L('vent inconnu à cette heure', 'wind unknown at this time');

/** « ONO 19 nd, raf. 29 » at `time`; an unknown wind is said, never shown as calm. */
export function windAt(data: PlaceWind, time: Date, prefs: UnitPrefs): string {
  const t = time.getTime() / 1000;
  const { hourly } = data;
  const i = hourly.time.findIndex((x) => Math.abs(x - t) <= 1800);
  const speed = hourly.wind_speed_10m?.[i];
  if (typeof speed !== 'number') return UNKNOWN;
  const gust = hourly.wind_gusts_10m?.[i];
  const from = hourly.wind_direction_10m?.[i];
  const say = (v: number, unit: boolean) => (prefs.speed === 'bft' ? `F${beaufort(v)}` : unit ? formatValue(v, 'speed', prefs) : formatValue(v, 'speed', prefs).split(' ')[0]);
  const wind = `${typeof from === 'number' ? `${compass(from)} ` : ''}${say(speed, true)}`;
  return typeof gust === 'number' ? L(`${wind}, raf. ${say(gust, false)}`, `${wind}, gusts ${say(gust, false)}`) : wind;
}

export class PlaceHour {
  readonly el = h('span.place-hour', { hidden: true });
  private time: Date | null = null;
  private key = '';
  private data: PlaceWind | 'loading' | 'failed' | null = null;

  /** `enabled`: whether the line is shown at all (phones), asked again at each change. */
  constructor(private ctx: Pick<AppContext, 'store' | 'settings' | 'client'>, private enabled: () => boolean) {
    ctx.store.on(['point'], () => this.sync());
    ctx.settings.subscribe(() => this.paint());
    this.sync();
  }

  setTime(time: Date | null): void {
    this.time = time;
    this.sync();
  }

  private sync(): void {
    const p = this.ctx.store.get().point;
    const url = p && this.enabled() ? forecastWindUrl(p.lat, p.lon) : '';
    if (url !== this.key) {
      this.key = url;
      this.data = url ? 'loading' : null;
      if (url) void this.load(url);
    }
    this.paint();
  }

  private async load(url: string): Promise<void> {
    let data: PlaceWind | 'failed';
    try {
      data = (await this.ctx.client.get<PlaceWind>(url, { cost: estimateCost({ variables: WIND_VARIABLES.length, days: WIND_DAYS }), ttlMs: 60 * 60_000 })).data;
    } catch {
      data = 'failed';
    }
    if (url !== this.key) return;
    this.data = data;
    this.paint();
  }

  private paint(): void {
    const { data, time } = this;
    this.el.hidden = !data;
    if (!data) this.el.textContent = '';
    else if (data === 'failed') this.el.textContent = L('vent non chargé', 'wind not loaded');
    else this.el.textContent = data === 'loading' || !time ? L('vent…', 'wind…') : windAt(data, time, this.ctx.settings.get().units);
  }
}
