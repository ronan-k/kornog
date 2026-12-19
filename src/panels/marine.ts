/**
 * Mer tab: waves, swell, wind sea, sea temperature and currents from the marine API.
 * Inland points get nulls (or a refusal): that is shown as « no marine data », not as an error.
 */
import type { AppContext } from '../app';
import { API, buildUrl, estimateCost, UpstreamError } from '../data/point-client';
import { convert, formatValue, unitLabel, type UnitKind } from '../data/units';
import {
  arrowsPlugin,
  baseOptions,
  chartCard,
  extent,
  hasData,
  horizonPlugin,
  lastIndex,
  lineSeries,
  nowPlugin,
  reportZone,
  TabLoader,
  timeRows,
  token,
  type ChartGroup,
  type OpenMeteoHourly,
  type PlaceCallbacks,
  type TabView,
  type Values
} from './charts';
import { fmtConverted, num } from './meteogram';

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
  'ocean_current_direction'
] as const;
const DAYS = 16;
export const NO_MARINE_DATA = 'Pas de données marines pour ce point.';

interface MarineResponse extends OpenMeteoHourly {
  hourly: Record<string, Values>;
}

/** True when the marine response carries at least one value for this place. */
export function hasMarineData(d: MarineResponse | null | undefined): boolean {
  if (!d?.hourly?.time?.length) return false;
  return VARIABLES.some((v) => hasData(d.hourly[v]));
}

export function createMarineTab(ctx: AppContext, place: { lat: number; lon: number }, cb?: PlaceCallbacks): TabView {
  const url = buildUrl(API.marine, {
    latitude: place.lat.toFixed(4),
    longitude: place.lon.toFixed(4),
    hourly: [...VARIABLES],
    forecast_days: DAYS,
    timezone: 'auto',
    // Currents come back in this unit too
    wind_speed_unit: 'ms',
    timeformat: 'unixtime'
  });
  const loader = new TabLoader<MarineResponse>(ctx, {
    skeletonCount: 2,
    fetch: () => ctx.client.get<MarineResponse>(url, { cost: estimateCost({ variables: VARIABLES.length, days: DAYS }), ttlMs: 60 * 60_000 }),
    empty: (d) => (hasMarineData(d) ? null : NO_MARINE_DATA),
    emptyOnError: (err) => (err instanceof UpstreamError && err.status >= 400 && err.status < 500 ? NO_MARINE_DATA : null),
    onLoaded: (d) => reportZone(cb, d),
    draw: (d, body, charts) => drawMarine(ctx, d, body, charts)
  });
  void loader.load();
  return { el: loader.el, render: () => loader.render(), destroy: () => loader.destroy() };
}

async function drawMarine(ctx: AppContext, d: MarineResponse, body: HTMLElement, charts: ChartGroup): Promise<void> {
  const prefs = ctx.settings.get().units;
  const time = d.hourly.time.map(Number);
  const zone = { tz: d.timezone, offset: d.utc_offset_seconds };
  const sync = `marine-${time[0]}`;
  const get = (k: string): Values => (d.hourly[k] ?? []).map((v) => (typeof v === 'number' ? v : null));
  const conv = (k: string, kind: UnitKind) => get(k).map((v) => (v === null ? null : convert(v, kind, prefs)));
  const dir = (v: number | null) => formatValue(v, 'direction', prefs);

  const draw = async (
    title: string,
    kind: UnitKind,
    lines: { key: string; label: string; colour: string; dash?: number[] }[],
    describe: string,
    arrows?: { key: string; convention: 'from' | 'to'; label: string }
  ) => {
    const present = lines.filter((l) => hasData(d.hourly[l.key]));
    if (!present.length) return;
    const series = present.map((l) => conv(l.key, kind));
    const f = (v: number | null) => fmtConverted(v, kind, prefs);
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
        const o = baseOptions({ zone, width, height: 150, yLabel: unitLabel(kind, prefs), yFormat: (v) => num(v, kind === 'temperature' || kind === 'period' ? 0 : 1), sync, yRange: kind === 'temperature' ? [null, null] : [0, null] });
        present.forEach((l, i) => o.series.push(lineSeries({ label: l.label, colour: token(l.colour), width: i === 0 ? 2.5 : 1.75, dash: l.dash, format: f })));
        o.plugins = [nowPlugin(), horizonPlugin(end), ...(directions ? [arrowsPlugin(time, directions, arrows!.convention, token(present[0].colour))] : [])];
        return o;
      },
      [time, ...series]
    );
  };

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
    hExt ? `Hauteur significative de ${height(hExt[0])} à ${height(hExt[1])}. Les flèches indiquent où vont les vagues.` : 'Pas de données de hauteur de vagues.',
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
    cur ? `Courant jusqu’à ${formatValue(cur[1], 'speed', prefs)}. Les flèches indiquent où porte le courant.` : 'Pas de données de courant.',
    { key: 'ocean_current_direction', convention: 'to', label: 'Direction du courant' }
  );
}
