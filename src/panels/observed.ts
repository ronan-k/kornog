/**
 * « Observé » : what the nearest stations measure now, next to what was forecast for the same hour.
 * Asks only while the block is on screen, five minutes apart at most, and stops with its panel.
 */
import { L, LOCALE } from '../i18n';
import '../styles/observed.css';
import type { AppContext } from '../app';
import { compareWithForecast, forecastAt, nearestStations, observations, type NearStation, type ObservationClient, type Provider, type Reading, type Station } from '../data/observations';
import { estimateCost } from '../data/point-client';
import { compass, formatNumber, formatValue, type UnitPrefs } from '../data/units';
import { forecastWindUrl, WIND_DAYS, WIND_VARIABLES } from '../data/wind-request';
import { isOffline } from '../ui/offline-badge';
import { clear, h, token, uid } from '../ui/dom';
import { cellColours } from './cell-colour';
import { fromCompass } from './sailing';

export interface HourlyWind {
  /** UNIX seconds. */
  time: number[];
  /** m/s. */
  speed: (number | null)[];
}

export interface ObservedDeps {
  client?: Pick<ObservationClient, 'around' | 'history'>;
  forecast?: (s: Station) => Promise<HourlyWind | null>;
  clock?: () => number;
  visible?: (el: HTMLElement) => boolean;
}

export const PROVIDER_LINKS: Record<Provider, [string, string]> = {
  openwindmap: ['OpenWindMap', 'https://openwindmap.org'],
  ffvl: ['FFVL', 'https://www.balisemeteo.com'],
  metar: [L('Aéroport (METAR)', 'Airport (METAR)'), 'https://aviationweather.gov'],
  meteoswiss: [L('MétéoSuisse', 'MeteoSwiss'), 'https://www.meteoswiss.admin.ch']
};

export const kilometres = (km: number) => `${new Intl.NumberFormat(LOCALE, { maximumFractionDigits: km < 10 ? 1 : 0 }).format(km)} km`;

export function age(s: number): string {
  const min = Math.round(s / 60);
  if (min < 1) return L('à l’instant', 'just now');
  if (min < 60) return L(`il y a ${min} min`, `${min} min ago`);
  const rest = String(min % 60).padStart(2, '0');
  return L(`il y a ${Math.floor(min / 60)} h ${rest}`, `${Math.floor(min / 60)} h ${rest} ago`);
}

export function clockTime(t: number, tz: string): string {
  const format = (zone?: string) => new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', timeZone: zone }).format(t * 1000);
  try {
    return format(tz);
  } catch {
    // A zone the browser does not know: the device's own
    return format();
  }
}

const SVG = 'http://www.w3.org/2000/svg';
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/** Points the way the wind goes; `from` is where it comes from. */
export function windArrow(from: number | null): SVGSVGElement | null {
  if (from === null) return null;
  const el = svg('svg', { viewBox: '0 0 24 24', class: 'observed__arrow', 'aria-hidden': 'true' });
  el.append(svg('path', { d: 'M12 2l7 10h-4.5v10h-5V12H5z', transform: `rotate(${(from + 180) % 360} 12 12)` }));
  return el;
}

/** A speed (m/s) on the colour of the map's wind scale. */
export function speedChip(ctx: AppContext, ms: number, text: string): HTMLElement {
  const c = cellColours('wind', ctx.store.get().palette ?? 'default', ms, token('--color-surface-solid'));
  return h('span.observed__speed', { style: `background:${c.background};color:${c.color}` }, text);
}

const HISTORY_S = 3 * 3600;
const W = 300;
const H = 72;

