/**
 * Mer tab: waves, swell, wind sea, sea temperature and currents from the marine API.
 * Inland points get nulls (or a refusal): that is shown as « no marine data », not as an error.
 */
import { L, LOCALE } from '../i18n';
import type { AppContext } from '../app';
import { API, buildUrl, estimateCost, UpstreamError } from '../data/point-client';
import { forecastWindUrl, WIND_VARIABLES } from '../data/wind-request';
import { narrowsNear, streamAt } from '../data/streams';
import { placeTides, wavesOutside } from '../data/tides';
import { compass, convert, formatValue, unitLabel, type UnitKind, type UnitPrefs } from '../data/units';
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
import { sunUp, turnText } from './day-outlook';
import { windRange } from './days-ahead';
import { fmtConverted, num, yFloor } from './meteogram';
import { officialNote } from './official';
import { createObservedLevel } from './observed-level';
import { createSillCard, type SillCard } from './sill-view';
import { BMS_FORCE, bulletinText, fromCompass, seaBulletin } from './sailing';
import { approxClock, coefficientLabel, slackSentence, streamSentence, streamSource, streamSpeed, tideList, tideNotes, tideSource, tideTitle } from './tide-view';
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
export const NO_MARINE_DATA = L('Pas de données marines pour ce point.', 'No marine data for this point.');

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
  // One for the life of the tab: a redraw must not take what is being typed
  const sill = createSillCard(ctx, place);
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
        drawBulletin(ctx, place, w, body, w.hourly.time.map(Number), { tz: w.timezone, offset: w.utc_offset_seconds });
      }
    },
    empty: (d) => (hasMarineData(d) ? null : NO_MARINE_DATA),
    emptyOnError: (err) => (err instanceof UpstreamError && err.status >= 400 && err.status < 500 ? NO_MARINE_DATA : null),
    withoutData: () => {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const now = Date.now() / 1000;
      const el = knownWithoutNetwork(place, ctx.settings.get().units, now, zone);
      if (el && placeTides(place.lat, place.lon, [], null, now, now + 3600).kind === 'port') {
        sill.draw(zone);
        el.append(sill.el);
      }
      return el;
    },
    onLoaded: (d) => reportZone(cb, d),
    draw: (d, body, charts) => drawMarine(ctx, place, d, body, charts, sill)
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

const currentFormat = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Current speed already in the user's unit, one decimal (none for Beaufort). */
function currentText(converted: number | null | undefined, prefs: UnitPrefs): string {
  if (converted === null || converted === undefined || Number.isNaN(converted)) return '—';
  return `${prefs.speed === 'bft' ? Math.round(converted) : currentFormat.format(converted)} ${unitLabel('speed', prefs)}`;
}

/** Current speed (m/s in) with one decimal in the user's unit: 0,25 m/s reads « 0,5 nd », not « 0 nd ». */
export function formatCurrent(ms: number | null | undefined, prefs: UnitPrefs): string {
  return currentText(ms === null || ms === undefined ? null : convert(ms, 'speed', prefs), prefs);
}

