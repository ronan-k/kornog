/**
 * Mer tab: waves, swell, wind sea, sea temperature and currents from the marine API.
 * Inland points get nulls (or a refusal): that is shown as « no marine data », not as an error.
 */
import type { AppContext } from '../app';
import { API, buildUrl, estimateCost, UpstreamError } from '../data/point-client';
import { forecastWindUrl, WIND_VARIABLES } from '../data/wind-request';
import { compass, convert, formatNumber, formatValue, unitLabel, type UnitKind, type UnitPrefs } from '../data/units';
import {
  arrowsPlugin,
  baseOptions,
  chartCard,
  extent,
  formatDay,
  hasData,
  horizonPlugin,
  lastIndex,
  lineSeries,
  nowPlugin,
  reportZone,
  TabLoader,
  timeRows,
  type ChartGroup,
  type OpenMeteoHourly,
  type PlaceCallbacks,
  type TabView,
  type Values
} from './charts';
import { fmtConverted, num, yFloor } from './meteogram';
import { BMS_FORCE, bulletinVerdict, seaBulletin, tideExtremes } from './sailing';
import { h, token } from '../ui/dom';

const VARIABLES = [
  'wave_height',
  'wave_direction',
  'wave_period',
  'swell_wave_height',
  'swell_wave_period',
  'swell_wave_direction',
  'wind_wave_height',
  'sea_surface_temperature',
  'ocean_current_velocity',
  'ocean_current_direction',
  'sea_level_height_msl'
] as const;
/** Wind at sea comes from the weather models, merged in by hour. */
const WIND = WIND_VARIABLES;
/** The same wind request the Prévision tab sends first: one call, shared by both tabs. */
export const windUrl = forecastWindUrl;
const DAYS = 16;
export const NO_MARINE_DATA = 'Pas de données marines pour ce point.';

export interface MarineResponse extends OpenMeteoHourly {
  hourly: Record<string, Values>;
}

/** True when the marine response carries at least one value for this place. */
export function hasMarineData(d: MarineResponse | null | undefined): boolean {
  if (!d?.hourly?.time?.length) return false;
  return VARIABLES.some((v) => v !== 'sea_level_height_msl' && hasData(d.hourly[v]));
}

/** The marine request (waves, swell, sea temperature, currents, tide): shared by the Mer tab and the cockpit. */
export function marineUrl(lat: number, lon: number): string {
  return buildUrl(API.marine, {
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    hourly: [...VARIABLES],
    forecast_days: DAYS,
    timezone: 'auto',
    // Currents come back in this unit too
    wind_speed_unit: 'ms',
    timeformat: 'unixtime'
  });
}

export function createMarineTab(ctx: AppContext, place: { lat: number; lon: number }, cb?: PlaceCallbacks): TabView {
  const url = marineUrl(place.lat, place.lon);
  const windRequest = windUrl(place.lat, place.lon);
  const loader = new TabLoader<MarineResponse>(ctx, {
    skeletonCount: 3,
    zoom: '48h',
    fetch: async () => {
      const [sea, wind] = await Promise.all([
        ctx.client.get<MarineResponse>(url, { cost: estimateCost({ variables: VARIABLES.length, days: DAYS }), ttlMs: 60 * 60_000 }),
        // Wind is a bonus: the sea data stands on its own if this fails
        ctx.client.get<MarineResponse>(windRequest, { cost: estimateCost({ variables: WIND.length, days: DAYS }), ttlMs: 60 * 60_000 }).catch(() => null)
      ]);
      // An old cached wind must not hide behind fresh sea data: the oldest copy sets the banner
      return {
        ...sea,
        data: mergeWind(sea.data, wind?.data ?? null),
        stale: sea.stale || (wind?.stale ?? false),
        fetchedAt: Math.min(sea.fetchedAt, wind?.fetchedAt ?? sea.fetchedAt)
      };
    },
    // The wind and the sailing bulletin it makes arrive first; waves, tide and currents fill in below
    early: {
      fetch: () => ctx.client.get<MarineResponse>(windRequest, { cost: estimateCost({ variables: WIND.length, days: DAYS }), ttlMs: 60 * 60_000 }),
      draw: (w: MarineResponse, body: HTMLElement) => {
        if (!w?.hourly?.time?.length) return;
        drawBulletin(ctx, w, body, w.hourly.time.map(Number), { tz: w.timezone, offset: w.utc_offset_seconds });
      }
    },
    empty: (d) => (hasMarineData(d) ? null : NO_MARINE_DATA),
    emptyOnError: (err) => (err instanceof UpstreamError && err.status >= 400 && err.status < 500 ? NO_MARINE_DATA : null),
    onLoaded: (d) => reportZone(cb, d),
    draw: (d, body, charts) => drawMarine(ctx, d, body, charts)
  });
  void loader.load();
  return { el: loader.el, render: () => loader.render(), suspend: () => loader.suspend(), destroy: () => loader.destroy() };
}

