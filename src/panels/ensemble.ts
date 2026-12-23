/**
 * Ensembles tab: first the probability of gusts, wind and rain above the user's thresholds, then
 * the plumes of every member with the 10–90 % and 25–75 % bands and the median. Statistics are computed
 * here, in the browser, from the raw members.
 */
import { L } from '../i18n';
import type uPlot from 'uplot';
import type { AppContext } from '../app';
import { ENSEMBLE_MODELS, type EnsembleModel } from '../data/catalogue';
import { API, buildUrl, estimateCost } from '../data/point-client';
import { parseStoredObject, safeStorage } from '../state/storage';
import { convert, toBase, unitLabel, type UnitKind } from '../data/units';
import { DEFAULT_SETTINGS } from '../state/settings';
import { advancedFold, differing } from '../ui/advanced';
import { h, token, uid } from '../ui/dom';
import {
  baseOptions,
  chartCard,
  extent,
  formatDayHour,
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
import { fmtConverted, legendKey, num, yFloor } from './meteogram';

// ---------------------------------------------------------------------------------------------
// Statistics (pure)

/**
 * Members of one variable from an ensemble API `hourly` block: the control run (`<variable>`)
 * first, then `<variable>_member01` … in order. Returns members[m][t].
 */
export function membersFromHourly(hourly: Record<string, Values>, variable: string): Values[] {
  const out: Values[] = [];
  if (Array.isArray(hourly[variable])) out.push(hourly[variable]);
  const prefix = `${variable}_member`;
  const keys = Object.keys(hourly)
    .filter((k) => k.startsWith(prefix) && /^\d+$/.test(k.slice(prefix.length)))
    .sort((a, b) => Number(a.slice(prefix.length)) - Number(b.slice(prefix.length)));
  for (const k of keys) out.push(hourly[k]);
  return out;
}

function valuesAt(members: Values[], t: number): number[] {
  const vals: number[] = [];
  for (const m of members) {
    const v = m[t];
    if (typeof v === 'number' && Number.isFinite(v)) vals.push(v);
  }
  return vals;
}

/** Linear-interpolated quantile of sorted values (same definition as NumPy's default). */
export function quantileSorted(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * Quantiles of the members at every time step, ignoring null members.
 * `members[m][t]`; returns result[q][t], null where no member has a value.
 */
export function ensembleStats(members: Values[], quantiles: number[]): Values[] {
  const steps = members.reduce((n, m) => Math.max(n, m.length), 0);
  const out: Values[] = quantiles.map(() => new Array<number | null>(steps).fill(null));
  for (let t = 0; t < steps; t++) {
    const vals = valuesAt(members, t).sort((a, b) => a - b);
    if (!vals.length) continue;
    quantiles.forEach((q, qi) => {
      out[qi][t] = quantileSorted(vals, q);
    });
  }
  return out;
}

/** Share (0–1) of non-null members strictly above `threshold` at every time step; null when none. */
export function exceedanceProbability(members: Values[], threshold: number): Values {
  const steps = members.reduce((n, m) => Math.max(n, m.length), 0);
  const out: Values = new Array<number | null>(steps).fill(null);
  for (let t = 0; t < steps; t++) {
    const vals = valuesAt(members, t);
    if (!vals.length) continue;
    out[t] = vals.filter((v) => v > threshold).length / vals.length;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Tab

const VARIABLES = ['temperature_2m', 'precipitation', 'wind_speed_10m', 'wind_gusts_10m'] as const;
/** Gust threshold: 25 kt until the sailor types another. Kept on this device. */
const GUST_KEY = 'kornog.ensemble.v1';
const DEFAULT_GUST = 25 / 1.943844;
/** Ensembles that publish no gusts (checked against live answers), so others can be named. */
const WITHOUT_GUSTS = new Set(['ecmwf_aifs025', 'gem_global']);

function storedGust(): number {
  const v = parseStoredObject(safeStorage()?.getItem(GUST_KEY)).gustMs;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_GUST;
}

const QUANTILES = [0.1, 0.25, 0.5, 0.75, 0.9];

interface EnsembleResponse extends OpenMeteoHourly {
  hourly: Record<string, Values>;
}

function ensembleUrl(model: EnsembleModel, lat: number, lon: number): string {
  return buildUrl(API.ensemble, {
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    hourly: [...VARIABLES],
    models: model.api,
    forecast_days: model.days,
    timezone: 'auto',
    wind_speed_unit: 'ms',
    timeformat: 'unixtime'
  });
}

export function createEnsembleTab(ctx: AppContext, place: { lat: number; lon: number }, cb?: PlaceCallbacks): TabView {
  let model = ENSEMBLE_MODELS[0];
  const selectId = uid('ens-model');
  const select = h(
    'select.select',
    { id: selectId },
    ENSEMBLE_MODELS.map((m) => h('option', { value: m.api }, L(`${m.label} (${m.members} membres)`, `${m.label} (${m.members} members)`)))
  );
  const gustId = uid('ens-gust');
  const gustInput = h('input.input.input--number', { id: gustId, type: 'number', min: '0', step: '1', inputmode: 'decimal' });
  const gustUnit = h('span.field__unit');
  let gustMs = storedGust();
  const windId = uid('ens-wind');
  const rainId = uid('ens-rain');
  const windInput = h('input.input.input--number', { id: windId, type: 'number', min: '0', step: '1', inputmode: 'decimal' });
  const rainInput = h('input.input.input--number', { id: rainId, type: 'number', min: '0', step: '0.1', inputmode: 'decimal' });
  const windUnit = h('span.field__unit');
  const rainUnit = h('span.field__unit');

  const keepGust = (v: number) => {
    gustMs = v;
    try {
      safeStorage()?.setItem(GUST_KEY, JSON.stringify({ gustMs }));
    } catch {
      // private mode: the threshold lasts as long as the panel
    }
  };
  const syncInputs = () => {
    const s = ctx.settings.get();
    const u = s.units;
    const speed = (v: number) => num(convert(v, 'speed', u), u.speed === 'ms' ? 1 : 0).replace(/\s/g, '').replace(',', '.');
    windInput.value = speed(s.windThresholdMs);
    gustInput.value = speed(gustMs);
    gustUnit.textContent = unitLabel('speed', u);
    gustInput.step = u.speed === 'ms' ? '0.5' : '1';
    rainInput.value = String(Math.round(convert(s.rainThresholdMm, 'precipitation', u) * 100) / 100);
    windUnit.textContent = unitLabel('speed', u);
    rainUnit.textContent = unitLabel('precipitation', u, true);
    windInput.step = u.speed === 'ms' ? '0.5' : '1';
  };
  const commit = (input: HTMLInputElement, kind: UnitKind, key: 'windThresholdMs' | 'rainThresholdMm') => {
    const v = Number(input.value.replace(',', '.'));
    if (!Number.isFinite(v) || v < 0) {
      syncInputs();
      return;
    }
    ctx.settings.update({ [key]: toBase(v, kind, ctx.settings.get().units) });
    // The probability chart is drawn for the threshold: redraw from loaded data (no request)
    loader.render();
  };
  gustInput.addEventListener('change', () => {
    const v = Number(gustInput.value.replace(',', '.'));
    if (gustInput.value.trim() === '' || !Number.isFinite(v) || v < 0) return syncInputs();
    keepGust(toBase(v, 'speed', ctx.settings.get().units));
    loader.render();
  });
  windInput.addEventListener('change', () => commit(windInput, 'speed', 'windThresholdMs'));
  rainInput.addEventListener('change', () => commit(rainInput, 'precipitation', 'rainThresholdMm'));
  syncInputs();

  const advanced = advancedFold(
    {
      testid: 'ensemble-advanced',
      changed: () => Number(model !== ENSEMBLE_MODELS[0]) + Number(Math.abs(gustMs - DEFAULT_GUST) > 0.005) + differing(ctx.settings.get(), DEFAULT_SETTINGS, ['windThresholdMs', 'rainThresholdMm']),
      reset: () => {
        const other = model !== ENSEMBLE_MODELS[0];
        [model] = ENSEMBLE_MODELS;
        select.value = model.api;
        keepGust(DEFAULT_GUST);
        ctx.settings.update({ windThresholdMs: DEFAULT_SETTINGS.windThresholdMs, rainThresholdMm: DEFAULT_SETTINGS.rainThresholdMm });
        syncInputs();
        if (other) void loader.load();
        else loader.render();
      }
    },
    h('div.field', null, h('label', { for: selectId }, 'Ensemble'), select),
    h('div.field', null, h('label', { for: gustId }, L('Seuil de rafales', 'Gust threshold')), h('div.field__row', null, gustInput, gustUnit)),
    h('div.field', null, h('label', { for: windId }, L('Seuil de vent', 'Wind threshold')), h('div.field__row', null, windInput, windUnit)),
    h('div.field', null, h('label', { for: rainId }, L('Seuil de pluie', 'Rain threshold')), h('div.field__row', null, rainInput, rainUnit))
  );

  const loader = new TabLoader<EnsembleResponse>(
    ctx,
    {
      skeletonCount: 3,
      zoom: 'all',
      fetch: () =>
        ctx.client.get<EnsembleResponse>(ensembleUrl(model, place.lat, place.lon), {
          cost: estimateCost({ variables: VARIABLES.length, members: model.members, days: model.days }),
          ttlMs: 60 * 60_000
        }),
      empty: (d) => (!d.hourly?.time?.length || !membersFromHourly(d.hourly, 'temperature_2m').some((m) => m.some((v) => v !== null)) ? L('Pas de données d’ensemble pour ce point.', 'No ensemble data for this point.') : null),
      onLoaded: (d) => reportZone(cb, d),
      draw: (d, body, charts) => drawEnsemble(ctx, model, d, body, charts, gustMs)
    }
  );
  loader.el.append(advanced.root);
  select.addEventListener('change', () => {
    model = ENSEMBLE_MODELS.find((m) => m.api === select.value) ?? ENSEMBLE_MODELS[0];
    void loader.load();
  });
  void loader.load();
  return {
    el: loader.el,
    render: () => {
      syncInputs();
      loader.render();
    },
    suspend: () => loader.suspend(),
    destroy: () => loader.destroy()
  };
}

/** Hour of the highest value between two times, the first of equals; -1 when there is none. */
export function peakIndex(values: Values, time: number[], from: number, to: number): number {
  let best = -1;
  values.forEach((x, i) => {
    if (x !== null && time[i] >= from && time[i] <= to && (best < 0 || x > values[best]!)) best = i;
  });
  return best;
}

async function drawEnsemble(ctx: AppContext, model: EnsembleModel, d: EnsembleResponse, body: HTMLElement, charts: ChartGroup, gustMs: number): Promise<void> {
  const settings = ctx.settings.get();
  const prefs = settings.units;
  const time = d.hourly.time.map(Number);
  const zone = { tz: d.timezone, offset: d.utc_offset_seconds };
  charts.zone = zone.tz || zone.offset;
  const sync = `ens-${model.api}-${time[0]}`;
  const raw = {
    temperature: membersFromHourly(d.hourly, 'temperature_2m'),
    precipitation: membersFromHourly(d.hourly, 'precipitation'),
    wind: membersFromHourly(d.hourly, 'wind_speed_10m'),
    gust: membersFromHourly(d.hourly, 'wind_gusts_10m')
  };
  const memberCount = raw.temperature.length;

  const last = Math.max(...raw.temperature.map(lastIndex));
  const end = last >= 0 && last < time.length - 1 ? [{ t: time[last], label: L('fin des données', 'end of data') }] : [];
  const plugins = [nowPlugin(), horizonPlugin(end)];

  const plume = async (title: string, members: Values[], kind: UnitKind, rate: boolean, colourToken: string, describe: (stats: Values[]) => string) => {
    if (!members.length || !members.some((m) => m.some((v) => v !== null))) return;
    const conv = members.map((m) => m.map((v) => (v === null ? null : convert(v, kind, prefs))));
    const stats = ensembleStats(conv, QUANTILES);
    const [p10, p25, med, p75, p90] = stats;
    const f = (v: number | null) => fmtConverted(v, kind, prefs, rate);
    const card = chartCard(
      title,
      describe(stats),
      {
        head: [L('Heure', 'Time'), 'p10', 'p25', L('Médiane', 'Median'), 'p75', 'p90'].map((c, i) => (i === 0 ? c : `${c} (${unitLabel(kind, prefs, rate)})`)),
        rows: () => timeRows(time.slice(0, last + 1), zone.tz, [(i) => f(p10[i]), (i) => f(p25[i]), (i) => f(med[i]), (i) => f(p75[i]), (i) => f(p90[i])], 3)
      },
      legendKey([
        [L('Membres', 'Members'), '--series-member'],
        [L('10–90 %', '10–90%'), '--series-band'],
        [L('Médiane', 'Median'), colourToken]
      ])
    );
    body.append(card.el);
    const memberColour = token('--series-member');
    const band = token('--series-band');
    await charts.add(
      card.plot,
      (width) => {
        const o = baseOptions({ zone, width, height: 210, minSpan: yFloor(kind, prefs), yLabel: unitLabel(kind, prefs, rate), yFormat: (v) => num(v, kind === 'precipitation' ? 1 : 0), sync, legend: false, yRange: kind === 'temperature' ? [null, null] : [0, null] });
        for (let i = 0; i < conv.length; i++) o.series.push({ stroke: memberColour, width: 1, points: { show: false }, spanGaps: false });
        const qStart = o.series.length;
        o.series.push(
          { stroke: 'transparent', points: { show: false } },
          { stroke: 'transparent', points: { show: false } },
          lineSeries({ label: L('Médiane', 'Median'), colour: token(colourToken), width: 2.5, format: f }),
          { stroke: 'transparent', points: { show: false } },
          { stroke: 'transparent', points: { show: false } }
        );
        o.bands = [
          { series: [qStart + 4, qStart], fill: band },
          { series: [qStart + 3, qStart + 1], fill: band }
        ] as uPlot.Band[];
        o.plugins = plugins;
        return o;
      },
      [time, ...conv, p10, p25, med, p75, p90] as uPlot.AlignedData
    );
  };

  // Probabilities first: « will it blow too hard? »
  const hasGusts = raw.gust.some((m) => m.some((v) => v !== null));
  const gustP: Values = hasGusts ? exceedanceProbability(raw.gust, gustMs).map((v) => (v === null ? null : v * 100)) : time.map(() => null);
  const windP = exceedanceProbability(raw.wind, settings.windThresholdMs).map((v) => (v === null ? null : v * 100));
  const rainP = exceedanceProbability(raw.precipitation, settings.rainThresholdMm).map((v) => (v === null ? null : v * 100));
  // In Beaufort the threshold is stored as the lower limit of the typed force, so the count is
  // "force N or more", not "above force N"
  const above = (name: string, ms: number) => {
    const v = convert(ms, 'speed', prefs);
    return prefs.speed === 'bft' ? `${name} ≥ force ${v}` : `${name} > ${fmtConverted(v, 'speed', prefs)}`;
  };
  const gustLabel = above(L('Rafales', 'Gusts'), gustMs);
  const windLabel = above(L('Vent', 'Wind'), settings.windThresholdMs);
  const rainLabel = L(`Pluie > ${fmtConverted(convert(settings.rainThresholdMm, 'precipitation', prefs), 'precipitation', prefs, true)}`, `Rain > ${fmtConverted(convert(settings.rainThresholdMm, 'precipitation', prefs), 'precipitation', prefs, true)}`);
  // Only the hours ahead: the night before is in the data too
  const now = Date.now() / 1000 - 3600;
  const pct = (v: number | null) => (v === null ? '—' : L(`${num(v, 0)} %`, `${num(v, 0)}%`));
  const phrase = (label: string, values: Values) => {
    // The period on screen: « 48 h » must not announce a gale of next week
    const span = charts.window?.span;
    const i = peakIndex(values, time, Math.max(now, span?.min ?? now), span?.max ?? Infinity);
    return i < 0
      ? L(`${label} : donnée manquante`, `${label}: no data`)
      : (values[i] ?? 0) === 0
        ? L(`${label} : aucun membre`, `${label}: no member`)
        : L(`${label} : jusqu’à ${pct(values[i])} (${formatDayHour(time[i], zone.tz)})`, `${label}: up to ${pct(values[i])} (${formatDayHour(time[i], zone.tz)})`);
  };
  const summary = () =>
    L(`Sur la période affichée : ${hasGusts ? `${phrase(gustLabel, gustP)} ; ` : ''}${phrase(windLabel, windP)} ; ${phrase(rainLabel, rainP)}. Une probabilité est la part des ${memberCount} membres au-dessus du seuil.`, `Over the period shown: ${hasGusts ? `${phrase(gustLabel, gustP)}; ` : ''}${phrase(windLabel, windP)}; ${phrase(rainLabel, rainP)}. A probability is the share of the ${memberCount} members above the threshold.`);
  if (!hasGusts) {
    const others = ENSEMBLE_MODELS.filter((m) => !WITHOUT_GUSTS.has(m.api) && m.api !== model.api).map((m) => m.label);
    body.append(h('p.ensemble__nogust', { role: 'note' }, h('strong', null, L(`${model.label} ne donne pas de rafales ici. `, `${model.label} gives no gusts here. `)), L(`Leur probabilité ne peut pas être calculée : le vent moyen seul ne dit rien des rafales. Ensembles avec rafales : ${others.join(', ')}.`, `Their probability cannot be computed: the mean wind alone says nothing about gusts. Ensembles with gusts: ${others.join(', ')}.`)));
  }
  const probCard = chartCard(
    hasGusts ? L('Probabilité de rafales, de vent et de pluie au-dessus des seuils', 'Probability of gusts, wind and rain above the thresholds') : L('Probabilité de vent et de pluie au-dessus des seuils', 'Probability of wind and rain above the thresholds'),
    summary(),
    { head: [L('Heure', 'Time'), ...(hasGusts ? [`${gustLabel} (%)`] : []), `${windLabel} (%)`, `${rainLabel} (%)`], rows: () => timeRows(time.slice(0, last + 1), zone.tz, [...(hasGusts ? [(i: number) => pct(gustP[i])] : []), (i) => pct(windP[i]), (i) => pct(rainP[i])], 3) }
  );
  body.append(probCard.el);
  charts.onWindow(() => (probCard.el.querySelector('.chart__summary')!.textContent = summary()));
  await charts.add(
    probCard.plot,
    (width) => {
      const o = baseOptions({ zone, width, height: 200, yLabel: '%', yFormat: (v) => num(v, 0), sync, yRange: [0, 100] });
      if (hasGusts) o.series.push(lineSeries({ label: gustLabel, colour: token('--series-gust'), width: 2.5, format: (v) => pct(v) }));
      o.series.push(
        lineSeries({ label: windLabel, colour: token('--series-wind'), width: 2, format: (v) => pct(v) }),
        lineSeries({ label: rainLabel, colour: token('--series-precip'), width: 2, dash: [5, 4], format: (v) => pct(v) })
      );
      o.plugins = plugins;
      return o;
    },
    hasGusts ? [time, gustP, windP, rainP] : [time, windP, rainP]
  );

  body.append(h('p.small.muted', null, L(`${model.label} : ${memberCount} membres${model.ai ? ', modèle IA' : ''}. Chaque trait fin est un membre ; la bande claire couvre 80 % des membres, la bande foncée 50 %, le trait épais est la médiane.`, `${model.label}: ${memberCount} members${model.ai ? ', AI model' : ''}. Each thin line is a member; the light band covers 80% of the members, the dark band 50%, and the thick line is the median.`)));
  await plume(L('Rafales, panache des membres', 'Gusts, plume of members'), raw.gust, 'speed', false, '--series-gust', ([, , med, , p90]) => {
    const hi = extent(p90);
    const m = extent(med);
    return hi && m ? L(`Rafale médiane jusqu’à ${fmtConverted(m[1], 'speed', prefs)} ; 10 % des membres dépassent ${fmtConverted(hi[1], 'speed', prefs)} au plus fort.`, `Median gust up to ${fmtConverted(m[1], 'speed', prefs)}; 10% of members exceed ${fmtConverted(hi[1], 'speed', prefs)} at the peak.`) : L('Pas de données.', 'No data.');
  });
  await plume(L('Vent moyen, panache des membres', 'Mean wind, plume of members'), raw.wind, 'speed', false, '--series-wind', ([, , med, , p90]) => {
    const hi = extent(p90);
    const m = extent(med);
    return hi && m ? L(`Vent médian jusqu’à ${fmtConverted(m[1], 'speed', prefs)} ; 10 % des membres dépassent ${fmtConverted(hi[1], 'speed', prefs)} au plus fort.`, `Median wind up to ${fmtConverted(m[1], 'speed', prefs)}; 10% of members exceed ${fmtConverted(hi[1], 'speed', prefs)} at the peak.`) : L('Pas de données.', 'No data.');
  });
  await plume(L('Précipitations, panache des membres', 'Precipitation, plume of members'), raw.precipitation, 'precipitation', true, '--series-precip', ([, , med, , p90]) => {
    const hi = extent(p90);
    const m = extent(med);
    return hi && m ? L(`Intensité médiane jusqu’à ${fmtConverted(m[1], 'precipitation', prefs, true)} ; les 10 % de membres les plus humides atteignent ${fmtConverted(hi[1], 'precipitation', prefs, true)}.`, `Median rate up to ${fmtConverted(m[1], 'precipitation', prefs, true)}; the wettest 10% of members reach ${fmtConverted(hi[1], 'precipitation', prefs, true)}.`) : L('Pas de données.', 'No data.');
  });
  const tf = (v: number | null) => fmtConverted(v, 'temperature', prefs);
  await plume(L('Température, panache des membres', 'Temperature, plume of members'), raw.temperature, 'temperature', false, '--series-temp', ([p10, , med, , p90]) => {
    const e = extent(med);
    const lo = extent(p10);
    const hi = extent(p90);
    return e && lo && hi ? L(`Médiane de ${tf(e[0])} à ${tf(e[1])} ; 80 % des membres entre ${tf(lo[0])} et ${tf(hi[1])} sur la période.`, `Median from ${tf(e[0])} to ${tf(e[1])}; 80% of members between ${tf(lo[0])} and ${tf(hi[1])} over the period.`) : L('Pas de données.', 'No data.');
  });
}