async function drawMarine(ctx: AppContext, place: { lat: number; lon: number }, d: MarineResponse, body: HTMLElement, charts: ChartGroup, sill: SillCard): Promise<void> {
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
      head: [L('Heure', 'Time'), ...present.map((l) => `${l.label} (${unitLabel(kind, prefs)})`), ...(arrows ? [arrows.label] : [])],
      rows: () => timeRows(time.slice(0, last + 1), zone.tz, [...series.map((s) => (i: number) => f(s[i])), ...(directions ? [(i: number) => dir(directions[i])] : [])], 3)
    });
    body.append(card.el);
    const end = last >= 0 && last < time.length - 1 ? [{ t: time[last], label: L('fin des données du modèle', 'end of model data') }] : [];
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

  const outside = wavesOutside(place.lat, place.lon);
  if (outside) body.append(h('p.today__outside', { role: 'note' }, outside));
  // What the tab is opened for first: the tide, the stream, the waves
  await drawTide(ctx, place, d, body, charts, time, zone, sync);
  await drawStream(place, body, charts, zone, prefs);

  const hExt = extent(get('wave_height'));
  const height = (v: number | null) => fmtConverted(v === null ? null : convert(v, 'waveHeight', prefs), 'waveHeight', prefs);
  await draw(
    L('Hauteur des vagues', 'Wave height'),
    'waveHeight',
    [
      { key: 'wave_height', label: L('Mer totale', 'Total sea'), colour: '--series-1' },
      { key: 'swell_wave_height', label: L('Houle', 'Swell'), colour: '--series-3', dash: [6, 3] },
      { key: 'wind_wave_height', label: L('Mer du vent', 'Wind sea'), colour: '--series-5', dash: [2, 3] }
    ],
    hExt ? L(`Hauteur significative de ${height(hExt[0])} à ${height(hExt[1])}. Flèches dans le sens où vont les vagues : des vagues venant de l’ouest (O) pointent vers l’est.`, `Significant height from ${height(hExt[0])} to ${height(hExt[1])}. Arrows point where the waves are going: waves from the west (W) point east.`) : L('Pas de données de hauteur de vagues.', 'No wave height data.'),
    { key: 'wave_direction', convention: 'from', label: L('Provenance des vagues', 'Waves from') }
  );
  const pExt = extent(get('wave_period'));
  await draw(
    L('Période des vagues', 'Wave period'),
    'period',
    [
      { key: 'wave_period', label: L('Mer totale', 'Total sea'), colour: '--series-1' },
      { key: 'swell_wave_period', label: L('Houle', 'Swell'), colour: '--series-3', dash: [6, 3] }
    ],
    pExt ? L(`Période de ${num(pExt[0], 0)} à ${num(pExt[1], 0)} s.`, `Period from ${num(pExt[0], 0)} to ${num(pExt[1], 0)} s.`) : L('Pas de données de période.', 'No period data.'),
    hasData(d.hourly.swell_wave_direction) ? { key: 'swell_wave_direction', convention: 'from', label: L('Provenance de la houle', 'Swell from') } : undefined
  );
  drawBulletin(ctx, place, d, body, time, zone);
  sill.draw(zone.tz);
  body.append(sill.el);
  body.append(createObservedLevel(ctx, place, {}, zone.tz));
  const sst = extent(get('sea_surface_temperature'));
  await draw(
    L('Température de la mer', 'Sea temperature'),
    'temperature',
    [{ key: 'sea_surface_temperature', label: 'Surface', colour: '--series-temp' }],
    sst ? L(`Eau de ${formatValue(sst[0], 'temperature', prefs)} à ${formatValue(sst[1], 'temperature', prefs)}.`, `Water from ${formatValue(sst[0], 'temperature', prefs)} to ${formatValue(sst[1], 'temperature', prefs)}.`) : L('Pas de données de température de la mer.', 'No sea temperature data.')
  );
  const cur = extent(get('ocean_current_velocity'));
  await draw(
    L('Courants au large (modèle)', 'Offshore currents (model)'),
    'speed',
    [{ key: 'ocean_current_velocity', label: L('Vitesse', 'Speed'), colour: '--series-wind' }],
    cur ? L(`Courant jusqu’à ${formatCurrent(cur[1], prefs)}. Flèches dans le sens où porte le courant : un courant portant à l’est (E) pointe vers l’est. La maille du modèle fait plusieurs kilomètres : elle ne voit pas les courants des goulets, des raz et des passes, qui atteignent plusieurs nœuds.${narrowsNear(place.lat, place.lon) ? ` Ne pas se servir de ce chiffre près d’ici : ${narrowsNear(place.lat, place.lon)!.name}.` : ''}`, `Current up to ${formatCurrent(cur[1], prefs)}. Arrows point where the current sets: a current setting east (E) points east. The model grid is several kilometres wide: it does not see the streams of narrows, races and channels, which reach several knots.${narrowsNear(place.lat, place.lon) ? ` Do not use this figure near here: ${narrowsNear(place.lat, place.lon)!.name}.` : ''}`) : L('Pas de données de courant.', 'No current data.'),
    { key: 'ocean_current_direction', convention: 'to', label: L('Direction du courant', 'Current sets towards') },
    (v) => currentText(v, prefs)
  );
}