/** Copy the wind series onto the sea response's hours (same zone and step, maybe a shifted start). */
export function mergeWind(sea: MarineResponse, wind: MarineResponse | null): MarineResponse {
  if (!wind?.hourly?.time?.length || !sea?.hourly?.time?.length) return sea;
  const at = new Map(wind.hourly.time.map((t, i) => [Number(t), i]));
  const hourly = { ...sea.hourly };
  for (const k of WIND) {
    const src = wind.hourly[k] ?? [];
    hourly[k] = sea.hourly.time.map((t) => {
      const i = at.get(Number(t));
      return i === undefined ? null : (src[i] ?? null);
    });
  }
  return { ...sea, hourly };
}

const currentFormat = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Current speed already in the user's unit, one decimal (none for Beaufort). */
function currentText(converted: number | null | undefined, prefs: UnitPrefs): string {
  if (converted === null || converted === undefined || Number.isNaN(converted)) return '—';
  return `${prefs.speed === 'bft' ? Math.round(converted) : currentFormat.format(converted)} ${unitLabel('speed', prefs)}`;
}

/** Current speed (m/s in) with one decimal in the user's unit: 0,25 m/s reads « 0,5 nd », not « 0 nd ». */
export function formatCurrent(ms: number | null | undefined, prefs: UnitPrefs): string {
  return currentText(ms === null || ms === undefined ? null : convert(ms, 'speed', prefs), prefs);
}

const TIDE_DATUM_NOTE =
  'Hauteurs par rapport au niveau moyen de la mer, pas au zéro des cartes : ne pas s’en servir pour calculer une profondeur. Pour la navigation, utilisez l’annuaire des marées du SHOM.';

