/**
 * Air tab: European air quality index with its French band label, pollutants, UV and pollen
 * (pollen only where CAMS Europe provides it).
 */
import type { AppContext } from '../app';
import { API, buildUrl, estimateCost, UpstreamError } from '../data/point-client';
import { h, token } from '../ui/dom';
import {
  baseOptions,
  chartCard,
  extent,
  formatDayHour,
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
import { num } from './meteogram';

const POLLEN = ['alder_pollen', 'birch_pollen', 'grass_pollen', 'olive_pollen', 'ragweed_pollen', 'mugwort_pollen'] as const;
const VARIABLES = ['european_aqi', 'pm2_5', 'pm10', 'ozone', 'nitrogen_dioxide', 'dust', 'uv_index', ...POLLEN] as const;
const DAYS = 5;
const NO_AIR_DATA = 'Pas de données de qualité de l’air pour ce point.';

const POLLEN_LABELS: Record<(typeof POLLEN)[number], string> = {
  alder_pollen: 'Aulne',
  birch_pollen: 'Bouleau',
  grass_pollen: 'Graminées',
  olive_pollen: 'Olivier',
  ragweed_pollen: 'Ambroisie',
  mugwort_pollen: 'Armoise'
};

/** European AQI bands (EEA), with their French labels. */
export const AQI_BANDS = [
  { max: 20, label: 'Bon' },
  { max: 40, label: 'Moyen' },
  { max: 60, label: 'Dégradé' },
  { max: 80, label: 'Mauvais' },
  { max: 100, label: 'Très mauvais' },
  { max: Infinity, label: 'Extrêmement mauvais' }
] as const;

/** Band (1–6) and French label of a European AQI value. */
export function aqiBand(value: number): { level: number; label: string } {
  const i = AQI_BANDS.findIndex((b) => value <= b.max);
  const idx = i === -1 ? AQI_BANDS.length - 1 : i;
  return { level: idx + 1, label: AQI_BANDS[idx].label };
}

interface AirResponse extends OpenMeteoHourly {
  hourly: Record<string, Values>;
}

export function createAirTab(ctx: AppContext, place: { lat: number; lon: number }, cb?: PlaceCallbacks): TabView {
  const url = buildUrl(API.air, {
    latitude: place.lat.toFixed(4),
    longitude: place.lon.toFixed(4),
    hourly: [...VARIABLES],
    forecast_days: DAYS,
    timezone: 'auto',
    timeformat: 'unixtime'
  });
  const loader = new TabLoader<AirResponse>(ctx, {
    skeletonCount: 2,
    zoom: '48h',
    fetch: () => ctx.client.get<AirResponse>(url, { cost: estimateCost({ variables: VARIABLES.length, days: DAYS }), ttlMs: 60 * 60_000 }),
    empty: (d) => (d.hourly?.time?.length && VARIABLES.some((v) => hasData(d.hourly[v])) ? null : NO_AIR_DATA),
    emptyOnError: (err) => (err instanceof UpstreamError && err.status >= 400 && err.status < 500 ? NO_AIR_DATA : null),
    onLoaded: (d) => reportZone(cb, d),
    draw: (d, body, charts) => drawAir(d, body, charts)
  });
  void loader.load();
  return { el: loader.el, render: () => loader.render(), suspend: () => loader.suspend(), destroy: () => loader.destroy() };
}

async function drawAir(d: AirResponse, body: HTMLElement, charts: ChartGroup): Promise<void> {
  const time = d.hourly.time.map(Number);
  const zone = { tz: d.timezone, offset: d.utc_offset_seconds };
  charts.zone = zone.tz || zone.offset;
  const sync = `air-${time[0]}`;
  const get = (k: string): Values => (d.hourly[k] ?? []).map((v) => (typeof v === 'number' ? v : null));

  // Current AQI band
  const aqi = get('european_aqi');
  if (hasData(aqi)) {
    const now = Date.now() / 1000;
    let idx = time.findIndex((t) => t > now) - 1;
    if (idx < 0) idx = 0;
    while (idx < aqi.length && aqi[idx] === null) idx++;
    const v = aqi[idx];
    if (v !== null && v !== undefined) {
      const band = aqiBand(v);
      body.append(
        h(
          'div.aqi',
          { class: `aqi--${band.level}`, role: 'status' },
          h('span.aqi__value', null, num(v, 0)),
          h('span.aqi__text', null, h('strong.aqi__label', null, band.label), h('span.small.muted', null, `Indice européen de qualité de l’air, ${formatDayHour(time[idx], zone.tz)}`))
        ),
        h(
          'ol.aqi-scale',
          { 'aria-label': 'Échelle de l’indice européen' },
          AQI_BANDS.map((b, i) =>
            h('li', { class: `aqi--${i + 1}`, 'aria-current': i + 1 === band.level ? 'true' : undefined }, `${b.label} ${b.max === Infinity ? '> 100' : `≤ ${b.max}`}`)
          )
        )
      );
    }
  }

  const draw = async (title: string, unit: string, lines: { key: string; label: string; colour: string; dash?: number[] }[], describe: (series: Values[], labels: string[]) => string, decimals = 0) => {
    const present = lines.filter((l) => hasData(d.hourly[l.key]));
    if (!present.length) return;
    const series = present.map((l) => get(l.key));
    const f = (v: number | null) => (v === null ? '—' : `${num(v, decimals)}${unit ? ` ${unit}` : ''}`);
    const last = Math.max(...series.map(lastIndex));
    const card = chartCard(title, describe(series, present.map((l) => l.label)), {
      head: ['Heure', ...present.map((l) => (unit ? `${l.label} (${unit})` : l.label))],
      rows: () => timeRows(time.slice(0, last + 1), zone.tz, series.map((s) => (i: number) => f(s[i])), 3)
    });
    body.append(card.el);
    const end = last >= 0 && last < time.length - 1 ? [{ t: time[last], label: 'fin des données du modèle' }] : [];
    await charts.add(
      card.plot,
      (width) => {
        const o = baseOptions({ zone, width, height: 170, yLabel: unit || undefined, yFormat: (v) => num(v, decimals), sync, yRange: [0, null] });
        present.forEach((l, i) => o.series.push(lineSeries({ label: l.label, colour: token(l.colour), width: i === 0 ? 2.25 : 1.75, dash: l.dash, format: f })));
        o.plugins = [nowPlugin(), horizonPlugin(end)];
        return o;
      },
      [time, ...series]
    );
  };

  const peakText = (series: Values[], labels: string[], unit: string) =>
    series
      .map((s, i) => {
        const e = extent(s);
        return e ? `${labels[i]} jusqu’à ${num(e[1], 0)}${unit ? ` ${unit}` : ''}` : null;
      })
      .filter(Boolean)
      .join(', ') + '.';

  await draw('Indice européen de qualité de l’air', '', [{ key: 'european_aqi', label: 'Indice', colour: '--series-1' }], ([s]) => {
    const e = extent(s);
    return e ? `Indice de ${num(e[0], 0)} (${aqiBand(e[0]).label.toLowerCase()}) à ${num(e[1], 0)} (${aqiBand(e[1]).label.toLowerCase()}).` : 'Pas de données.';
  });
  await draw(
    'Particules et poussières',
    'µg/m³',
    [
      { key: 'pm2_5', label: 'PM2,5', colour: '--series-1' },
      { key: 'pm10', label: 'PM10', colour: '--series-2', dash: [6, 3] },
      { key: 'dust', label: 'Poussières', colour: '--series-5', dash: [2, 3] }
    ],
    (s, l) => peakText(s, l, 'µg/m³')
  );
  await draw(
    'Ozone et dioxyde d’azote',
    'µg/m³',
    [
      { key: 'ozone', label: 'Ozone', colour: '--series-3' },
      { key: 'nitrogen_dioxide', label: 'NO₂', colour: '--series-4', dash: [6, 3] }
    ],
    (s, l) => peakText(s, l, 'µg/m³')
  );
  await draw('Indice UV', '', [{ key: 'uv_index', label: 'UV', colour: '--series-5' }], ([s]) => {
    const e = extent(s);
    return e ? `Indice UV maximal ${num(e[1], 0)}.` : 'Pas de données.';
  }, 1);
  const pollenLines = POLLEN.map((k, i) => ({ key: k, label: POLLEN_LABELS[k], colour: `--series-${i + 1}`, dash: i % 2 ? [6, 3] : undefined }));
  if (pollenLines.some((l) => hasData(d.hourly[l.key]))) {
    await draw('Pollens', 'grains/m³', pollenLines, (s, l) => peakText(s, l, 'grains/m³'));
  } else {
    body.append(h('p.small.muted', null, 'Pas de prévision de pollens pour ce point (fournie en Europe uniquement).'));
  }
}
