/**
 * The wind of the map, in place of a forecast that the point service refuses or cannot give. A
 * stand-in and said to be one: a few hours of wind, the model and run they are read from, until when
 * the forecast is refused. It asks for the forecast again by itself.
 */
import { L, LOCALE } from '../i18n';
import '../styles/map-wind.css';
import type { AppContext } from '../app';
import { dayKey } from '../data/day';
import type { MapWind, MapWindRow } from '../data/map-wind';
import { NetworkError, RateLimitedError, UpstreamError } from '../data/point-client';
import { compass, formatValue } from '../data/units';
import { clear, h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { formatDay, formatDayHour, formatHour } from './charts';
import { speedChip, windArrow } from './observed';
import { runText } from './sources';

const MINUTE = 60_000;
/** A quota spent for the day or the hour: asked again this often, in case the connection changed. */
const SPENT_RETRY = 10 * MINUTE;
const DOWN_RETRY = 2 * MINUTE;
/** The boats of a marina share one address: they do not all ask at the same second. */
const SPREAD = 20_000;

export type ReadWind = (onChange: (wind: MapWind) => void, signal: AbortSignal) => Promise<MapWind | null>;

export interface MapWindOptions {
  /** Asks for the forecast, quietly. Rejects while it is still refused; the panel takes over when it is not. */
  ask: () => Promise<void>;
  /** The map has no wind here, or cannot be read. */
  nothing: () => void;
  read: ReadWind;
}

export interface MapWindView {
  el: HTMLElement;
  /** Why there is no forecast. */
  say(err: unknown): void;
  refresh(): void;
  destroy(): void;
}

/** Reads through the code of the map, which is only loaded with it. */
export function windOfMap(ctx: AppContext, place: { lat: number; lon: number }): ReadWind {
  return async (onChange, signal) => {
    const [{ readMapWind }, { PointReader }, { omBlockCache }] = await Promise.all([import('../data/map-wind'), import('../layers/point-read'), import('../layers/block-cache')]);
    const reader = new PointReader((url, init) => fetch(url, init), signal, omBlockCache());
    return readMapWind({ runs: ctx.runs, read: (...asked) => reader.read(...asked) }, place, ctx.store.get().models?.atmosphere, onChange, signal);
  };
}

/** A copy kept on the device whose last hour is over. */
export function outdated(r: { stale: boolean; data: { hourly?: { time?: ArrayLike<number | string> } } }): boolean {
  const time = r.data.hourly?.time;
  return r.stale && !!time?.length && Number(time[time.length - 1]) * 1000 < Date.now();
}

/** Why the client answered with a copy. */
export function noAnswer(ctx: AppContext): Error {
  const wait = ctx.client.budget?.refusedFor() ?? 0;
  return wait > 0 ? new RateLimitedError(wait, false, ctx.client.budget.renewal) : new NetworkError('');
}

/** The service is out of reach, so the zone of the place is unknown: the hours are those of the device. */
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function clockText(ms: number): string {
  if (ms - Date.now() > 12 * 60 * MINUTE) return formatDayHour(ms / 1000, zone());
  return new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone() }).format(ms);
}

function reasonText(err: unknown): string {
  if (err instanceof RateLimitedError) {
    if (err.local) {
      const at = clockText(Date.now() + err.retryAfterSeconds * 1000);
      return L(`Kornog a atteint sa part de l’offre gratuite sur cet appareil : pas de prévision détaillée avant ${at} environ.`, `Kornog has used its share of the free service on this device: no detailed forecast before about ${at}.`);
    }
    return err.until
      ? L(`Open-Meteo refuse la prévision détaillée à votre connexion, sans doute jusque vers ${clockText(err.until)}.`, `Open-Meteo refuses the detailed forecast to your connection, probably until about ${clockText(err.until)}.`)
      : L('Open-Meteo refuse la prévision détaillée à votre connexion pour le moment.', 'Open-Meteo refuses the detailed forecast to your connection for now.');
  }
  if (err instanceof UpstreamError) return L('Open-Meteo ne donne pas la prévision détaillée pour le moment.', 'Open-Meteo is not giving the detailed forecast for now.');
  return L('Open-Meteo est injoignable : pas de prévision détaillée pour le moment.', 'Open-Meteo cannot be reached: no detailed forecast for now.');
}

function retryDelay(err: unknown): number {
  if (!(err instanceof RateLimitedError)) return DOWN_RETRY;
  const held = err.retryAfterSeconds * 1000 + 2000;
  return err.until ? Math.max(held, Math.min(SPENT_RETRY, err.until - Date.now())) : held;
}