async function drawMarine(ctx: AppContext, d: MarineResponse, body: HTMLElement, charts: ChartGroup): Promise<void> {
  const prefs = ctx.settings.get().units;
  const time = d.hourly.time.map(Number);
  const zone = { tz: d.timezone, offset: d.utc_offset_seconds };
  charts.zone = zone.tz || zone.offset;
  const sync = `marine-${time[0]}`;
  const get = (k: string): Values => (d.hourly[k] ?? []).map((v) => (typeof v === 'number' ? v : null));
  const conv = (k: string, kind: UnitKind) => get(k).map((v) => (v === null ? null : convert(v, kind, prefs)));
  const dir = (v: number | null) => formatValue(v, 'direction', prefs);

  const draw = async (
    title: string,
    kind: UnitKind,
    lines: { key: string; label: string; colour: string; dash?: number[] }[],
    describe: string,
    arrows?: { key: string; convention: 'from' | 'to'; label: string },
    fmtOverride?: (v: number | null) => string
  ) => {
    const present = lines.filter((l) => hasData(d.hourly[l.key]));
    if (!present.length) return;
    const series = present.map((l) => conv(l.key, kind));
    const f = fmtOverride ?? ((v: number | null) => fmtConverted(v, kind, prefs));
    const last = Math.max(...series.map(lastIndex));
    const directions = arrows ? get(arrows.key) : null;
    const card = chartCard(title, describe, {
      head: ['Heure', ...present.map((l) => `${l.label} (${unitLabel(kind, prefs)})`), ...(arrows ? [arrows.label] : [])],
      rows: () => timeRows(time.slice(0, last + 1), zone.tz, [...series.map((s) => (i: number) => f(s[i])), ...(directions ? [(i: number) => dir(directions[i])] : [])], 3)
    });
    body.append(card.el);
    const end = last >= 0 && last < time.length - 1 ? [{ t: time[last], label: 'fin des données du modèle' }] : [];
    await charts.add(
      card.plot,
      (width) => {
        const o = baseOptions({ zone, width, height: 180, minSpan: kind === 'speed' ? convert(0.5, kind, prefs) : yFloor(kind, prefs), yLabel: unitLabel(kind, prefs), yFormat: (v) => num(v, kind === 'temperature' || kind === 'period' ? 0 : 1), sync, yRange: kind === 'temperature' ? [null, null] : [0, null] });
        present.forEach((l, i) => o.series.push(lineSeries({ label: l.label, colour: token(l.colour), width: i === 0 ? 2.5 : 1.75, dash: l.dash, format: f })));
        o.plugins = [nowPlugin(), horizonPlugin(end), ...(directions ? [arrowsPlugin(time, directions, arrows!.convention, token(present[0].colour))] : [])];
        return o;
      },
      [time, ...series]
    );
  };

  drawBulletin(ctx, d, body, time, zone);
  await drawTide(ctx, d, body, charts, time, zone, sync);

  const hExt = extent(get('wave_height'));
  const height = (v: number | null) => fmtConverted(v === null ? null : convert(v, 'waveHeight', prefs), 'waveHeight', prefs);
  await draw(
    'Hauteur des vagues',
    'waveHeight',
    [
      { key: 'wave_height', label: 'Mer totale', colour: '--series-1' },
      { key: 'swell_wave_height', label: 'Houle', colour: '--series-3', dash: [6, 3] },
      { key: 'wind_wave_height', label: 'Mer du vent', colour: '--series-5', dash: [2, 3] }
    ],
    hExt ? `Hauteur significative de ${height(hExt[0])} à ${height(hExt[1])}. Flèches dans le sens où vont les vagues : des vagues venant de l’ouest (O) pointent vers l’est.` : 'Pas de données de hauteur de vagues.',
    { key: 'wave_direction', convention: 'from', label: 'Provenance des vagues' }
  );
  const pExt = extent(get('wave_period'));
  await draw(
    'Période des vagues',
    'period',
    [
      { key: 'wave_period', label: 'Mer totale', colour: '--series-1' },
      { key: 'swell_wave_period', label: 'Houle', colour: '--series-3', dash: [6, 3] }
    ],
    pExt ? `Période de ${num(pExt[0], 0)} à ${num(pExt[1], 0)} s.` : 'Pas de données de période.',
    hasData(d.hourly.swell_wave_direction) ? { key: 'swell_wave_direction', convention: 'from', label: 'Provenance de la houle' } : undefined
  );
  const sst = extent(get('sea_surface_temperature'));
  await draw(
    'Température de la mer',
    'temperature',
    [{ key: 'sea_surface_temperature', label: 'Surface', colour: '--series-temp' }],
    sst ? `Eau de ${formatValue(sst[0], 'temperature', prefs)} à ${formatValue(sst[1], 'temperature', prefs)}.` : 'Pas de données de température de la mer.'
  );
  const cur = extent(get('ocean_current_velocity'));
  await draw(
    'Courants de surface',
    'speed',
    [{ key: 'ocean_current_velocity', label: 'Vitesse', colour: '--series-wind' }],
    cur ? `Courant jusqu’à ${formatCurrent(cur[1], prefs)}. Flèches dans le sens où porte le courant : un courant portant à l’est (E) pointe vers l’est.` : 'Pas de données de courant.',
    { key: 'ocean_current_direction', convention: 'to', label: 'Direction du courant' },
    (v) => currentText(v, prefs)
  );
}