/** Mean, gusts and forecast over the last three hours. */
function trend(history: Reading[], forecast: HourlyWind | null, now: number, prefs: UnitPrefs): HTMLElement | null {
  if (history.length < 2) return null;
  const hours = forecast ? Array.from({ length: 13 }, (_, i) => now - HISTORY_S + i * 900).map((t) => ({ t, v: forecastAt(forecast, t) })) : [];
  const means = history.map((r) => r.speed);
  const gusts = history.flatMap((r) => (r.gust === null ? [] : [r.gust]));
  const top = Math.max(1, ...means, ...gusts, ...hours.map((p) => p.v ?? 0));
  const x = (t: number) => (Math.min(1, Math.max(0, (t - (now - HISTORY_S)) / HISTORY_S)) * W).toFixed(1);
  const y = (v: number) => (H - 2 - (v / (top * 1.1)) * (H - 4)).toFixed(1);
  const line = (points: { t: number; v: number | null }[], cls: string) => {
    let d = '';
    let pen = 'M';
    for (const p of points) {
      if (p.v === null) pen = 'M';
      else {
        d += `${pen}${x(p.t)} ${y(p.v)}`;
        pen = 'L';
      }
    }
    return svg('path', { d, class: cls });
  };
  const speed = (v: number) => formatValue(v, 'speed', prefs);
  const low = formatNumber(Math.min(...means), 'speed', prefs);
  const high = speed(Math.max(...means));
  const gustMax = gusts.length ? speed(Math.max(...gusts)) : null;
  const label = L(
    `Vent mesuré sur les 3 dernières heures : moyenne de ${low} à ${high}${gustMax ? `, rafales jusqu’à ${gustMax}` : ''}.`,
    `Measured wind over the last 3 hours: mean from ${low} to ${high}${gustMax ? `, gusts up to ${gustMax}` : ''}.`
  );
  const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'observed__trend', role: 'img', 'aria-label': label });
  chart.append(line(history.map((r) => ({ t: r.time, v: r.gust })), 'observed__gust'), line(hours, 'observed__forecast'), line(history.map((r) => ({ t: r.time, v: r.speed })), 'observed__mean'));
  const key = (cls: string, text: string) => h('span.observed__key', null, h(`span.observed__swatch.${cls}`, { 'aria-hidden': 'true' }), text);
  return h(
    'figure.observed__figure',
    null,
    h('figcaption', null, L(`3 dernières heures, maximum ${speed(top)}`, `Last 3 hours, peak ${speed(top)}`)),
    chart,
    h('div.observed__legend', null, key('is-mean', L('Moyen', 'Mean')), key('is-gust', L('Rafales', 'Gusts')), forecast ? key('is-forecast', L('Prévu', 'Forecast')) : null)
  );
}

const VERDICTS = {
  stronger: L('plus fort que prévu', 'stronger than forecast'),
  weaker: L('plus faible que prévu', 'lighter than forecast'),
  'as-forecast': L('conforme à la prévision', 'as forecast')
};