function drawBulletin(ctx: AppContext, place: { lat: number; lon: number }, d: MarineResponse, body: HTMLElement, time: number[], zone: { tz: string; offset: number }) {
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
    zone.offset,
    (t) => sunUp(t, place.lat, place.lon)
  );
  if (!days.length) return;
  const speed = (v: number | null) => (v === null ? '—' : formatValue(v, 'speed', prefs));
  const metres = (v: number | null) => (v === null ? '—' : formatValue(v, 'waveHeight', prefs));
  const label = (day: string) => formatDay(Date.parse(`${day}T12:00:00Z`) / 1000, 'UTC');
  const summary = bulletinText(days, { speed: (x) => formatValue(x, 'speed', prefs), day: label });
  const heads = L(['Jour', 'Vent', 'Force', 'Rafales', 'Mer', 'Houle'], ['Day', 'Wind', 'Force', 'Gusts', 'Sea', 'Swell']);
  // The label is shown in front of the value when large text stacks the row
  const cell = (i: number, value: string) => h('td', { dataset: { label: heads[i] } }, value);
  const rows = days.map((x) =>
    h(
      'tr',
      { class: (x.force ?? 0) >= BMS_FORCE ? 'is-strong' : undefined },
      h('th', { scope: 'row' }, formatDay(Date.parse(`${x.day}T12:00:00Z`) / 1000, 'UTC')),
      cell(1, x.windMax === null || x.windMin === null ? '—' : `${turnText(x.windDirs)} ${windRange([x.windMin, x.windMax], prefs)} ${unitLabel('speed', prefs)}`.trim()),
      cell(2, x.forceDay === null ? '—' : `F${x.forceDay}`),
      cell(3, x.gustNight === null ? speed(x.gustDay) : L(`${speed(x.gustDay)}, nuit ${speed(x.gustNight)}`, `${speed(x.gustDay)}, night ${speed(x.gustNight)}`)),
      cell(4, metres(x.waveMax)),
      cell(5, x.swellMax === null ? '—' : `${metres(x.swellMax)}${x.swellPeriod ? `, ${num(x.swellPeriod, 0)} s` : ''}${x.swellFrom === null ? '' : ` ${fromCompass(x.swellFrom)}`}`)
    )
  );
  body.append(
    h(
      'section.sea-bulletin',
      { 'aria-labelledby': 'sea-bulletin-title' },
      h('div.chart__head', null, h('h3.chart__title', { id: 'sea-bulletin-title' }, L('Bulletin pour la voile', 'Sailing summary'))),
      h('p.chart__summary', null, summary),
      officialNote(L('Ce résumé est calculé, ce n’est pas un avis. Avant de sortir, lisez le', 'This summary is computed: it is not an official warning. Before you go out, read the')),
      h(
        'div.chart__table-scroll',
        null,
        h(
          'table.sea-bulletin__table',
          null,
          h('thead', null, h('tr', null, ...heads.map((c) => h('th', { scope: 'col' }, c)))),
          h('tbody', null, ...rows)
        )
      ),
      h('p.small.muted', null, L('Vent moyen à 10 m et rafales de jour, du lever au coucher du soleil ; la nuit est dite quand elle souffle nettement plus fort. Mer et houle : hauteur significative maximale du jour.', 'Mean wind at 10 m and gusts by day, from sunrise to sunset; the night is told when it blows clearly stronger. Sea and swell: highest significant height of the day.'))
    )
  );
}

/** Tide of the port nearby and stream of the narrows need no network: only the forecast does. */
export function knownWithoutNetwork(place: { lat: number; lon: number }, prefs: UnitPrefs, now: number, tz: string): HTMLElement | null {
  const tides = placeTides(place.lat, place.lon, [], null, now - 3 * 3600, now + 48 * 3600);
  const stream = streamSentence(place.lat, place.lon, now, tz, prefs);
  if (tides.kind !== 'port' && !stream) return null;
  return h(
    'section.offline-known',
    null,
    h('p', null, h('strong', null, L('Sans réseau, Kornog calcule encore ceci. ', 'Without a network, Kornog can still compute this. ')), L('Heures à l’heure de cet appareil.', 'Times are in this device’s time zone.')),
    tides.kind === 'port'
      ? h('div', null, h('h3.chart__title', null, tideTitle(tides)), h('p.chart__summary', null, tideNotes(tides)), tideList(tides, place, tz, prefs), tideSource(tides, coefficientLabel(place, now) !== null))
      : null,
    stream
      ? h('div', null, h('h3.chart__title', null, L('Courant de marée', 'Tidal stream')), h('p.chart__summary', null, `${stream} ${slackSentence(place.lat, place.lon, now, tz, prefs) ?? ''}`), streamSource(slackSentence(place.lat, place.lon, now, tz, prefs) !== null))
      : null
  );
}

