/**
 * Weather along a route: waypoints, departure time and travel speed give an arrival time at
 * points sampled along the way; one multi-location forecast request per chunk returns the hour
 * nearest each arrival. Chart (wind, gusts, precipitation, temperature) against distance, with a
 * text summary and a data table; hovering the chart marks the position on the map.
 */
import type uPlotType from 'uplot';
import type { AppContext } from '../app';
import { API, buildUrl, estimateCost, RateLimitedError, type PointClient } from '../data/point-client';
import { compass, convert, formatValue, unitLabel } from '../data/units';
import { clear, h, icon, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { POINT_OF_SAIL_LABEL, pointOfSail, trueWindAngle, type PointOfSail } from '../panels/sailing';
import { formatDistance, formatNauticalMiles, KM_PER_MILE, KM_PER_NM, pathLength, samplePolyline, type LatLon, type PathSample } from './geo';
import { claimTool, imperial, token, toolPanel, waypointList, Waypoints } from './measure';

/** Most forecast locations sampled along one route. */
export const MAX_SAMPLES = 100;
/** Locations per forecast request. */
const CHUNK = MAX_SAMPLES;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const MAX_FORECAST_DAYS = 16;
const MAX_PAST_DAYS = 92;
const HOURLY = ['temperature_2m', 'precipitation', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m'] as const;

export interface TravelMode {
  id: 'walk' | 'bike' | 'car' | 'boat' | 'plane';
  label: string;
  /** Default speed, km/h. */
  speed: number;
}

export const MODES: TravelMode[] = [
  { id: 'walk', label: 'Marche', speed: 5 },
  { id: 'bike', label: 'Vélo', speed: 18 },
  { id: 'car', label: 'Voiture', speed: 80 },
  { id: 'boat', label: 'Bateau', speed: 6 * KM_PER_NM }, // 6 nœuds
  { id: 'plane', label: 'Avion', speed: 750 }
];

export interface RouteSample extends PathSample {
  /** Estimated time of arrival, ms since epoch. */
  etaMs: number;
}

export interface RouteRow extends RouteSample {
  /** The forecast hour used (nearest the ETA), or null when the ETA is outside the forecast. */
  hourMs: number | null;
  temperature: number | null;
  precipitation: number | null;
  wind: number | null;
  gusts: number | null;
  direction: number | null;
}

/** Rain sentence: the detailed one from 0.1 mm/h, otherwise a calm « nothing notable ». */
export function rainSentence(maxMmPerHour: number | null, strongest: string): string {
  return (maxMmPerHour ?? 0) >= 0.1 ? strongest : 'Pas de précipitations notables.';
}

/** « Température autour de 11 °C » when the extremes read the same, else the range. */
export function temperatureSentence(min: number, max: number, fmt: (v: number) => string): string {
  const lo = fmt(min);
  const hi = fmt(max);
  return lo === hi ? `Température autour de ${lo}.` : `Températures de ${lo} à ${hi}.`;
}

/** Sampling step (km): a round 1-2-5 value, at least 1 km, keeping at most MAX_SAMPLES points. */
export function chooseStep(totalKm: number): number {
  // floor(T / step) + 2 points at most (start, steps, end): step ≥ T / (MAX − 2) keeps us under the cap
  const raw = Math.max(1, totalKm / (MAX_SAMPLES - 2));
  const mag = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * mag >= raw - 1e-9) return m * mag;
  return 10 * mag;
}

/** Samples along the route with their arrival time at a constant speed. */
export function planRoute(points: LatLon[], departureMs: number, speedKmh: number): RouteSample[] {
  const step = chooseStep(pathLength(points));
  return samplePolyline(points, step).map((s) => ({ ...s, etaMs: departureMs + (s.distKm / speedKmh) * HOUR }));
}

interface HourlyBlock {
  time: number[];
  temperature_2m?: (number | null)[];
  precipitation?: (number | null)[];
  wind_speed_10m?: (number | null)[];
  wind_direction_10m?: (number | null)[];
  wind_gusts_10m?: (number | null)[];
}

/** The forecast hour nearest `etaMs` (unix-seconds times); nulls when it is more than an hour away. */
export function pickHour(hourly: HourlyBlock | undefined, etaMs: number): Omit<RouteRow, keyof RouteSample> {
  const none = { hourMs: null, temperature: null, precipitation: null, wind: null, gusts: null, direction: null };
  if (!hourly?.time?.length) return none;
  let best = -1;
  let bestDiff = Infinity;
  hourly.time.forEach((t, i) => {
    const d = Math.abs(t * 1000 - etaMs);
    if (d < bestDiff) {
      bestDiff = d;
      best = i;
    }
  });
  if (best < 0 || bestDiff > HOUR) return none;
  const at = (a?: (number | null)[]) => a?.[best] ?? null;
  return {
    hourMs: hourly.time[best] * 1000,
    temperature: at(hourly.temperature_2m),
    precipitation: at(hourly.precipitation),
    wind: at(hourly.wind_speed_10m),
    gusts: at(hourly.wind_gusts_10m),
    direction: at(hourly.wind_direction_10m)
  };
}

const dayStart = (ms: number) => Math.floor(ms / DAY) * DAY;

/**
 * Forecast for every sample: one multi-location request per chunk, its cost (one weighted call
 * per location at least) reserved by the client's budget before it is sent.
 */
export interface RouteForecast {
  rows: RouteRow[];
  /** True when any chunk came from an old cached copy (network or quota failure). */
  stale: boolean;
  /** When the oldest chunk was fetched, ms since epoch. */
  fetchedAt: number;
}

export async function fetchRouteForecast(client: PointClient, samples: RouteSample[], nowMs: number, signal?: AbortSignal): Promise<RouteForecast> {
  if (samples.length === 0) return { rows: [], stale: false, fetchedAt: nowMs };
  let stale = false;
  let fetchedAt = Infinity;
  const today = dayStart(nowMs);
  const first = Math.min(...samples.map((s) => s.etaMs));
  const last = Math.max(...samples.map((s) => s.etaMs));
  const pastDays = Math.min(MAX_PAST_DAYS, Math.max(0, Math.round((today - dayStart(first)) / DAY)));
  const forecastDays = Math.min(MAX_FORECAST_DAYS, Math.max(1, Math.round((dayStart(last) - today) / DAY) + 1));
  const rows: RouteRow[] = [];
  for (let start = 0; start < samples.length; start += CHUNK) {
    const chunk = samples.slice(start, start + CHUNK);
    const url = buildUrl(API.forecast, {
      latitude: chunk.map((s) => s.lat.toFixed(4)),
      longitude: chunk.map((s) => s.lon.toFixed(4)),
      hourly: [...HOURLY],
      wind_speed_unit: 'ms',
      timeformat: 'unixtime',
      forecast_days: forecastDays,
      past_days: pastDays > 0 ? pastDays : undefined
    });
    const cost = estimateCost({ locations: chunk.length, variables: HOURLY.length, days: forecastDays + pastDays });
    const res = await client.get<{ hourly?: HourlyBlock } | { hourly?: HourlyBlock }[]>(url, { cost, signal });
    stale ||= res.stale;
    fetchedAt = Math.min(fetchedAt, res.fetchedAt);
    const list = Array.isArray(res.data) ? res.data : [res.data];
    chunk.forEach((s, i) => rows.push({ ...s, ...pickHour(list[i]?.hourly, s.etaMs) }));
  }
  return { rows, stale, fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : nowMs };
}

/* ------------------------------------------------------------------ UI */

const timeFmt = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const dayTimeFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const numFmt = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const staleFmt = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

function localInputValue(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function formatDuration(hours: number): string {
  const totalMin = Math.round(hours * 60);
  const d = Math.floor(totalMin / 1440);
  const hh = Math.floor((totalMin % 1440) / 60);
  const mm = totalMin % 60;
  if (d > 0) return `${d} j ${hh} h`;
  if (hh > 0) return `${hh} h ${String(mm).padStart(2, '0')}`;
  return `${mm} min`;
}

export function startRoute(ctx: AppContext, host: HTMLElement): () => void {
  let wp: Waypoints;
  // Kornog is aimed at sailors: boat first
  let mode: TravelMode = MODES[3];
  let speed = mode.speed;
  const nextHour = Math.ceil(Date.now() / HOUR) * HOUR;
  let departure = nextHour;
  let abort: AbortController | null = null;
  let chart: uPlotType | null = null;

  const stop = claimTool(ctx, 'route', () => {
    abort?.abort();
    chart?.destroy();
    wp.destroy();
    clear(host);
    unsubscribeSettings();
    ctx.announce('Météo du trajet terminée.');
  });

  const panel = toolPanel('Météo sur un trajet', 'Touchez la carte pour poser les étapes, faites-les glisser pour les déplacer.', stop);
  const listHost = h('div');
  const totalLine = h('p.tool__total', { 'aria-live': 'polite' });
  const results = h('div.route__results', { 'aria-live': 'polite' });

  /* Departure */
  const depId = uid('route-dep');
  const depInput = h('input.input', { id: depId, type: 'datetime-local', value: localInputValue(departure), step: '60' });
  depInput.addEventListener('change', () => {
    const t = new Date(depInput.value).getTime();
    if (Number.isFinite(t)) departure = t;
    invalidate();
  });

  /* Speed */
  const speedId = uid('route-speed');
  // Boats are entered in knots, everything else in km/h; `speed` stays in km/h
  const KT = KM_PER_NM;
  const inKnots = () => mode.id === 'boat';
  const shownSpeed = () => (inKnots() ? String(Math.round((speed / KT) * 10) / 10) : String(speed));
  const speedInput = h('input.input.route__speed', { id: speedId, type: 'number', inputmode: 'decimal', min: '0.5', max: '1200', step: 'any', value: shownSpeed() });
  const speedLabel = h('span');
  speedInput.addEventListener('change', () => {
    const v = Number(speedInput.value.replace(',', '.'));
    const kmh = inKnots() ? v * KT : v;
    if (Number.isFinite(kmh) && kmh > 0 && kmh <= 1200) speed = kmh;
    else speedInput.value = shownSpeed();
    showKnots();
    invalidate();
  });

  /* Mode: radio group with roving focus */
  const modeButtons = MODES.map((m) =>
    h('button', { type: 'button', role: 'radio', 'aria-checked': String(m === mode), tabindex: m === mode ? '0' : '-1', title: m.id === 'boat' ? '6 nœuds' : `${m.speed} km/h`, onclick: () => selectMode(m, false) }, m.label)
  );
  const modeGroup = h('div.segmented.route__modes', { role: 'radiogroup', 'aria-label': 'Mode de déplacement' }, ...modeButtons);
  modeGroup.addEventListener('keydown', (e) => {
    const i = MODES.indexOf(mode);
    const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    selectMode(MODES[(i + delta + MODES.length) % MODES.length], true);
  });
  function selectMode(m: TravelMode, focus: boolean) {
    mode = m;
    speed = m.speed;
    speedInput.value = shownSpeed();
    showKnots();
    modeButtons.forEach((b, i) => {
      b.setAttribute('aria-checked', String(MODES[i] === m));
      b.tabIndex = MODES[i] === m ? 0 : -1;
      if (focus && MODES[i] === m) b.focus();
    });
    invalidate();
  }

  const knots = h('span.muted.small');
  const showKnots = () => {
    speedLabel.textContent = inKnots() ? 'Vitesse moyenne (nœuds)' : 'Vitesse (km/h)';
    knots.textContent = inKnots() ? `soit ${numFmt.format(speed)} km/h` : '';
  };
  const computeBtn = h('button.btn.btn--primary', { type: 'button', onclick: () => void compute() }, icon(ICONS.route), 'Afficher la météo du trajet');
  const capNote = h('p.muted.small.route__cap');

  const form = h(
    'div.route__form',
    null,
    h('label.field', { for: depId }, 'Départ', depInput),
    h('div.field', null, h('span', { id: `${depId}-mode` }, 'Mode de déplacement'), modeGroup),
    h('label.field', { for: speedId }, speedLabel, speedInput, knots),
    capNote,
    computeBtn
  );
  modeGroup.setAttribute('aria-labelledby', `${depId}-mode`);
  modeGroup.removeAttribute('aria-label');

  /** Distance text: nautical miles in boat mode, else km or miles per the user's units. */
  const dstr = (km: number, mi: boolean) => (mode.id === 'boat' ? formatNauticalMiles(km) : formatDistance(km, mi));

  function renderSummaryLine() {
    const mi = imperial(ctx);
    const len = pathLength(wp.points);
    if (wp.points.length < 2) {
      totalLine.textContent = 'Posez au moins deux étapes.';
      capNote.textContent = 'La météo est relevée à intervalles réguliers le long du trajet, 100 points au plus.';
      computeBtn.disabled = true;
      return;
    }
    const step = chooseStep(len);
    const n = samplePolyline(wp.points, step).length;
    totalLine.textContent =
      mode.id === 'boat'
        ? `Trajet : ${formatNauticalMiles(len)}, environ ${formatDuration(len / speed)} à ${(speed / KM_PER_NM).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} nœuds.`
        : `Trajet : ${formatDistance(len, mi)}, environ ${formatDuration(len / speed)} à ${numFmt.format(speed)} km/h.`;
    capNote.textContent = `Météo relevée tous les ${dstr(step, mi)} (${n} points ; 100 points au plus).`;
    computeBtn.disabled = false;
  }

  function renderList() {
    const mi = imperial(ctx);
    clear(listHost);
    let cum = 0;
    const dists = wp.points.map((p, i) => (i === 0 ? 0 : (cum += pathLength([wp.points[i - 1], p]))));
    listHost.append(waypointList(ctx, wp, (i) => (i === 0 ? [h('span.tool__segment', null, 'Départ')] : [h('span.tool__segment', null, `à ${dstr(dists[i], mi)}`)])));
    renderSummaryLine();
  }

  function invalidate() {
    abort?.abort();
    abort = null;
    chart?.destroy();
    chart = null;
    wp.setHover(null);
    clear(results);
    renderSummaryLine();
  }

  async function compute() {
    if (wp.points.length < 2) return;
    invalidate();
    const samples = planRoute(wp.points, departure, speed);
    const ctrl = new AbortController();
    abort = ctrl;
    results.append(h('div.state', { role: 'status' }, h('div.skeleton.route__skeleton'), `Chargement de la météo en ${samples.length} points…`));
    try {
      const forecast = await fetchRouteForecast(ctx.client, samples, Date.now(), ctrl.signal);
      if (ctrl.signal.aborted) return;
      clear(results);
      // An old cached forecast must say so before anyone plans a passage on it
      if (forecast.stale) results.append(h('p.tab-stale', { role: 'status' }, icon(ICONS.info), `Prévision hors ligne du ${staleFmt.format(forecast.fetchedAt)} : elle peut avoir changé.`));
      await renderResults(forecast.rows, forecast.stale ? forecast.fetchedAt : null);
    } catch (e) {
      if (ctrl.signal.aborted || (e as { name?: string })?.name === 'AbortError') return;
      clear(results);
      if (e instanceof RateLimitedError) {
        ctx.notices.rateLimited(e, () => void compute());
        results.append(h('div.state', null, 'La demande est reportée : la limite de requêtes gratuites est atteinte pour le moment.'));
        return;
      }
      results.append(
        h('div.state.state--error', { role: 'alert' }, 'La météo du trajet n’a pas pu être chargée.', h('button.btn', { type: 'button', onclick: () => void compute() }, icon(ICONS.refresh), 'Réessayer'))
      );
    }
  }

  async function renderResults(rows: RouteRow[], staleSince: number | null = null) {
    const units = ctx.settings.get().units;
    const mi = imperial(ctx);
    const boat = mode.id === 'boat';
    const distUnit = boat ? 'NM' : mi ? 'mi' : 'km';
    const kmPerUnit = boat ? KM_PER_NM : mi ? KM_PER_MILE : 1;
    const dist = (km: number) => km / kmPerUnit;
    const multiDay = new Date(rows[0].etaMs).toDateString() !== new Date(rows[rows.length - 1].etaMs).toDateString();
    const fmtTime = (ms: number) => (multiDay ? dayTimeFmt : timeFmt).format(ms);
    const conv = (v: number | null, kind: 'speed' | 'precipitation' | 'temperature') => (v === null ? null : convert(v, kind, units));

    /* Text summary */
    const have = rows.filter((r) => r.hourMs !== null);
    const missing = rows.length - have.length;
    const maxBy = (key: 'wind' | 'gusts' | 'precipitation') => have.reduce<RouteRow | null>((best, r) => (r[key] !== null && (best === null || r[key]! > best[key]!) ? r : best), null);
    const temps = have.map((r) => r.temperature).filter((v): v is number => v !== null);
    const windMax = maxBy('wind');
    const gustMax = maxBy('gusts');
    const rainMax = maxBy('precipitation');
    const last = rows[rows.length - 1];
    const parts: string[] = [`${dstr(last.distKm, mi)}, arrivée prévue ${dayTimeFmt.format(last.etaMs)}.`];
    if (windMax) parts.push(`Vent le plus fort ${formatValue(windMax.wind, 'speed', units)} vers ${dstr(windMax.distKm, mi)} (${fmtTime(windMax.etaMs)})${gustMax?.gusts != null ? `, rafales jusqu’à ${formatValue(gustMax.gusts, 'speed', units)}` : ''}.`);
    if (have.length) parts.push(rainSentence(rainMax?.precipitation ?? null, rainMax ? `Précipitations les plus fortes ${formatValue(rainMax.precipitation, 'precipitation', units, true)} vers ${dstr(rainMax.distKm, mi)}.` : ''));
    if (temps.length) parts.push(temperatureSentence(Math.min(...temps), Math.max(...temps), (v) => formatValue(v, 'temperature', units)));
    if (missing > 0) parts.push(`Pas de prévision pour ${missing} point${missing > 1 ? 's' : ''} : l’heure de passage sort de la période couverte (16 jours au plus).`);
    /* Sailing: wind angle on the heading of each leg */
    const sailing = mode.id === 'boat';
    const sail = rows.map((r) => {
      if (!sailing || r.direction === null || r.heading === undefined) return null;
      const twa = trueWindAngle(r.heading, r.direction);
      return { twa, pos: pointOfSail(twa) };
    });
    if (sailing) {
      const known = sail.filter((x): x is NonNullable<typeof x> => x !== null);
      if (known.length) {
        const share = (p: PointOfSail) => Math.round((100 * known.filter((x) => x.pos === p).length) / known.length);
        const order: PointOfSail[] = ['debout', 'pres', 'travers', 'largue', 'arriere'];
        const mix = order.filter((p) => share(p) > 0).map((p) => `${share(p)} % ${POINT_OF_SAIL_LABEL[p]}`);
        parts.push(`Allures : ${mix.join(', ')}.`);
        if (share('debout') > 0) parts.push('Des passages face au vent demanderont de tirer des bords : la distance réelle sera plus longue.');
      }
    }
    if (boat) parts.push('Trajet en ligne droite entre vos points : il ne contourne pas les côtes. Placez des étapes pour éviter la terre.');
    parts.push('La carte montre l’heure choisie dans la frise, pas l’heure de passage.');
    const summary = h('p.route__summary', null, parts.join(' '));

    /* Data table */
    const tableId = uid('route-table');
    const table = h(
      'table.data-table',
      { id: tableId, hidden: true },
      h('caption.sr-only', null, 'Météo le long du trajet'),
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', { scope: 'col' }, `Distance (${distUnit})`),
          h('th', { scope: 'col' }, 'Passage'),
          h('th', { scope: 'col' }, 'Vent'),
          h('th', { scope: 'col' }, 'Rafales'),
          h('th', { scope: 'col' }, 'Direction'),
          sailing ? h('th', { scope: 'col' }, 'Allure') : null,
          h('th', { scope: 'col' }, 'Précipitations'),
          h('th', { scope: 'col' }, 'Température')
        )
      ),
      h(
        'tbody',
        null,
        ...rows.map((r) =>
          h(
            'tr',
            null,
            h('th', { scope: 'row' }, dstr(r.distKm, mi)),
            h('td', null, fmtTime(r.etaMs)),
            h('td', null, formatValue(r.wind, 'speed', units)),
            h('td', null, formatValue(r.gusts, 'speed', units)),
            h('td', null, r.direction === null ? '—' : `${compass(r.direction)} (${numFmt.format(r.direction)}°)`),
            sailing ? h('td', null, sail[rows.indexOf(r)] ? `${POINT_OF_SAIL_LABEL[sail[rows.indexOf(r)]!.pos]} (${numFmt.format(sail[rows.indexOf(r)]!.twa)}°)` : '—') : null,
            h('td', null, formatValue(r.precipitation, 'precipitation', units, true)),
            h('td', null, formatValue(r.temperature, 'temperature', units))
          )
        )
      )
    );
    const tableBtn = h('button.btn', { type: 'button', 'aria-expanded': 'false', 'aria-controls': tableId }, 'Voir le tableau');
    tableBtn.addEventListener('click', () => {
      const open = table.hidden;
      table.hidden = !open;
      tableBtn.setAttribute('aria-expanded', String(open));
      tableBtn.textContent = open ? 'Masquer le tableau' : 'Voir le tableau';
    });

    const chartHost = h('div.route__chart', { role: 'img', 'aria-label': `Graphique du vent, des rafales, des précipitations et de la température le long du trajet. ${parts.join(' ')}` });
    results.append(h('h3.route__heading', null, 'Météo le long du trajet'), summary, chartHost, tableBtn, h('div.route__table', null, table));

    /* Chart (loaded on demand) */
    try {
      const [{ default: uPlot }] = await Promise.all([import('uplot'), import('uplot/dist/uPlot.min.css')]);
      if (!chartHost.isConnected) return;
      const speedU = unitLabel('speed', units);
      const precipU = unitLabel('precipitation', units, true);
      const tempU = unitLabel('temperature', units);
      const axis = token('--color-chart-axis');
      const grid = token('--color-chart-grid');
      const font = `12px ${getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() || 'sans-serif'}`;
      const data: uPlotType.AlignedData = [
        rows.map((r) => dist(r.distKm)),
        rows.map((r) => conv(r.wind, 'speed')),
        rows.map((r) => conv(r.gusts, 'speed')),
        rows.map((r) => conv(r.precipitation, 'precipitation')),
        rows.map((r) => conv(r.temperature, 'temperature'))
      ];
      const etaAt = (d: number) => departure + ((d * kmPerUnit) / speed) * HOUR;
      const width = Math.max(280, chartHost.clientWidth || results.clientWidth || 360);
      chart = new uPlot(
        {
          width,
          height: 240,
          cursor: { y: false, points: { size: 7 } },
          legend: { live: true },
          scales: { x: { time: false }, speed: { range: (_u, _min, max) => [0, Math.max(5, max ?? 0) * 1.1] }, precip: { range: (_u, _min, max) => [0, Math.max(2, max ?? 0) * 1.2] } },
          series: [
            { label: 'Distance', value: (_u, v) => (v == null ? '—' : `${numFmt.format(v)} ${distUnit}, ${fmtTime(etaAt(v))}`) },
            { label: `Vent (${speedU})`, scale: 'speed', stroke: token('--series-wind'), width: 2, value: (_u, v) => (v == null ? '—' : numFmt.format(v)) },
            { label: `Rafales (${speedU})`, scale: 'speed', stroke: token('--series-gust'), width: 1.5, dash: [5, 4], value: (_u, v) => (v == null ? '—' : numFmt.format(v)) },
            { label: `Précipitations (${precipU})`, scale: 'precip', stroke: token('--series-precip'), fill: token('--series-band'), paths: uPlot.paths.bars!({ size: [0.7, 24] }), value: (_u, v) => (v == null ? '—' : v.toLocaleString('fr-FR', { maximumFractionDigits: 1 })) },
            { label: `Température (${tempU})`, scale: 'temp', stroke: token('--series-temp'), width: 2, value: (_u, v) => (v == null ? '—' : numFmt.format(v)) }
          ],
          axes: [
            { stroke: axis, grid: { stroke: grid }, ticks: { stroke: grid }, font, size: 48, values: (_u, splits) => splits.map((d) => `${numFmt.format(d)} ${distUnit}\n${fmtTime(etaAt(d))}`) },
            { scale: 'speed', stroke: axis, grid: { stroke: grid }, ticks: { stroke: grid }, font, size: 44, label: speedU, labelFont: font, labelSize: 16 },
            { scale: 'temp', side: 1, stroke: axis, grid: { show: false }, ticks: { stroke: grid }, font, size: 40, label: tempU, labelFont: font, labelSize: 16 },
            { scale: 'precip', side: 1, stroke: axis, grid: { show: false }, ticks: { stroke: grid }, font, size: 40, label: precipU, labelFont: font, labelSize: 16 }
          ],
          hooks: {
            setCursor: [
              (u) => {
                const i = u.cursor.idx;
                wp.setHover(i == null ? null : rows[i]);
              }
            ]
          }
        },
        data,
        chartHost
      );
    } catch {
      chartHost.replaceWith(h('p.state.small', null, 'Le graphique n’a pas pu être affiché ; le tableau reste disponible.'));
    }
    ctx.announce(`Météo du trajet chargée${staleSince === null ? '' : `, hors ligne, du ${staleFmt.format(staleSince)}`}. ${parts.join(' ')}`);
  }

  wp = new Waypoints(ctx.map, 'route', () => {
    renderList();
    invalidate();
  });
  const unsubscribeSettings = ctx.settings.subscribe(() => {
    renderList();
    invalidate();
  });
  clear(host);
  showKnots();
  panel.body.append(totalLine, listHost, form, results);
  host.append(panel.root);
  renderList();
  ctx.announce('Météo sur un trajet : touchez la carte pour poser les étapes. Échap pour terminer.');
  return stop;
}
