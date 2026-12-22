/**
 * « Mer » card of the Prévision tab: significant wave height with the swell, and arrows for where
 * the swell comes from. It reads the very request the Mer tab sends (shared client cache), and
 * is simply absent for inland points.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { estimateCost, type Result } from '../data/point-client';
import { compass, convert, formatValue, unitLabel, type UnitPrefs } from '../data/units';
import { arrowsPlugin, baseOptions, chartCard, extent, hasData, horizonPlugin, lastIndex, lineSeries, nowPlugin, timeRows, type ChartGroup, type Values } from './charts';
import { token } from '../ui/dom';
import { hasMarineData, marineUrl, type MarineResponse } from './marine';
import { fmtConverted, num, yFloor } from './meteogram';

const SEA_VARIABLES = 11;
const DAYS = 16;

/** Fetches the marine response through the shared client; null when there is nothing for this place. */
export async function fetchSea(ctx: AppContext, place: { lat: number; lon: number }): Promise<Result<MarineResponse> | null> {
  try {
    const r = await ctx.client.get<MarineResponse>(marineUrl(place.lat, place.lon), { cost: estimateCost({ variables: SEA_VARIABLES, days: DAYS }), ttlMs: 60 * 60_000 });
    return hasMarineData(r.data) ? r : null;
  } catch (e) {
    // Inland points get a refusal or nulls: no card, not an error. A lost connection or a spent
    // quota says nothing about the sea: the caller must not read it as « none here ».
    const status = (e as { name?: string; status?: number })?.name === 'UpstreamError' ? (e as { status: number }).status : 0;
    if (status >= 400 && status < 500) return null;
    throw e;
  }
}

const clean = (v: Values | undefined): Values => (v ?? []).map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : null));

export async function drawSeaCard(ctx: AppContext, d: MarineResponse, body: HTMLElement, charts: ChartGroup): Promise<void> {
  const prefs: UnitPrefs = ctx.settings.get().units;
  const time = d.hourly.time.map(Number);
  const zone = { tz: d.timezone, offset: d.utc_offset_seconds };
  const waves = clean(d.hourly.wave_height).map((v) => (v === null ? null : convert(v, 'waveHeight', prefs)));
  const swell = clean(d.hourly.swell_wave_height).map((v) => (v === null ? null : convert(v, 'waveHeight', prefs)));
  const period = clean(d.hourly.swell_wave_period);
  const dirKey = hasData(d.hourly.swell_wave_direction) ? 'swell_wave_direction' : 'wave_direction';
  const dirs = clean(d.hourly[dirKey]);
  const lines = [
    { label: L('Mer totale', 'Total sea'), values: waves, colour: '--series-1', dash: undefined as number[] | undefined },
    { label: L('Houle', 'Swell'), values: swell, colour: '--series-3', dash: [6, 3] as number[] | undefined }
  ].filter((l) => l.values.some((v) => v !== null));
  if (!lines.length) return;
  const f = (v: number | null) => fmtConverted(v, 'waveHeight', prefs);
  const hExt = extent(waves);
  const pExt = extent(period);
  const summary = hExt
    ? L(`Hauteur significative jusqu’à ${f(hExt[1])}${pExt ? `, houle de ${num(pExt[0], 0)} à ${num(pExt[1], 0)} s` : ''}. Flèches dans le sens où va la ${dirKey === 'swell_wave_direction' ? 'houle' : 'mer'} : une houle d’ouest (O) pointe vers l’est.`, `Significant height up to ${f(hExt[1])}${pExt ? `, swell of ${num(pExt[0], 0)} to ${num(pExt[1], 0)} s` : ''}. Arrows point where the ${dirKey === 'swell_wave_direction' ? 'swell' : 'sea'} is going: a swell from the west (W) points east.`)
    : L('Pas de données de vagues.', 'No wave data.');
  const last = Math.max(...lines.map((l) => lastIndex(l.values)));
  const card = chartCard(L('Mer : vagues et houle', 'Sea: waves and swell'), summary, {
    head: [L('Heure', 'Time'), L(`Mer totale (${unitLabel('waveHeight', prefs)})`, `Total sea (${unitLabel('waveHeight', prefs)})`), L(`Houle (${unitLabel('waveHeight', prefs)})`, `Swell (${unitLabel('waveHeight', prefs)})`), L('Période de houle (s)', 'Swell period (s)'), L('Provenance', 'From')],
    rows: () => timeRows(time.slice(0, last + 1), zone.tz, [(i) => f(waves[i]), (i) => f(swell[i]), (i) => (period[i] === null ? '—' : num(period[i] as number, 0)), (i) => (dirs[i] === null ? '—' : `${compass(dirs[i] as number)} ${formatValue(dirs[i], 'direction', prefs)}`)], 3)
  });
  card.el.dataset.slot = 'sea';
  body.append(card.el);
  const end = last >= 0 && last < time.length - 1 ? [{ t: time[last], label: L('fin des données du modèle', 'end of model data') }] : [];
  await charts.add(
    card.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: 170, minSpan: yFloor('waveHeight', prefs), yLabel: unitLabel('waveHeight', prefs), yFormat: (v) => num(v, 1), sync: `meteogram-${zone.tz}-${time[0]}`, yRange: [0, null] });
      lines.forEach((l, i) => o.series.push(lineSeries({ label: l.label, colour: token(l.colour), width: i === 0 ? 2.5 : 1.75, dash: l.dash, format: f })));
      o.plugins = [nowPlugin(), horizonPlugin(end), arrowsPlugin(time, dirs, 'from', token(lines[0].colour))];
      return o;
    },
    [time, ...lines.map((l) => l.values)]
  );
}