async function drawTide(
  ctx: AppContext,
  place: { lat: number; lon: number },
  d: MarineResponse,
  body: HTMLElement,
  charts: ChartGroup,
  time: number[],
  zone: { tz: string; offset: number },
  sync: string
) {
  const series = (d.hourly.sea_level_height_msl ?? []).map((v) => (typeof v === 'number' ? v : null));
  const now = Date.now() / 1000;
  const tides = placeTides(place.lat, place.lon, time, series, now - 3 * 3600, time[time.length - 1]);
  if (tides.kind === 'none') {
    if (tides.why) body.append(h('section.tide-none', null, h('h3.chart__title', null, L('Marée', 'Tide')), h('p.chart__summary', null, tideNotes(tides)), tideSource(tides, false)));
    return;
  }
  const prefs = ctx.settings.get().units;
  const next = tides.extremes.find((e) => e.t >= now);
  const coefficient = next?.kind === 'high' ? coefficientLabel(place, next.t, true) : null;
  const summary = L(`${next ? `Prochaine ${next.kind === 'high' ? 'pleine mer' : 'basse mer'} ${formatDay(next.t, zone.tz)} vers ${approxClock(next.t, zone.tz)}${coefficient ? `, ${coefficient}` : ''}. ` : ''}${tideNotes(tides)}`, `${next ? `Next ${next.kind === 'high' ? 'high water' : 'low water'} ${formatDay(next.t, zone.tz)} around ${approxClock(next.t, zone.tz)}${coefficient ? `, ${coefficient}` : ''}. ` : ''}${tideNotes(tides)}`);
  const list = tideList(tides, place, zone.tz, prefs);
  const known = coefficientLabel(place, now) !== null;
  const { level } = tides;
  const last = lastIndex(level);
  const unit = unitLabel('waveHeight', prefs);
  const values = level.map((v) => (v === null ? null : convert(v, 'waveHeight', prefs)));
  const card = chartCard(tideTitle(tides), summary, {
    head: [L('Heure', 'Time'), L(`Hauteur (${unit})`, `Height (${unit})`)],
    rows: () => timeRows(time.slice(0, last + 1), zone.tz, [(i: number) => fmtConverted(values[i], 'waveHeight', prefs)], 1)
  }, h('div', null, list, tideSource(tides, known)));
  body.append(card.el);
  await charts.add(
    card.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: 180, minSpan: yFloor('waveHeight', prefs), yLabel: unit, yFormat: (v) => num(v, 1), sync, yRange: [null, null] });
      o.series.push(lineSeries({ label: L('Hauteur', 'Height'), colour: token('--series-3'), width: 2, format: (v) => fmtConverted(v, 'waveHeight', prefs) }));
      o.plugins = [nowPlugin()];
      return o;
    },
    [time, values]
  );
}

const STREAM_H = 48;
/** Half-hour rows: « 16 h » twice would hide which is which. */
const hourMinute = (t: number, tz: string) => new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(t * 1000);

/** Tidal stream of the narrows nearby, every half hour over two days. */
async function drawStream(place: { lat: number; lon: number }, body: HTMLElement, charts: ChartGroup, zone: { tz: string; offset: number }, prefs: UnitPrefs) {
  const narrows = narrowsNear(place.lat, place.lon);
  if (!narrows) return;
  const now = Date.now() / 1000;
  const sentence = streamSentence(place.lat, place.lon, now, zone.tz, prefs) as string;
  const start = Math.floor(now / 3600) * 3600;
  const time = Array.from({ length: STREAM_H * 2 + 1 }, (_, i) => start + i * 1800);
  const streams = time.map((t) => streamAt(narrows, t));
  if (streams.some((s) => s === null)) {
    body.append(h('section.tide-none', null, h('h3.chart__title', null, L('Courant de marée', 'Tidal stream')), h('p.chart__summary', null, sentence), streamSource(false)));
    return;
  }
  const kind: UnitPrefs = prefs.speed === 'bft' ? { ...prefs, speed: 'kt' } : prefs;
  const speeds = streams.map((s) => convert(s!.speed, 'speed', kind));
  const directions = streams.map((s) => s!.to);
  const unit = unitLabel('speed', kind);
  const card = chartCard(L(`Courant de marée : ${narrows.name}`, `Tidal stream: ${narrows.name}`), L(`${sentence} ${slackSentence(place.lat, place.lon, now, zone.tz, prefs) ?? ''} Flèches dans le sens où porte le courant.`, `${sentence} ${slackSentence(place.lat, place.lon, now, zone.tz, prefs) ?? ''} Arrows point where the stream sets.`), {
    head: [L('Heure', 'Time'), L(`Vitesse (${unit})`, `Speed (${unit})`), L('Porte au', 'Sets towards')],
    rows: () => time.flatMap((t, i) => (t < now - 1800 ? [] : [[`${formatDay(t, zone.tz)} ${hourMinute(t, zone.tz)}`, streamSpeed(streams[i]!.speed, prefs), compass(directions[i])]]))
  }, streamSource(true));
  body.append(card.el);
  await charts.add(
    card.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: 170, minSpan: 1, yLabel: unit, yFormat: (v) => num(v, 1), sync: `stream-${start}`, yRange: [0, null] });
      o.series.push(lineSeries({ label: L('Courant', 'Stream'), colour: token('--series-wind'), width: 2.5, format: (v) => (v === null ? '—' : `${num(v, 1)} ${unit}`) }));
      o.plugins = [nowPlugin(), arrowsPlugin(time, directions, 'to', token('--series-wind'))];
      return o;
    },
    [time, speeds]
  );
}