export function createMapWind(ctx: AppContext, { ask, nothing, read }: MapWindOptions): MapWindView {
  const ctl = new AbortController();
  const reason = h('span', null);
  const still = h('span.map-wind__still', null);
  const button = h('button.btn', { type: 'button', onclick: () => void again(true) }, icon(ICONS.refresh), L('Réessayer', 'Try again'));
  const source = h('span', null, L('Lecture en cours…', 'Reading…'));
  const limits = h('p.map-wind__limits', { hidden: true });
  const table = h('div', null, h('div.skeleton.map-wind__waiting', { 'aria-hidden': 'true' }));
  const el = h(
    'section.map-wind',
    { 'aria-label': L('Vent lu sur la carte', 'Wind read from the map') },
    h('div.map-wind__head', null, h('h3.map-wind__title', null, L('Vent lu sur la carte', 'Wind read from the map')), button),
    h('p.map-wind__source', { role: 'status' }, source, ' ', reason, ' ', still),
    table,
    limits
  );
  let wind: MapWind | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asking = false;

  const say = (err: unknown) => {
    reason.textContent = reasonText(err);
    clearTimeout(timer);
    if (!ctl.signal.aborted) timer = setTimeout(() => void again(), retryDelay(err) + Math.random() * SPREAD);
  };

  const again = async (byUser = false) => {
    if (asking || ctl.signal.aborted) return;
    asking = true;
    still.textContent = '';
    button.setAttribute('aria-busy', 'true');
    try {
      await ask();
    } catch (err) {
      if (ctl.signal.aborted) return;
      say(err);
      if (byUser) still.textContent = L(`Toujours refusée à ${clockText(Date.now())}.`, `Still refused at ${clockText(Date.now())}.`);
    } finally {
      asking = false;
      button.removeAttribute('aria-busy');
    }
  };

  const cells = (r: MapWindRow, gusts: boolean): HTMLElement[] => {
    const colspan = gusts ? '3' : '2';
    if (r.state === 'waiting') return [h('td', { colspan }, h('span.sr-only', null, L('en cours de lecture', 'being read')), h('span', { 'aria-hidden': 'true' }, '…'))];
    if (r.state === 'missing') return [h('td.map-wind__none', { colspan }, L('pas de valeur', 'no value'))];
    const { units } = ctx.settings.get();
    const speed = (v: number | null) => h('td', null, v === null ? '—' : speedChip(ctx, v, formatValue(v, 'speed', units)));
    const from = r.direction;
    const direction = from === null ? h('td', null, '—') : h('td.map-wind__from', null, windArrow(from), `${compass(from)} `, h('span.map-wind__degrees', null, `${Math.round(from) % 360}°`));
    return [speed(r.speed), ...(gusts ? [speed(r.gust)] : []), direction];
  };

  const refresh = () => {
    if (!wind) return;
    const { model, gusts, rows } = wind;
    const tz = zone();
    const runs = [...new Set(rows.map((r) => runText(r.run / 1000)))].join(L(' puis ', ' then '));
    // Written once: each hour that lands must not be announced
    const said = `${model.short} (${runs}).`;
    if (source.textContent !== said) source.textContent = said;
    limits.hidden = false;
    limits.textContent = L(
      `Une heure sur trois, à l’heure de votre appareil. Vent seul${gusts ? '' : ', sans les rafales, absentes de cette carte'} : ce n’est pas la prévision complète.`,
      `One hour in three, in your device’s time. Wind only${gusts ? '' : ', without gusts, which this map does not have'}: this is not the full forecast.`
    );
    const days = new Map<string, MapWindRow[]>();
    for (const r of rows) {
      const key = dayKey(r.time / 1000, tz);
      days.set(key, [...(days.get(key) ?? []), r]);
    }
    // The first day stands for « Heure »: on a phone the wind itself must fit in the half-height sheet
    const dayName = (day: MapWindRow[]) => formatDay(day[0].time / 1000, tz);
    const first = [h('span.sr-only', null, L('Heure, ', 'Time, ')), h('span.map-wind__date', null, dayName([...days.values()][0]))];
    const heads = [first, L('Vent', 'Wind'), ...(gusts ? [L('Rafales', 'Gusts')] : []), L('Vient de', 'From')];
    clear(table);
    table.append(
      h(
        'table.map-wind__table',
        { 'aria-busy': String(rows.some((r) => r.state === 'waiting')), 'aria-label': L('Vent des prochaines heures', 'Wind of the coming hours') },
        h('thead', null, h('tr', null, heads.map((t) => h('th', { scope: 'col' }, t)))),
        [...days.values()].map((day, i) =>
          h(
            'tbody',
            null,
            i ? h('tr', null, h('th.map-wind__date', { scope: 'rowgroup', colspan: String(heads.length) }, dayName(day))) : null,
            day.map((r) => h('tr', null, h('th', { scope: 'row' }, formatHour(r.time / 1000, tz)), cells(r, gusts)))
          )
        )
      )
    );
  };

  const online = () => void again();
  window.addEventListener('online', online);
  void read((w) => {
    if (ctl.signal.aborted) return;
    wind = w;
    refresh();
  }, ctl.signal)
    .catch(() => null)
    .then((found) => {
      if (!found && !ctl.signal.aborted) nothing();
    });

  return {
    el,
    say,
    refresh,
    destroy: () => {
      ctl.abort();
      clearTimeout(timer);
      window.removeEventListener('online', online);
      el.remove();
    }
  };
}