export function createObserved(ctx: AppContext, place: { lat: number; lon: number }, deps: ObservedDeps = {}): { el: HTMLElement; destroy: () => void } {
  const client = deps.client ?? observations;
  const clock = deps.clock ?? Date.now;
  const visible = deps.visible ?? ((el) => !document.hidden && el.isConnected && (el.checkVisibility?.() ?? true));
  const forecastFor =
    deps.forecast ??
    (async (s: Station) => {
      const r = await ctx.client.get<{ hourly: Record<string, (number | null)[]> }>(forecastWindUrl(s.lat, s.lon), { cost: estimateCost({ variables: WIND_VARIABLES.length, days: WIND_DAYS }), ttlMs: 60 * 60_000 });
      // A copy from long ago is not « the forecast » to compare with
      return r.stale ? null : { time: (r.data.hourly.time ?? []).map(Number), speed: r.data.hourly.wind_speed_10m ?? [] };
    });

  const titleId = uid('observed');
  const body = h('div.observed__body');
  const el = h('section.observed', { 'aria-labelledby': titleId }, h('h3.observed__title', { id: titleId }, L('Observé', 'Observed')), body);

  let stations: Station[] | null = null;
  let failed = false;
  /** History and forecast of the station shown first. */
  let detail: { id: string; history: Reading[]; forecast: HourlyWind | null } | null = null;
  let open = false;
  let disposed = false;
  let loading = false;
  const now = () => Math.floor(clock() / 1000);
  const offline = () => Boolean(ctx.connectivity && isOffline(ctx.connectivity));
  const near = () => nearestStations(stations ?? [], place, now());

  const say = (text: string, retry = false) => h('p.observed__say', null, text, retry ? h('button.btn', { type: 'button', onclick: () => void load() }, L('Réessayer', 'Try again')) : null);

  const meta = (s: NearStation) => {
    const altitude = s.alt === null ? '' : L(` · alt. ${Math.round(s.alt)} m`, ` · ${Math.round(s.alt)} m up`);
    return h(
      'p.observed__meta',
      null,
      h('span.observed__name', null, s.name),
      ` · ${kilometres(s.km)}${altitude} · ${age(s.ageS)} (${clockTime(s.time, s.tz)})`,
      s.stale ? h('span.observed__flag', null, L('Mesure ancienne', 'Old measure')) : null,
      s.high ? h('span.observed__flag', null, L('En hauteur : le vent y diffère de celui de la mer', 'High up: the wind there differs from the wind at sea')) : null
    );
  };

  const measure = (s: NearStation, prefs: UnitPrefs) => {
    const gust = s.gust === null ? null : formatValue(s.gust, 'speed', prefs);
    return h(
      'p.observed__now',
      null,
      windArrow(s.direction),
      s.direction === null ? null : h('span.observed__from', null, h('span', { 'aria-hidden': 'true' }, compass(s.direction)), h('span.sr-only', null, fromCompass(s.direction))),
      speedChip(ctx, s.speed, formatValue(s.speed, 'speed', prefs)),
      gust === null ? null : h('span.observed__gusts', null, L(`rafales ${gust}`, `gusts ${gust}`))
    );
  };

  const source = (list: NearStation[]) => {
    const providers = [...new Set(list.map((s) => s.provider))];
    const link = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
    return h(
      'p.observed__source',
      null,
      L('Mesures : ', 'Measures: '),
      ...providers.flatMap((p, i) => [i ? ', ' : null, link(PROVIDER_LINKS[p][1], PROVIDER_LINKS[p][0])]),
      L(', via ', ', via '),
      link(`https://winds.mobi/stations/${encodeURIComponent(list[0].id)}`, 'winds.mobi'),
      '.'
    );
  };

  function render() {
    if (disposed) return;
    const prefs = ctx.settings.get().units;
    // The block is redrawn every minute: the keyboard stays on the same control
    const controls = () => [...body.querySelectorAll<HTMLElement>('summary, a, button')];
    const focused = controls().indexOf(document.activeElement as HTMLElement);
    clear(body);
    // Keeps its height while it reads: what is below must not move under the finger
    el.toggleAttribute('data-loading', !stations && !failed && !offline());
    if (offline()) return void body.append(say(L('Pas d’observation sans réseau.', 'No observation without a network.')));
    if (!stations) return void body.append(failed ? say(L('Observations indisponibles pour le moment.', 'Observations are unavailable for now.'), true) : say(L('Recherche des stations proches…', 'Looking for nearby stations…')));
    const list = near();
    const [first, ...others] = list;
    if (!first) return void body.append(say(L('Aucune station à moins de 40 km n’a mesuré le vent depuis 2 h.', 'No station within 40 km has measured the wind in the last 2 hours.')));
    body.append(measure(first, prefs), meta(first));
    const mine = detail?.id === first.id ? detail : null;
    const predicted = mine?.forecast ? forecastAt(mine.forecast, first.time) : null;
    const verdict = compareWithForecast(first.speed, predicted);
    if (verdict && predicted !== null) {
      const p = formatValue(predicted, 'speed', prefs);
      const o = formatValue(first.speed, 'speed', prefs);
      body.append(h('p.observed__compare', { dataset: { verdict } }, L(`Prévu ${p}, observé ${o}, à la station et à la même heure : `, `Forecast ${p}, observed ${o}, at the station and at the same time: `), h('strong', null, VERDICTS[verdict]), '.'));
    }
    const chart = mine ? trend(mine.history, mine.forecast, now(), prefs) : null;
    if (chart || others.length) {
      const more: HTMLDetailsElement = h(
        'details.observed__more',
        { open, ontoggle: () => (open = more.open) },
        h('summary', null, others.length ? L('Dernières heures et autres stations', 'Last hours and other stations') : L('Dernières heures', 'Last hours')),
        chart,
        others.length ? h('ul.observed__others', null, ...others.map((s) => h('li', null, measure(s, prefs), meta(s)))) : null
      );
      body.append(more);
    }
    body.append(source(list));
    controls()[focused]?.focus({ preventScroll: true });
  }

  async function load() {
    if (disposed || loading) return;
    if (offline()) return render();
    loading = true;
    failed = false;
    if (!stations) render();
    try {
      stations = await client.around(place.lat, place.lon);
      render();
      const first = near()[0];
      if (first) {
        const [history, forecast] = await Promise.all([client.history(first.id).catch(() => []), forecastFor(first).catch(() => null)]);
        detail = { id: first.id, history, forecast };
        render();
      }
    } catch {
      failed = true;
      // What was read before stays, with its age
      render();
    } finally {
      loading = false;
    }
  }

  const tick = () => {
    // A minute after the panel went, nothing is left to keep
    if (!el.isConnected) return destroy();
    if (!visible(el)) return;
    // Ages move on even when the client still holds the same answer
    void load();
  };
  const timer = setInterval(tick, 60_000);
  const onNetwork = () => void load();
  document.addEventListener('visibilitychange', tick);
  window.addEventListener('online', onNetwork);
  window.addEventListener('offline', onNetwork);
  const stopSettings = ctx.settings.subscribe?.(() => render());
  const stopConnectivity = ctx.connectivity?.subscribe(() => render());

  function destroy() {
    disposed = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', tick);
    window.removeEventListener('online', onNetwork);
    window.removeEventListener('offline', onNetwork);
    stopSettings?.();
    stopConnectivity?.();
  }

  render();
  // Asked once the block is in the page: a tab built but never shown asks nothing
  setTimeout(() => {
    if (!disposed && el.isConnected && visible(el)) void load();
  }, 0);
  return { el, destroy };
}