function drawBulletin(ctx: AppContext, d: MarineResponse, body: HTMLElement, time: number[], zone: { tz: string; offset: number }) {
  const prefs = ctx.settings.get().units;
  const get = (k: string): Values => (d.hourly[k] ?? []).map((v) => (typeof v === 'number' ? v : null));
  const days = seaBulletin(
    {
      time,
      wind: get('wind_speed_10m'),
      windDir: get('wind_direction_10m'),
      gusts: get('wind_gusts_10m'),
      wave: get('wave_height'),
      swell: get('swell_wave_height'),
      swellPeriod: get('swell_wave_period'),
      swellDir: get('swell_wave_direction')
    },
    zone.tz || zone.offset,
    zone.offset
  );
  if (!days.length) return;
  const speed = (v: number | null) => (v === null ? '—' : formatValue(v, 'speed', prefs));
  const metres = (v: number | null) => (v === null ? '—' : formatValue(v, 'waveHeight', prefs));
  const label = (day: string) => formatDay(Date.parse(`${day}T12:00:00Z`) / 1000, 'UTC');
  const list = (ds: string[]) => `${ds.length === 1 ? 'le' : 'les'} ${ds.map(label).join(', ')}`;
  const v = bulletinVerdict(days);
  const summary =
    v.kind === 'strong'
      ? `Force ${BMS_FORCE} ou plus prévue ${list(v.days)} : seuil des bulletins météo spéciaux côtiers.${v.unknown.length ? ` Vent inconnu ${list(v.unknown)}.` : ''}`
      : v.kind === 'no-wind'
        ? `Prévision de vent indisponible : impossible de dire si la force ${BMS_FORCE} sera atteinte. Consultez le bulletin officiel.`
        : v.kind === 'partial'
          ? `Pas de force ${BMS_FORCE} prévue les jours où le vent est connu ; vent inconnu ${list(v.unknown)}.`
          : `Pas de force ${BMS_FORCE} prévue sur la période.`;
  const rows = days.map((x) =>
    h(
      'tr',
      { class: (x.force ?? 0) >= BMS_FORCE ? 'is-strong' : undefined },
      h('th', { scope: 'row' }, formatDay(Date.parse(`${x.day}T12:00:00Z`) / 1000, 'UTC')),
      h('td', null, x.windMax === null ? '—' : `${x.windFrom === null ? '' : compass(x.windFrom) + ' '}${x.windMin === null ? '—' : formatNumber(x.windMin, 'speed', prefs)}–${speed(x.windMax)}`),
      h('td', null, x.force === null ? '—' : `F${x.force}`),
      h('td', null, speed(x.gustMax)),
      h('td', null, metres(x.waveMax)),
      h('td', null, x.swellMax === null ? '—' : `${metres(x.swellMax)}${x.swellPeriod ? `, ${num(x.swellPeriod, 0)} s` : ''}${x.swellFrom === null ? '' : ` de ${compass(x.swellFrom)}`}`)
    )
  );
  body.append(
    h(
      'section.sea-bulletin',
      { 'aria-labelledby': 'sea-bulletin-title' },
      h('div.chart__head', null, h('h3.chart__title#sea-bulletin-title', null, 'Bulletin pour la voile')),
      h('p.chart__summary', null, summary),
      h(
        'div.chart__table-scroll',
        null,
        h(
          'table.sea-bulletin__table',
          null,
          h('thead', null, h('tr', null, ...['Jour', 'Vent', 'Force', 'Rafales', 'Mer', 'Houle'].map((c) => h('th', { scope: 'col' }, c)))),
          h('tbody', null, ...rows)
        )
      ),
      h('p.small.muted', null, 'Vent moyen à 10 m (modèles météo), mer et houle : hauteur significative maximale du jour.')
    )
  );
}

async function drawTide(
  ctx: AppContext,
  d: MarineResponse,
  body: HTMLElement,
  charts: ChartGroup,
  time: number[],
  zone: { tz: string; offset: number },
  sync: string
) {
  const level = (d.hourly.sea_level_height_msl ?? []).map((v) => (typeof v === 'number' ? v : null));
  if (!hasData(level)) return;
  const prefs = ctx.settings.get().units;
  const extremes = tideExtremes(time, level);
  const now = Date.now() / 1000;
  const upcoming = extremes.filter((e) => e.t >= now - 3 * 3600).slice(0, 8);
  const clock = (t: number) => new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: zone.tz }).format(t * 1000);
  const height = (v: number) => formatValue(v, 'waveHeight', prefs);
  const list = h(
    'ol.tide-list',
    { 'aria-label': 'Prochaines pleines et basses mers, hauteurs par rapport au niveau moyen de la mer et non au zéro des cartes' },
    ...upcoming.map((e) =>
      h('li', { class: `tide-list__item tide-list__item--${e.kind}` }, h('span.tide-list__kind', null, e.kind === 'high' ? 'Pleine mer' : 'Basse mer'), h('span', null, `${formatDay(e.t, zone.tz)} ${clock(e.t)}`), h('span.tide-list__h', null, height(e.h)))
    )
  );
  const next = upcoming.find((e) => e.t >= now);
  const summary = next
    ? `Prochaine ${next.kind === 'high' ? 'pleine mer' : 'basse mer'} ${formatDay(next.t, zone.tz)} à ${clock(next.t)}. ${TIDE_DATUM_NOTE}`
    : `Marée indicative. ${TIDE_DATUM_NOTE}`;
  const last = lastIndex(level);
  const card = chartCard('Marée', summary, {
    head: ['Heure', `Hauteur (${unitLabel('waveHeight', prefs)})`],
    rows: () => timeRows(time.slice(0, last + 1), zone.tz, [(i: number) => fmtConverted(level[i] === null ? null : convert(level[i] as number, 'waveHeight', prefs), 'waveHeight', prefs)], 1)
  }, list);
  body.append(card.el);
  const series = level.map((v) => (v === null ? null : convert(v, 'waveHeight', prefs)));
  await charts.add(
    card.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: 180, minSpan: yFloor('waveHeight', prefs), yLabel: unitLabel('waveHeight', prefs), yFormat: (v) => num(v, 1), sync, yRange: [null, null] });
      o.series.push(lineSeries({ label: 'Hauteur', colour: token('--series-3'), width: 2, format: (v) => fmtConverted(v, 'waveHeight', prefs) }));
      o.plugins = [nowPlugin()];
      return o;
    },
    [time, series]
  );
}
