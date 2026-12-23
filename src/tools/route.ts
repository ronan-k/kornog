/**
 * Weather along a route: waypoints, departure time and travel speed give an arrival time at
 * points sampled along the way; one multi-location forecast request per chunk returns the hour
 * nearest each arrival. Chart (wind, gusts, precipitation, temperature) against distance, with a
 * text summary and a data table; hovering the chart marks the position on the map.
 *
 * By boat, the legs are checked against the basemap's coastline and by default deviated round it;
 * times, plan, departures, exports and navigation all use the path really followed, while the
 * user's own points stay where they were laid.
 */
import { L, LOCALE } from '../i18n';
import { loadUPlot } from '../panels/charts';
import { modelsAt } from '../panels/sources';
import type uPlotType from 'uplot';
import type { AppContext } from '../app';
import { API, buildUrl, estimateCost, RateLimitedError, type PointClient } from '../data/point-client';
import { compass, convert, formatValue, KN_PER_MS, unitLabel } from '../data/units';
import { clear, h, icon, token, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { POINT_OF_SAIL_LABEL, pointOfSail, trueWindAngle, type PointOfSail } from '../panels/sailing';
import { formatDistance, formatNauticalMiles, KM_PER_MILE, KM_PER_NM, pathLength, samplePolyline, type LatLon, type PathSample } from './geo';
import { claimTool, convertTo, imperial, keepToolFocus, toolPanel, waypointList, Waypoints } from './measure';
import { requestNavigation, setNavRoute } from './nav';
import { markTurns, type NavPoint } from './nav-math';
import { windText } from './route-wind';
import { createLimitFields } from './route-limits';
import { guardSlider } from './route-slider';
import { renderPlan, type PlanWarning } from './plan-view';
import { CLEARANCES_NM, clearanceSentences, COAST_CAUTION, coastSentences, followedRoute, loadClearance, loadGoRound, optimisedNames, saveClearance, saveGoRound, type CoastStatus, type FollowedRoute } from './route-coast';
import { hazardSentences, readRouteHazards, type HazardReport } from './route-hazards';
import { createPolarPanel } from './polar-view';
import { holdRouteStart, rememberRouteStart, takeHandoff, takeStartFirst } from './waypoint-ops';
import { BUILTIN_POLARS, clampEfficiency, isEdited, loadPolarPrefs, MAX_EFFICIENCY, MIN_EFFICIENCY, parsePolar, profilePolar, resolvePolar, sailSettings, savePolarPrefs, STEP_CHOICES_MIN, withMargin, type CalcMode, type Polar, type PolarPrefs } from './polars';
import { RoutingOverlay } from './routing/overlay';
import { assumptions, attachField, attachGusts, buildCsv, buildGpx, legsFromIsochrone, legsFromTimeStep, parseGpx, summarize, type PlanLeg } from './routing/plan';
import { findTileSource, maskBox, WIDEST } from './routing/land-tiles';
import { warningMarks, type PlacedMark } from './routing/keep-out';
import { markStore } from '../layers/marks/store';
import { runIsochrone } from './routing/runner';
import { WaterRouter, type WaterAnswer } from './routing/water-router';
import { timeAtDistance, timeStepRoute, type TimeStepResult } from './routing/timestep';
import { alongRouteWind, planGrid, seriesFromBlock, WindGrid, type HourlySeries } from './routing/wind';
import { CurrentGrid, currentGridRequest, fetchCurrentGrid } from './routing/current';
import { fetchWindGrid, routingLimitMessage, windGridRequest, ROUTING_MAX_DAYS, ROUTING_MAX_NM, RoutingDataError } from './routing/windfield';
import { departureCandidates, departureLimits, evaluateDeparture, judge, judgeDepartures, passageHorizonMs, sweepDepartures, takeOlderLimit, type DepartureEval, type GustFn } from './routing/departures';
import { isDark, lightSentence, passageLight } from './routing/daylight';
import { crossings, crossingText, STREAMS_IGNORED, STREAMS_UNDERSTATED, trackNodes, type PassageWind, type RouteNode } from './routing/passages';
import { fetchRouteWaves } from './routing/waves';
import { departureLead, planLimitsText, renderDepartures, trackNote } from './departure-view';
import { paddingClearOf } from '../map/fit-padding';
import '../styles/route-coast.css';

/** Most forecast locations sampled along one route. */
export const MAX_SAMPLES = 100;
/** Locations per forecast request. */
const CHUNK = MAX_SAMPLES;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const MAX_FORECAST_DAYS = 16;
const MAX_PAST_DAYS = 92;
/** Locations of the wind grid for the optimiser (one call). */
const ROUTING_MAX_LOCATIONS = 25;
/** The way round is looked for this long after the last change of the points. */
const COAST_DEBOUNCE_MS = 500;
/** Past this, the coast is reported unchecked rather than waited for. */
const COAST_TIMEOUT_MS = 30_000;
/** The files of marks are small and usually stored: past this, the way round is looked for without them, and says so. */
const MARKS_TIMEOUT_MS = 6_000;
/** Times the optimised route is recomputed when finer tiles show land on it. */
const ISOCHRONE_ROUNDS = 3;
const HOURLY = ['temperature_2m', 'precipitation', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m'] as const;

export interface TravelMode {
  id: 'walk' | 'bike' | 'car' | 'boat' | 'plane';
  label: string;
  /** Default speed, km/h. */
  speed: number;
}

export const MODES: TravelMode[] = [
  { id: 'walk', label: L('Marche', 'Walk'), speed: 5 },
  { id: 'bike', label: L('Vélo', 'Bike'), speed: 18 },
  { id: 'car', label: L('Voiture', 'Car'), speed: 80 },
  { id: 'boat', label: L('Bateau', 'Boat'), speed: 6 * KM_PER_NM }, // 6 nœuds
  { id: 'plane', label: L('Avion', 'Plane'), speed: 750 }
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
  return (maxMmPerHour ?? 0) >= 0.1 ? strongest : L('Pas de précipitations notables.', 'No significant precipitation.');
}

/** « Température autour de 11 °C » when the extremes read the same, else the range. */
export function temperatureSentence(min: number, max: number, fmt: (v: number) => string): string {
  const lo = fmt(min);
  const hi = fmt(max);
  return lo === hi ? L(`Température autour de ${lo}.`, `Temperature around ${lo}.`) : L(`Températures de ${lo} à ${hi}.`, `Temperatures from ${lo} to ${hi}.`);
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

export interface HourlyBlock {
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

export interface RouteHourly {
  /** One hourly block per location (undefined when the API returned none for it). */
  blocks: (HourlyBlock | undefined)[];
  stale: boolean;
  fetchedAt: number;
}

/**
 * Full hourly series for each location over [fromMs, toMs]: one multi-location request per chunk,
 * its cost reserved by the client's budget before it is sent.
 */
export async function fetchRouteHourly(client: PointClient, locations: LatLon[], fromMs: number, toMs: number, nowMs: number, signal?: AbortSignal): Promise<RouteHourly> {
  if (locations.length === 0) return { blocks: [], stale: false, fetchedAt: nowMs };
  let stale = false;
  let fetchedAt = Infinity;
  const today = dayStart(nowMs);
  const first = Math.min(fromMs, toMs);
  const last = Math.max(fromMs, toMs);
  const pastDays = Math.min(MAX_PAST_DAYS, Math.max(0, Math.round((today - dayStart(first)) / DAY)));
  const forecastDays = Math.min(MAX_FORECAST_DAYS, Math.max(1, Math.round((dayStart(last) - today) / DAY) + 1));
  const blocks: (HourlyBlock | undefined)[] = [];
  for (let start = 0; start < locations.length; start += CHUNK) {
    const chunk = locations.slice(start, start + CHUNK);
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
    chunk.forEach((_, i) => blocks.push(list[i]?.hourly));
  }
  return { blocks, stale, fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : nowMs };
}

/** Rows for each sample: the forecast hour nearest its arrival time. */
export function rowsFromBlocks(samples: RouteSample[], blocks: (HourlyBlock | undefined)[]): RouteRow[] {
  return samples.map((s, i) => ({ ...s, ...pickHour(blocks[i], s.etaMs) }));
}

export async function fetchRouteForecast(client: PointClient, samples: RouteSample[], nowMs: number, signal?: AbortSignal): Promise<RouteForecast> {
  if (samples.length === 0) return { rows: [], stale: false, fetchedAt: nowMs };
  const etas = samples.map((s) => s.etaMs);
  const hourly = await fetchRouteHourly(client, samples, Math.min(...etas), Math.max(...etas), nowMs, signal);
  return { rows: rowsFromBlocks(samples, hourly.blocks), stale: hourly.stale, fetchedAt: hourly.fetchedAt };
}

/* ------------------------------------------------------------------ UI */

const timeFmt = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
const dayTimeFmt = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const numFmt = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const staleFmt = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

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
  if (d > 0) return L(`${d} j ${hh} h`, `${d} d ${hh} h`);
  if (hh > 0) return L(`${hh} h ${String(mm).padStart(2, '0')}`, mm ? `${hh} h ${mm} min` : `${hh} h`);
  return `${mm} min`;
}

/** Mandatory caution shown with every polar or optimised result; `seaJudged`: the waves were compared to a limit. */
export function routingCaution(customPolar: boolean, withCurrent = false, coast: CoastStatus = 'unchecked', seaJudged = false): string {
  const sea = seaJudged ? L('pas de courant, vagues sans effet sur la durée', 'no current, waves with no effect on the duration') : withCurrent ? L('courant modèle (pas un atlas de marée), pas de vagues', 'model current (not a tidal stream atlas), no waves') : L('pas de courant ni de vagues', 'no current and no waves');
  return L(`Routage indicatif : ${customPolar ? 'polaire importée, non vérifiée' : 'polaires génériques'}, vent modèle, ${sea} ; ${COAST_CAUTION[coast]}. Ne remplace pas la préparation de navigation.`, `Routing for guidance only: ${customPolar ? 'imported polar, not verified' : 'generic polars'}, model wind, ${sea}; ${COAST_CAUTION[coast]}. It does not replace passage planning.`);
}

/** MarineTraffic's map centred where the user is looking (no account, no key: a plain link). */
export function marineTrafficUrl(lat: number, lon: number, zoom: number): string {
  const z = Math.min(18, Math.max(3, Math.round(zoom)));
  const lo = ((lon + 540) % 360) - 180;
  return L(`https://www.marinetraffic.com/fr/ais/home/centerx:${lo.toFixed(4)}/centery:${lat.toFixed(4)}/zoom:${z}`, `https://www.marinetraffic.com/en/ais/home/centerx:${lo.toFixed(4)}/centery:${lat.toFixed(4)}/zoom:${z}`);
}

const knFmt = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** What the optimised result says about the current it used. */
export function currentSentence(current: { maxKn: number; endMs: number | null } | null, etaMs: number): string {
  if (!current) return L('Courant non pris en compte : pas de prévision de courant pour cette zone et ces dates (ou quota gratuit insuffisant).', 'Current not taken into account: no current forecast for this area and these dates (or not enough free quota left).');
  const nf = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
  const base = current.maxKn < 0.1 ? L('Courant pris en compte, négligeable sur la route.', 'Current taken into account, negligible along the route.') : L(`Courant pris en compte (route et ETA sur le fond), jusqu’à ${nf.format(current.maxKn)} nd sur la route.`, `Current taken into account (course and ETA over the ground), up to ${nf.format(current.maxKn)} kn along the route.`);
  return current.endMs !== null && current.endMs < etaMs ? L(`${base} La prévision de courant s’arrête le ${dayTimeFmt.format(current.endMs)} : courant nul ensuite.`, `${base} The current forecast ends on ${dayTimeFmt.format(current.endMs)}: no current after that.`) : base;
}

function cautionNode(custom: boolean, coast: CoastStatus, withCurrent = false, seaJudged = false): HTMLElement {
  return h('p.route__caution', { role: 'note' }, icon(ICONS.info), routingCaution(custom, withCurrent, coast, seaJudged));
}

/** What the polar and optimised modes add to the generic results. */
interface RenderExtra {
  /** Replaces the first sentence of the summary. */
  lead: string;
  lines: string[];
  /** Read out with the lines; the plan already shows it. */
  mix: string;
  /** The strongest wind, as in the plan. */
  maxWind: { kn: number; distKm: number; tMs: number } | null;
  nodes: Node[];
  /** Arrival time at a distance along the route, ms; the constant speed when absent. */
  etaAtKm?: (km: number) => number;
}

function profileOptions(prefs: PolarPrefs): { value: string; label: string }[] {
  const list = BUILTIN_POLARS.map((p) => ({ value: p.id, label: p.label }));
  if (prefs.custom) list.push({ value: 'custom', label: L(`Importée : ${prefs.custom.label}`, `Imported: ${prefs.custom.label}`) });
  return list;
}

interface ClosedRoute {
  points: LatLon[];
  departure: number;
  mode: TravelMode;
  speed: number;
}
/** The last route closed, kept until the page goes: one touch too many must not cost the whole route. */
let closedRoute: ClosedRoute | null = null;
/** Set when the route opens again from « Annuler ». */
let reopening = false;
const CLOSED_NOTICE = 'route-closed';

export function startRoute(ctx: AppContext, host: HTMLElement, initial?: LatLon[]): () => void {
  let wp: Waypoints;
  // Kornog is aimed at sailors: boat first
  const back = reopening ? closedRoute : null;
  reopening = false;
  ctx.notices.dismiss(CLOSED_NOTICE);
  let mode: TravelMode = back?.mode ?? MODES[3];
  let speed = back?.speed ?? mode.speed;
  const nextHour = Math.ceil(Date.now() / HOUR) * HOUR;
  let departure = back?.departure ?? nextHour;
  /** Closing for navigation or for the measure tool: the points live on there. */
  let handedOn = false;
  let abort: AbortController | null = null;
  let chart: uPlotType | null = null;
  let prefs = loadPolarPrefs();
  const overlay = new RoutingOverlay(ctx.map);
  const router = new WaterRouter();
  let goRound = loadGoRound();
  /** Distance to keep from the coast where there is room, NM. */
  let clearance = loadClearance();
  /** Answers about the coast, by list of points; the router's mask belongs to `maskKey`. */
  const answers = new Map<string, WaterAnswer>();
  let maskKey = '';
  let coastTimer = 0;
  /** What is followed between the user's points now; null while the coast is being checked. */
  let followed: FollowedRoute | null = null;
  /** The plan being shown, for the exports. */
  let planExport: { points: LatLon[]; names?: string[]; etasMs: number[]; legs: PlanLeg[]; distUnit: 'NM' | 'km' | 'mi'; coast: CoastStatus } | null = null;
  const blobUrls = new Map<HTMLAnchorElement, string>();
  const setDownload = (a: HTMLAnchorElement, text: string, mime: string) => {
    const old = blobUrls.get(a);
    if (old) URL.revokeObjectURL(old);
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    blobUrls.set(a, url);
    a.href = url;
  };

  const units = () => ctx.settings.get().units;

  const stop = claimTool(ctx, 'route', () => {
    if (wp.points.length >= 2) handOverNavRoute();
    if (wp.points.length && !handedOn) offerReopen();
    abort?.abort();
    clearTimeout(coastTimer);
    // A request still reading its marks must not start a worker after this
    coastTurn++;
    router.destroy();
    chart?.destroy();
    overlay.destroy();
    wp.destroy();
    clear(host);
    unsubscribeSettings();
    for (const url of blobUrls.values()) URL.revokeObjectURL(url);
    blobUrls.clear();
    ctx.announce(L('Météo du trajet terminée.', 'Weather along the route finished.'));
  });

  /** « Terminer », Escape or browser Back closed the route: a few seconds to take it back. */
  function offerReopen() {
    closedRoute = { points: wp.points.slice(), departure, mode, speed };
    ctx.notices.show({ id: CLOSED_NOTICE, kind: 'info', text: L('Itinéraire fermé.', 'Route closed.'), timeout: 10_000, actions: [{ label: L('Annuler', 'Undo'), run: reopenInTool }] });
  }
  function reopenInTool() {
    if (!closedRoute) return;
    reopening = true;
    if (!convertTo('route', closedRoute.points)) reopening = false;
  }

  const panel = toolPanel(L('Météo sur un trajet', 'Weather along a route'), L('Touchez la carte ou cherchez un lieu pour poser les étapes, faites-les glisser pour les déplacer.', 'Tap the map or search for a place to set the waypoints, drag them to move them.'), stop);
  const listHost = h('div');
  const lastBtn = h('button.btn', { type: 'button', hidden: true, onclick: () => {
    if (!closedRoute) return;
    departure = closedRoute.departure;
    depInput.value = localInputValue(departure);
    selectMode(closedRoute.mode, false);
    speed = closedRoute.speed;
    speedInput.value = shownSpeed();
    showKnots();
    wp.replace(closedRoute.points);
    ctx.announce(L('Dernier itinéraire repris.', 'Last route restored.'));
  } }, icon(ICONS.refresh), L('Reprendre le dernier itinéraire', 'Restore the last route'));
  const totalLine = h('p.tool__total', { 'aria-live': 'polite' });
  const results = h('div.route__results', { 'aria-live': 'polite' });

  /* Look at the boats around (an external map, opened in a new tab) */
  const aisLink = h('a.btn.route__ais', { href: marineTrafficUrl(47, -3, 8), target: '_blank', rel: 'noopener noreferrer', title: L('Ouvre MarineTraffic dans un nouvel onglet, centré sur la carte', 'Opens MarineTraffic in a new tab, centred on the map') }, L('Voir les bateaux autour (MarineTraffic)', 'See the boats around (MarineTraffic)'));
  aisLink.addEventListener('click', () => {
    const c = ctx.map?.getCenter();
    if (c && ctx.map) aisLink.href = marineTrafficUrl(c.lat, c.lng, ctx.map.getZoom());
  });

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
    h('button', { type: 'button', role: 'radio', 'aria-checked': String(m === mode), tabindex: m === mode ? '0' : '-1', title: m.id === 'boat' ? L('6 nœuds', '6 knots') : `${m.speed} km/h`, onclick: () => selectMode(m, false) }, m.label)
  );
  const modeGroup = h('div.segmented.route__modes', { role: 'radiogroup', 'aria-label': L('Mode de déplacement', 'Means of travel') }, ...modeButtons);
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
    syncControls();
    modeButtons.forEach((b, i) => {
      b.setAttribute('aria-checked', String(MODES[i] === m));
      b.tabIndex = MODES[i] === m ? 0 : -1;
      if (focus && MODES[i] === m) b.focus();
    });
    refreshCoast();
    invalidate();
  }

  const knots = h('span.muted.small');
  const showKnots = () => {
    speedLabel.textContent = inKnots() ? L('Vitesse moyenne (nœuds)', 'Average speed (knots)') : L('Vitesse (km/h)', 'Speed (km/h)');
    knots.textContent = inKnots() ? L(`soit ${numFmt.format(speed)} km/h`, `or ${numFmt.format(speed)} km/h`) : '';
  };
  const computeBtn = h('button.btn.btn--primary', { type: 'button', onclick: () => void compute() }, icon(ICONS.route), L('Afficher la météo du trajet', 'Show the weather along the route'));
  const capNote = h('p.muted.small.route__cap');

  /* Departure planner: the route sailed at every whole hour of the next 5 days, judged on the sailor's limits */
  const older = ctx.settings.get().windowChosen ? null : takeOlderLimit(ctx.settings.get().window);
  if (older) ctx.settings.update({ window: older });
  const limitFields = createLimitFields(ctx);
  const limits = () => departureLimits(ctx.settings.get().window);
  const limitsButton = () => h('button.btn', { type: 'button', onclick: limitFields.open }, L('Modifier les limites', 'Change the limits'));
  /** The last comparison on screen, judged again in place when the limits change. */
  let shownSweep: { evals: DepartureEval[]; node: HTMLElement; wavesKnown: boolean; period?: string; track: string | null } | null = null;
  function judgeAgain() {
    if (!shownSweep?.node.isConnected) return;
    const { evals, period, wavesKnown, track } = shownSweep;
    const verdict = judgeDepartures(evals, limits());
    const node = departuresNode(verdict, wavesKnown, period, track);
    shownSweep.node.replaceWith(node);
    shownSweep = { evals, node, wavesKnown, period, track };
    ctx.announce(L(`Limites changées. ${departureLead(verdict, limits(), units(), period, track)}`, `Limits changed. ${departureLead(verdict, limits(), units(), period, track)}`));
  }
  const plannerBtn = h('button.btn', { type: 'button', 'data-testid': 'route-departures', onclick: () => void computeDepartures() }, icon(ICONS.route), L('Meilleure heure de départ (5 jours)', 'Best time to leave (5 days)'));
  const plannerBox = h(
    'div.field.route__planner',
    null,
    limitFields.root,
    h('span.muted.small', null, L('Compare les départs à chaque heure pleine pendant 5 jours, à partir du départ choisi plus haut, et ne conseille que ceux qui respectent ces limites.', 'Compares departures at every full hour over 5 days, from the departure chosen above, and recommends only those that stay within these limits.')),
    plannerBtn
  );
  // Hands the route over to the navigation mode (GPS, HUD, alerts); the route tool then closes
  const navBtn = h('button.btn.btn--primary.route__navigate', { type: 'button', 'data-testid': 'route-navigate', disabled: true, onclick: () => void navigate() }, icon(ICONS.navigate), L('Naviguer', 'Navigate'));

  /** Navigate on the path really followed: the optimised route on screen, else the way round the coast. */
  async function navigate() {
    let points = planExport ? markTurns(planExport.points, planExport.names) : undefined;
    let coast = planExport?.coast;
    if (!points) {
      navBtn.disabled = true;
      if (mode.id === 'boat' && !followed) ctx.announce(L('Vérification du trait de côte avant de naviguer…', 'Checking the coastline before navigating…'));
      try {
        const route = await followedNow();
        points = markTurns(route.points, route.names);
        coast = route.status;
      } catch {
        return; // the points changed meanwhile
      } finally {
        navBtn.disabled = wp.points.length < 2;
      }
    }
    if (beginNavigation(points, coast)) stop();
  }

  /** Start navigating; a path not known to clear the coast says so, since this panel closes. */
  function beginNavigation(points: NavPoint[], coast: CoastStatus | undefined): boolean {
    const boat = mode.id === 'boat';
    // A copy: the reported list itself would come back here
    if (!requestNavigation(points.slice())) return false;
    handedOn = true;
    if (boat && coast !== 'avoided') ctx.notices.show({ id: 'nav-coast', kind: 'warning', text: L(`Navigation sur un tracé à vérifier : ${COAST_CAUTION[coast ?? 'unchecked']}.`, `Navigating on a track that needs checking: ${COAST_CAUTION[coast ?? 'unchecked']}.`) });
    return true;
  }

  /** What the toolbar's navigation button starts: at once on a checked path, else through navigate(). */
  function reportNavRoute(points: LatLon[], coast: CoastStatus | undefined, names = planExport ? planExport.names : followed?.names) {
    setNavRoute(markTurns(points, names), mode.id === 'boat' && coast !== 'avoided' ? () => void navigate() : undefined);
  }

  /** Once this tool is closed nothing is checked any more: say what is known of the path. */
  function handOverNavRoute() {
    const points = markTurns(planExport?.points ?? followed?.points ?? wp.points, planExport ? planExport.names : followed?.names);
    const coast = planExport?.coast ?? followed?.status;
    setNavRoute(points, mode.id === 'boat' && coast !== 'avoided' ? () => void beginNavigation(points, coast) : undefined);
  }

  /* Coast: the way round, looked for as soon as the points are laid */
  const coastBox = h('div.route__coast', { role: 'status', 'data-testid': 'route-coast', hidden: true });
  const roundId = uid('route-round');
  const roundInput = h('input', { id: roundId, type: 'checkbox', checked: goRound });
  roundInput.addEventListener('change', () => {
    goRound = roundInput.checked;
    saveGoRound(goRound);
    refreshCoast();
    invalidate();
  });
  const clearanceId = uid('route-clearance');
  const clearanceSelect = h('select', { id: clearanceId }, ...CLEARANCES_NM.map((v) => h('option', { value: String(v), selected: v === clearance }, `${v.toLocaleString(LOCALE)} NM (${Math.round((v * KM_PER_NM * 1000) / 10) * 10} m)`)));
  clearanceSelect.addEventListener('change', () => {
    clearance = Number(clearanceSelect.value);
    saveClearance(clearance);
    refreshCoast();
    invalidate();
  });
  const roundField = h('div.route__round', null, h('label', { for: roundId }, roundInput, L(' Contourner la côte automatiquement', ' Go round the coast automatically')), h('label', { for: clearanceId }, L('Distance à la côte ', 'Distance off the coast '), clearanceSelect), h('span.muted.small', null, L('Tenue par le contournement et le routage optimisé, réduite dans les passages étroits et près du départ et de l’arrivée. D’après le trait de côte de la carte, et les roches, épaves et cardinales connues d’OpenStreetMap, où il en manque : ni fonds, ni balisage latéral, ni ponts, ni écluses.', 'Kept by the way round and by optimised routing, reduced in narrow passages and near the start and the destination. Based on the map’s coastline, and on the rocks, wrecks and cardinal marks known to OpenStreetMap, where some are missing: no depths, no lateral marks, no bridges, no locks.')));

  const keyOf = (points: LatLon[]) => points.map((p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`).join(' ');

  /** Charted dangers near each path asked about; a reading that failed is asked again. */
  const hazardReports = new Map<string, HazardReport>();
  async function askHazards(points: LatLon[]): Promise<HazardReport> {
    const key = keyOf(points);
    const held = hazardReports.get(key);
    if (held && !held.unread) return held;
    const report = await readRouteHazards(points);
    hazardReports.set(key, report);
    return report;
  }

  /** The charted dangers of the waters a way round is looked for in; `unread` when some file could not be had in time. */
  async function dangerMarks(points: LatLon[]): Promise<{ marks: PlacedMark[]; unread: boolean }> {
    // As far as the search may widen: a way found out there must keep off the rocks too
    const box = maskBox(points, WIDEST);
    if (box.east > 180 || box.west < -180) return { marks: [], unread: false };
    // null: not read in time, or not at all
    const read = await Promise.all(
      markStore.cellsIn(box).map((c) => {
        let timer = 0;
        const slow = new Promise<null>((resolve) => (timer = window.setTimeout(() => resolve(null), MARKS_TIMEOUT_MS)));
        return Promise.race([markStore.load(c), slow]).catch(() => null).finally(() => clearTimeout(timer));
      })
    );
    return { marks: warningMarks(read.flatMap((r) => r ?? [])), unread: read.includes(null) };
  }
  let coastTurn = 0;

  /** An answer holds for some points and one distance from the coast. */
  const coastKey = (points: LatLon[]) => `${clearance} ${keyOf(points)}`;

  /** The way by water through some points; null when no coastline could be read. Throws an AbortError when overtaken. */
  async function askCoast(points: LatLon[], needMask = false): Promise<WaterAnswer | null> {
    const key = coastKey(points);
    const held = answers.get(key);
    if (held && (!needMask || !held.ok || maskKey === key)) return held;
    maskKey = '';
    let timer = 0;
    let late = false;
    const turn = ++coastTurn;
    try {
      const known = await dangerMarks(points);
      // A newer request started while the marks were read: this one must not stop it
      if (turn !== coastTurn) throw new DOMException('Overtaken', 'AbortError');
      timer = window.setTimeout(() => {
        late = true;
        router.destroy();
      }, COAST_TIMEOUT_MS);
      const margin = clearance * KM_PER_NM;
      const source = await findTileSource(ctx.map);
      // Nor while the server was asked where the tiles are
      if (turn !== coastTurn) throw new DOMException('Overtaken', 'AbortError');
      const solved = await router.solve(points, source, margin, known.marks);
      // The points, the distance or the way to travel changed meanwhile
      if (turn !== coastTurn) throw new DOMException('Overtaken', 'AbortError');
      const answer: WaterAnswer = solved.ok && known.unread ? { ...solved, marksUnread: true } : solved;
      // Incomplete answers are asked again next time: the missing tiles or marks may be there by then
      if (!answer.ok || !(answer.unknown || answer.straightUnknown || answer.marksUnread)) answers.set(key, answer);
      maskKey = key;
      return answer;
    } catch (e) {
      if (turn !== coastTurn || ((e as { name?: string })?.name === 'AbortError' && !late)) throw e;
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The path followed for the points as they are now, once the coast is checked. */
  async function followedNow(): Promise<FollowedRoute> {
    clearTimeout(coastTimer);
    const user = wp.points.slice();
    // By road or by air the coast is no obstacle
    if (mode.id !== 'boat') return { points: user, names: user.map((_, i) => String(i + 1)), status: 'unchecked', added: 0, answer: null, directKm: pathLength(user) };
    if (followed?.answer) return followed;
    const asked = coastKey(user);
    const answer = await askCoast(user);
    if (asked !== coastKey(wp.points)) throw new DOMException('Points changed', 'AbortError');
    showFollowed(followedRoute(user, answer, goRound));
    return followed!;
  }

  function showFollowed(f: FollowedRoute) {
    followed = f;
    overlay.setWay(f.added > 0 || (goRound && f.answer?.ok && f.answer.snaps.length > 0) ? { points: f.points, added: f.points.filter((_, i) => !/^\d+$/.test(f.names[i])) } : null);
    const texts = coastSentences(f);
    clear(coastBox);
    coastBox.hidden = texts.length === 0;
    coastBox.classList.toggle('route__coast--warn', f.status !== 'avoided');
    coastBox.append(...texts.map((t) => h('p', null, t)));
    void askHazards(f.points).then((report) => {
      if (followed !== f) return;
      coastBox.hidden = false;
      if (report.hazards.length || report.unread || report.outside) coastBox.classList.add('route__coast--warn');
      coastBox.prepend(...hazardSentences(report, f.names).map((t) => h('p', null, t)));
      if (report.hazards.length) ctx.announce(hazardSentences(report, f.names)[0]);
    });
    // A track found without all the marks may already carry a plan: that goes too
    if (!f.answer || (f.answer.ok && f.answer.marksUnread)) coastBox.append(h('button.btn', { type: 'button', onclick: () => { refreshCoast(); if (f.answer) invalidate(); } }, icon(ICONS.refresh), L('Vérifier à nouveau', 'Check again')));
    renderSummaryLine();
    refreshExport();
  }

  /** Forget the path followed and look for it again shortly. */
  function refreshCoast() {
    clearTimeout(coastTimer);
    // Whatever was being asked is for points or settings that no longer hold
    coastTurn++;
    followed = null;
    overlay.setWay(null);
    clear(coastBox);
    const boat = mode.id === 'boat' && wp.points.length >= 2;
    coastBox.hidden = !boat;
    if (!boat) return;
    const held = answers.get(coastKey(wp.points));
    if (held) return showFollowed(followedRoute(wp.points, held, goRound));
    coastBox.classList.remove('route__coast--warn');
    coastBox.append(h('p', null, L('Vérification du trait de côte…', 'Checking the coastline…')));
    coastTimer = window.setTimeout(() => {
      followedNow().then(
        (f) => {
          const said = coastSentences(f)[0];
          if (said) ctx.announce(said);
        },
        () => undefined // overtaken by another change
      );
    }, COAST_DEBOUNCE_MS);
  }

  /* Boat: how the speed is obtained (fixed, polars, optimised) */
  const polarMode = () => mode.id === 'boat' && prefs.calc !== 'fixed';
  const isoMode = () => mode.id === 'boat' && prefs.calc === 'isochrone';
  const CALC: [CalcMode, string][] = [
    ['polar', L('Polaires', 'Polars')],
    ['isochrone', L('Routage optimisé', 'Optimised routing')],
    ['fixed', L('Vitesse fixe', 'Fixed speed')]
  ];
  const calcButtons = CALC.map(([id, label]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(prefs.calc === id), tabindex: prefs.calc === id ? '0' : '-1', onclick: () => selectCalc(id, false) }, label));
  const calcLabelId = uid('route-calc');
  const calcGroup = h('div.segmented.route__modes', { role: 'radiogroup', 'aria-labelledby': calcLabelId }, ...calcButtons);
  calcGroup.addEventListener('keydown', (e) => {
    const i = CALC.findIndex(([id]) => id === prefs.calc);
    const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    selectCalc(CALC[(i + delta + CALC.length) % CALC.length][0], true);
  });
  function selectCalc(c: CalcMode, focus: boolean) {
    prefs = { ...prefs, calc: c };
    savePolarPrefs(prefs);
    calcButtons.forEach((b, i) => {
      b.setAttribute('aria-checked', String(CALC[i][0] === c));
      b.tabIndex = CALC[i][0] === c ? 0 : -1;
      if (focus && CALC[i][0] === c) b.focus();
    });
    syncControls();
    invalidate();
  }

  const profileId = uid('route-profile');
  const profileSelect = h('select.input', { id: profileId });
  const fillProfiles = () => {
    clear(profileSelect);
    for (const o of profileOptions(prefs)) profileSelect.append(h('option', { value: o.value, selected: o.value === prefs.profile }, o.label));
  };
  profileSelect.addEventListener('change', () => {
    prefs = { ...prefs, profile: profileSelect.value };
    savePolarPrefs(prefs);
    polarPanel.refresh();
    invalidate();
  });
  const importId = uid('route-import');
  const importError = h('p.state--error.small.route__import-error', { role: 'alert', hidden: true });
  const importInput = h('input', { id: importId, type: 'file', accept: '.pol,.csv,.tsv,.txt,text/plain,text/csv', class: 'route__file' });
  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    const fail = (msg: string) => {
      importError.textContent = msg;
      importError.hidden = false;
    };
    if (file.size > 200_000) return fail(L('Fichier trop volumineux pour une polaire (200 Ko au plus).', 'File too large for a polar (200 KB at most).'));
    const parsed = parsePolar(await file.text(), file.name.replace(/\.[^.]+$/, ''));
    if (!parsed.ok) return fail(L(`Polaire refusée. ${parsed.error}`, `Polar refused. ${parsed.error}`));
    importError.hidden = true;
    // A new file replaces the imported polar and the edits made to the previous one
    const { custom: _old, ...edits } = prefs.edits;
    prefs = { ...prefs, profile: 'custom', custom: parsed.polar, edits };
    savePolarPrefs(prefs);
    fillProfiles();
    polarPanel.refresh();
    ctx.announce(L(`Polaire « ${parsed.polar.label} » importée.`, `Polar “${parsed.polar.label}” imported.`));
    invalidate();
  });
  const effId = uid('route-eff');
  const effOut = h('output', { for: effId, class: 'route__eff-value' }, L(`${Math.round(prefs.efficiency * 100)} %`, `${Math.round(prefs.efficiency * 100)}%`));
  const effInput = h('input', { id: effId, type: 'range', min: String(MIN_EFFICIENCY * 100), max: String(MAX_EFFICIENCY * 100), step: '1', value: String(Math.round(prefs.efficiency * 100)) });
  guardSlider(effInput);
  effInput.addEventListener('input', () => {
    prefs = { ...prefs, efficiency: clampEfficiency(Number(effInput.value) / 100) };
    effOut.textContent = L(`${Math.round(prefs.efficiency * 100)} %`, `${Math.round(prefs.efficiency * 100)}%`);
    savePolarPrefs(prefs);
  });
  effInput.addEventListener('change', () => invalidate());
  const stepId = uid('route-step');
  const stepSelect = h('select.input', { id: stepId }, ...STEP_CHOICES_MIN.map((m) => h('option', { value: String(m), selected: m === prefs.stepMin }, m < 60 ? `${m} min` : `${m / 60} h`)));
  stepSelect.addEventListener('change', () => {
    prefs = { ...prefs, stepMin: Number(stepSelect.value) };
    savePolarPrefs(prefs);
    invalidate();
  });
  fillProfiles();
  const polarPanel = createPolarPanel({
    getPrefs: () => prefs,
    units,
    update: (next) => {
      prefs = next;
      savePolarPrefs(prefs);
      invalidate();
    }
  });
  const polarOptions = h(
    'div.route__polar',
    null,
    h('div.field', null, h('label', { for: importId }, L('Importer une polaire (.pol, .csv, .txt)', 'Import a polar (.pol, .csv, .txt)')), importInput, importError),
    h('label.field', { for: effId }, L('Rendement global ', 'Overall efficiency '), effOut, effInput, h('span.muted.small', null, L('Part de la vitesse de la polaire que le bateau atteint vraiment (60 à 110 %). Plus haut : arrivée annoncée plus tôt, donc moins prudent.', 'Share of the polar speed that the boat really reaches (60 to 110%). Higher: an earlier arrival is announced, so less cautious.'))),
    polarPanel.root
  );
  const boatField = h('label.field', { for: profileId }, L('Votre bateau', 'Your boat'), profileSelect, h('span.muted.small', null, L('Les durées en dépendent. Profils génériques : prenez le plus proche du vôtre, ou importez sa polaire.', 'Durations depend on it. Generic profiles: take the closest to yours, or import its polar.')));
  const stepField = h('label.field', { for: stepId }, L('Intervalle des isochrones', 'Interval between isochrones'), stepSelect);
  const calcField = h('div.field', null, h('span', { id: calcLabelId }, L('Calcul de la vitesse', 'Speed calculation')), calcGroup);

  const speedField = h('label.field', { for: speedId }, speedLabel, speedInput, knots);

  /* Points: GPX in and out, and the way over to the measure tool */
  const gpxLink = h('a.btn.route__export', { download: L('kornog-itineraire.gpx', 'kornog-route.gpx'), href: '#', 'data-export': 'gpx' }, icon(ICONS.download), L('Exporter en GPX', 'Export as GPX'));
  const csvLink = h('a.btn.route__export', { download: L('kornog-plan-de-passage.csv', 'kornog-passage-plan.csv'), href: '#', 'data-export': 'csv', hidden: true }, icon(ICONS.download), L('Exporter le plan (CSV)', 'Export the plan (CSV)'));
  const gpxId = uid('route-gpx');
  const gpxInput = h('input', { id: gpxId, type: 'file', accept: '.gpx,application/gpx+xml,application/xml,text/xml', class: 'route__file' });
  const gpxMsg = h('p.small.route__import-note', { role: 'status', hidden: true });
  const toMeasure = h('button.btn', { type: 'button', onclick: () => { handedOn = true; handedOn = convertTo('measure', wp.points); } }, icon(ICONS.ruler), L('Transformer en mesure', 'Turn into a measurement'));
  const io = h('div.route__io', null, h('div.route__io-links', null, gpxLink, csvLink, toMeasure, aisLink), h('div.field', null, h('label', { for: gpxId }, L('Importer un itinéraire ou une trace (GPX)', 'Import a route or a track (GPX)')), gpxInput, gpxMsg));
  gpxInput.addEventListener('change', async () => {
    const file = gpxInput.files?.[0];
    gpxInput.value = '';
    if (!file) return;
    const say = (msg: string, error: boolean, undo?: LatLon[]) => {
      clear(gpxMsg);
      gpxMsg.append(msg);
      if (undo?.length) gpxMsg.append(' ', h('button.btn', { type: 'button', onclick: () => { wp.replace(undo); gpxMsg.hidden = true; ctx.announce(L('Points précédents rétablis.', 'Previous points restored.')); } }, L('Rétablir les points précédents', 'Restore the previous points')));
      gpxMsg.classList.toggle('state--error', error);
      gpxMsg.setAttribute('role', error ? 'alert' : 'status');
      gpxMsg.hidden = false;
      ctx.announce(msg);
    };
    if (file.size > 2_000_000) return say(L('Fichier trop volumineux pour un GPX (2 Mo au plus).', 'File too large for a GPX (2 MB at most).'), true);
    const parsed = parseGpx(await file.text());
    if (!parsed.ok) return say(parsed.error, true);
    const before = wp.points.slice();
    wp.replace(parsed.points);
    const what = parsed.kind === 'rte' ? L('route', 'route') : parsed.kind === 'trk' ? L('trace', 'track') : L('repères', 'waypoints');
    say(L(`GPX importé : ${parsed.points.length} points (${what})${parsed.thinnedFrom ? `, réduits de ${parsed.thinnedFrom} à ${parsed.points.length} pour rester dans la limite de 100 points` : ''}.${parsed.ignored ? ` Seule la première ${parsed.kind === 'rte' ? 'route' : 'trace'} a été importée : ${parsed.ignored} autre${parsed.ignored > 1 ? 's' : ''} ${parsed.ignored > 1 ? 'itinéraires ignorés' : 'itinéraire ignoré'}.` : ''}`, `GPX imported: ${parsed.points.length} points (${what})${parsed.thinnedFrom ? `, reduced from ${parsed.thinnedFrom} to ${parsed.points.length} to stay within the limit of 100 points` : ''}.${parsed.ignored ? ` Only the first ${parsed.kind === 'rte' ? 'route' : 'track'} was imported: ${parsed.ignored} other${parsed.ignored > 1 ? 's' : ''} ignored.` : ''}`), false, before);
    if (ctx.map) {
      const lats = parsed.points.map((p) => p.lat);
      const lons = parsed.points.map((p) => p.lon);
      // The panel lies over the map: fit the route in the part that stays visible.
      const padding = paddingClearOf(ctx.map.getContainer().getBoundingClientRect(), panel.root.isConnected ? panel.root.getBoundingClientRect() : null, innerWidth < 768 ? 40 : 80);
      ctx.map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding, maxZoom: 12, duration: ctx.settings.reducedMotion() ? 0 : 600 });
    }
  });

  /** Keep the export links in step with the points and the plan being shown. */
  function refreshExport() {
    const pts = planExport?.points ?? followed?.points ?? wp.points;
    const names = planExport ? planExport.names : followed?.names;
    gpxLink.hidden = pts.length < 2;
    toMeasure.disabled = wp.points.length < 2;
    if (pts.length >= 2) setDownload(gpxLink, buildGpx({ name: L('Kornog : itinéraire', 'Kornog: route'), points: pts, names, etasMs: planExport?.etasMs }), 'application/gpx+xml');
    if (pts.length >= 2) reportNavRoute(pts, planExport?.coast ?? followed?.status);
    csvLink.hidden = !planExport;
    if (planExport) setDownload(csvLink, buildCsv(planExport.legs, { distUnit: planExport.distUnit, units: units() }), 'text/csv;charset=utf-8');
  }

  const form = h(
    'div.route__form',
    null,
    h('label.field', { for: depId }, L('Départ', 'Departure'), depInput),
    h('div.field', null, h('span', { id: `${depId}-mode` }, L('Mode de déplacement', 'Means of travel')), modeGroup),
    calcField,
    boatField,
    polarOptions,
    stepField,
    speedField,
    roundField,
    capNote,
    computeBtn,
    plannerBox,
    navBtn
  );
  modeGroup.setAttribute('aria-labelledby', `${depId}-mode`);
  modeGroup.removeAttribute('aria-label');

  /** Show the controls that apply to the travel mode and the way the speed is obtained. */
  function syncControls() {
    const boat = mode.id === 'boat';
    calcField.hidden = !boat;
    polarOptions.hidden = !polarMode();
    boatField.hidden = !polarMode();
    stepField.hidden = !isoMode();
    speedField.hidden = polarMode();
    plannerBox.hidden = !polarMode();
    // The optimised route always keeps off the coast
    roundField.hidden = !boat || isoMode();
    computeBtn.lastChild!.textContent = isoMode() ? L('Calculer la route optimisée', 'Calculate the optimised route') : polarMode() ? L('Calculer l’arrivée aux polaires', 'Calculate the arrival from the polars') : L('Afficher la météo du trajet', 'Show the weather along the route');
    renderSummaryLine();
  }

  /** Distance text: nautical miles in boat mode, else km or miles per the user's units. */
  const dstr = (km: number, mi: boolean) => (mode.id === 'boat' ? formatNauticalMiles(km) : formatDistance(km, mi));

  function renderSummaryLine() {
    const mi = imperial(ctx);
    const points = followed?.points ?? wp.points;
    const len = pathLength(points);
    navBtn.disabled = wp.points.length < 2;
    plannerBtn.disabled = wp.points.length < 2;
    reportNavRoute(planExport?.points ?? points, planExport?.coast ?? followed?.status);
    lastBtn.hidden = wp.points.length > 0 || !closedRoute;
    if (wp.points.length < 2) {
      totalLine.textContent = wp.points.length
        ? L(`Il manque ${startFirst ? 'le départ' : 'l’arrivée'} : touchez la carte pour poser ce point, ou « Ajouter le centre de la carte ».`, `${startFirst ? 'The start' : 'The destination'} is missing: tap the map to set it, or “Add the centre of the map”.`)
        : L('Touchez la carte au départ, puis à l’arrivée. Ou cherchez un lieu en haut de l’écran, puis son bouton « Itinéraire ».', 'Tap the map at the start, then at the destination. Or search for a place at the top of the screen, then use its “Route” button.');
      capNote.textContent = L('La météo est relevée à intervalles réguliers le long du trajet, 100 points au plus.', 'The weather is read at regular intervals along the route, at 100 points at most.');
      computeBtn.disabled = true;
      return;
    }
    const step = chooseStep(len);
    const n = samplePolyline(points, step).length;
    totalLine.textContent = isoMode()
      ? L(`Trajet direct : ${formatNauticalMiles(pathLength([wp.points[0], wp.points[wp.points.length - 1]]))} entre le départ et l’arrivée. Durée à calculer selon le vent prévu, pour : ${profilePolar(prefs).label}.`, `Direct route: ${formatNauticalMiles(pathLength([wp.points[0], wp.points[wp.points.length - 1]]))} from start to destination. Duration to be calculated from the forecast wind, for: ${profilePolar(prefs).label}.`)
      : polarMode()
        ? L(`Trajet : ${formatNauticalMiles(len)}. Durée à calculer selon le vent prévu, pour : ${profilePolar(prefs).label}.`, `Route: ${formatNauticalMiles(len)}. Duration to be calculated from the forecast wind, for: ${profilePolar(prefs).label}.`)
        : mode.id === 'boat'
        ? L(`Trajet : ${formatNauticalMiles(len)}, environ ${formatDuration(len / speed)} à ${(speed / KM_PER_NM).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} nœuds.`, `Route: ${formatNauticalMiles(len)}, about ${formatDuration(len / speed)} at ${(speed / KM_PER_NM).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} knots.`)
        : L(`Trajet : ${formatDistance(len, mi)}, environ ${formatDuration(len / speed)} à ${numFmt.format(speed)} km/h.`, `Route: ${formatDistance(len, mi)}, about ${formatDuration(len / speed)} at ${numFmt.format(speed)} km/h.`);
    capNote.textContent = isoMode()
      ? L(`Le routage joint le premier et le dernier point (les étapes intermédiaires ne servent qu’à la route directe de comparaison). Vent relevé sur une grille de ${ROUTING_MAX_LOCATIONS} points au plus, en un seul appel ; ${ROUTING_MAX_NM} NM et 5 jours au plus.`, `The routing joins the first and the last point (the waypoints in between only serve the direct route it is compared with). Wind read on a grid of ${ROUTING_MAX_LOCATIONS} points at most, in a single request; ${ROUTING_MAX_NM} NM and 5 days at most.`)
      : L(`Météo relevée tous les ${dstr(step, mi)} (${n} points ; 100 points au plus).`, `Weather read every ${dstr(step, mi)} (${n} points; 100 points at most).`);
    computeBtn.disabled = false;
  }

  function renderList() {
    keepToolFocus(listHost, () => {
      const mi = imperial(ctx);
      clear(listHost);
      let cum = 0;
      const dists = wp.points.map((p, i) => (i === 0 ? 0 : (cum += pathLength([wp.points[i - 1], p]))));
      listHost.append(waypointList(ctx, wp, (i) => (i === 0 ? [h('span.tool__segment', null, startFirst && wp.points.length === 1 ? L('Arrivée', 'Destination') : L('Départ', 'Start'))] : [h('span.tool__segment', null, L(`à ${dstr(dists[i], mi)}`, `at ${dstr(dists[i], mi)}`))])));
      renderSummaryLine();
      refreshExport();
    });
  }

  function invalidate() {
    abort?.abort();
    abort = null;
    chart?.destroy();
    chart = null;
    wp.setHover(null);
    overlay.clear();
    clear(results);
    shownSweep = null;
    planExport = null;
    renderSummaryLine();
    refreshExport();
  }

  /** One place for the failure states every request shares. */
  function showFailure(e: unknown, ctrl: AbortController, retry: () => void): boolean {
    if (ctrl.signal.aborted || (e as { name?: string })?.name === 'AbortError') return true;
    clear(results);
    if (e instanceof RateLimitedError) {
      ctx.notices.rateLimited(e, retry);
      results.append(h('div.state', null, L('La demande est reportée : la limite de requêtes gratuites est atteinte pour le moment.', 'The request is postponed: the limit of free requests is reached for the moment.')));
      return true;
    }
    results.append(
      h('div.state.state--error', { role: 'alert' }, e instanceof RoutingDataError ? e.message : L('La météo du trajet n’a pas pu être chargée.', 'The weather along the route could not be loaded.'), h('button.btn', { type: 'button', onclick: retry }, icon(ICONS.refresh), L('Réessayer', 'Try again')))
    );
    return true;
  }

  const staleNote = (forecast: { stale: boolean; fetchedAt: number }) => {
    // An old cached forecast must say so before anyone plans a passage on it
    if (forecast.stale) results.append(h('p.tab-stale', { role: 'status' }, icon(ICONS.info), L(`Prévision hors ligne du ${staleFmt.format(forecast.fetchedAt)} : elle peut avoir changé.`, `Offline forecast of ${staleFmt.format(forecast.fetchedAt)}: it may have changed.`)));
  };

  /** Everything to say at the head of the plan; other checks of the route add theirs here. */
  function planWarnings(legs: PlanLeg[], way: { nodes: RouteNode[]; wind: PassageWind }, multiDay: boolean, withCurrent: boolean): PlanWarning[] {
    const met = crossings(way.nodes, way.wind);
    const streams: PlanWarning[] = met.map((c) => ({ text: crossingText(c, multiDay ? dayTimeFmt : timeFmt, units()), danger: c.against || c.windAgainst || c.across || !c.stream }));
    if (met.some((c) => c.stream)) streams.push({ text: withCurrent ? STREAMS_UNDERSTATED : STREAMS_IGNORED });
    const path = legs.length ? [legs[0].from, ...legs.map((l) => l.to)] : [];
    const names = path.map((_, i) => legs[i - 1]?.toName ?? String(i + 1));
    const report = hazardReports.get(keyOf(path)) ?? { hazards: [], unread: true, outside: false };
    const dangers = hazardSentences(report, names).map((text, i) => ({ text, danger: i < new Set(report.hazards.map((z) => z.leg)).size || report.unread || report.outside }));
    return [...dangers, ...streams];
  }

  /** The passage plan of a result: summary, legs, assumptions; choosing a leg shows it on the map and moves the timeline. */
  function planNode(legs: PlanLeg[], calc: 'polar' | 'isochrone', source: { fetchedAt: number; stale: boolean }, coast: { status: CoastStatus; cellKm?: number; clearanceNm?: number }, current: { maxKn: number; endMs: number | null } | null | undefined, way: { nodes: RouteNode[]; wind: PassageWind }): HTMLElement {
    const sail = sailSettings(prefs);
    const summary = summarize(legs, departure, prefs.marginPct);
    const base = profilePolar(prefs);
    const multiDay = new Date(departure).toDateString() !== new Date(summary.etaMs).toDateString();
    const input = { units: units(), calc, profileLabel: base.label, imported: prefs.profile === 'custom', edited: isEdited(prefs), settings: sail, marginPct: prefs.marginPct, stepMin: prefs.stepMin, fetchedAt: source.fetchedAt, stale: source.stale, current, coast };
    const node = renderPlan({
      legs,
      summary,
      assumptions: assumptions(input),
      distUnit: 'NM',
      units: units(),
      boat: base.label,
      multiDay,
      warnings: planWarnings(legs, way, multiDay, !!current),
      onSelect: (leg) => {
        if (!leg) {
          overlay.highlight(null);
          return;
        }
        overlay.highlight(leg.from, leg.to);
        ctx.store.update({ time: new Date(leg.endMs).toISOString() });
        ctx.announce(L(`Tronçon ${leg.index + 1} affiché sur la carte. Arrivée au point ${leg.toName ?? leg.index + 2} ${dayTimeFmt.format(leg.endMs)} ; la frise est placée à cette heure.`, `Leg ${leg.index + 1} shown on the map. Arrival at waypoint ${leg.toName ?? leg.index + 2} ${dayTimeFmt.format(leg.endMs)}; the timeline is set to that time.`));
      }
    });
    // Name the models and runs behind the wind, read at the departure as the place forecast does
    const at = legs[0]?.from;
    const line = node.querySelector<HTMLElement>('[data-key="wind"] dd');
    if (at && line && !source.stale) {
      void modelsAt(ctx, at, Math.floor(departure / 1000), Math.ceil(summary.etaMs / 1000), Intl.DateTimeFormat().resolvedOptions().timeZone).then((models) => {
        const row = assumptions({ ...input, models }).find((r) => r.key === 'wind');
        if (row) line.textContent = row.value;
      });
    }
    return node;
  }

  /** The same route the other way, leaving at the first whole hour after this arrival (margin included). */
  function returnButton(etaMs: number): HTMLElement {
    let leave = (Math.floor(withMargin(departure, etaMs, prefs.marginPct) / HOUR) + 1) * HOUR;
    // For a sailor who only sails by day, the first hour of daylight there (none in polar night)
    const from = wp.points[wp.points.length - 1];
    if (limits().daylightOnly) for (let k = 0; k < 24; k++) if (!isDark(from, leave + k * HOUR)) { leave += k * HOUR; break; }
    return h(
      'div.route__return',
      null,
      h('button.btn', { type: 'button', onclick: () => {
        departure = leave;
        depInput.value = localInputValue(leave);
        wp.replace(wp.points.slice().reverse());
        ctx.announce(L(`Route inversée, départ ${dayTimeFmt.format(leave)}. Calcul du retour.`, `Route reversed, departure ${dayTimeFmt.format(leave)}. Calculating the return.`));
        void compute();
      } }, L('Préparer le retour', 'Prepare the return')),
      h('span.muted.small', null, L(`Même route en sens inverse, départ ${dayTimeFmt.format(leave)}, à changer selon votre escale.`, `Same route the other way, departure ${dayTimeFmt.format(leave)}, to change to suit your stopover.`))
    );
  }

  const coastOf = (f: FollowedRoute) => ({ status: f.status, ...(f.answer?.ok ? { cellKm: f.answer.cellKm, clearanceNm: clearance } : {}) });

  /** The path followed, with a word on the wait while the coast is being checked. */
  async function followedFor(ctrl: AbortController): Promise<FollowedRoute> {
    const wait = h('div.state', { role: 'status' }, L('Vérification du trait de côte…', 'Checking the coastline…'));
    if (mode.id === 'boat' && !followed?.answer) results.append(wait);
    const f = await followedNow();
    wait.remove();
    ctrl.signal.throwIfAborted();
    return f;
  }

  async function compute() {
    if (wp.points.length < 2) return;
    invalidate();
    if (isoMode()) return computeIsochrone();
    if (polarMode()) return computePolar();
    const ctrl = new AbortController();
    abort = ctrl;
    try {
      const route = await followedFor(ctrl);
      const samples = planRoute(route.points, departure, speed);
      results.append(h('div.state', { role: 'status' }, h('div.skeleton.route__skeleton'), L(`Chargement de la météo en ${samples.length} points…`, `Loading the weather at ${samples.length} points…`)));
      const forecast = await fetchRouteForecast(ctx.client, samples, Date.now(), ctrl.signal);
      if (ctrl.signal.aborted) return;
      clear(results);
      staleNote(forecast);
      await renderResults(forecast.rows, route, forecast.stale ? forecast.fetchedAt : null);
    } catch (e) {
      showFailure(e, ctrl, () => void compute());
    }
  }

  /** Level 1: the user's own route, sailed through time at the polar speed for the forecast wind. */
  async function computePolar() {
    const polar = resolvePolar(prefs);
    const eff = prefs.efficiency;
    const sail = sailSettings(prefs);
    const ctrl = new AbortController();
    abort = ctrl;
    ctx.loading.begin('route-polar');
    try {
      const route = await followedFor(ctrl);
      const { points, names } = route;
      const coast = coastOf(route);
      const total = pathLength(points);
      // Fetch far enough for a slow passage; running past the data stops the calculation, it never assumes a wind
      const horizonMs = passageHorizonMs(total);
      const samples = planRoute(points, departure, 4 * KM_PER_NM);
      results.append(h('div.state', { role: 'status' }, h('div.skeleton.route__skeleton'), L(`Chargement du vent en ${samples.length} points…`, `Loading the wind at ${samples.length} points…`)));
      const hourly = await fetchRouteHourly(ctx.client, samples, departure, departure + horizonMs, Date.now(), ctrl.signal);
      if (ctrl.signal.aborted) return;
      const series: (HourlySeries | undefined)[] = hourly.blocks.map((b) => seriesFromBlock(b, KN_PER_MS));
      const wind = alongRouteWind(samples, series);
      const res = timeStepRoute({ points, departureMs: departure, polar, efficiency: eff, settings: sail, wind, windText: (kn) => windText(kn, units()) });
      const way = { nodes: trackNodes(points, res.track), wind };
      await askHazards(res.ok ? points : points.slice(0, res.legs.length + 1));
      if (ctrl.signal.aborted) return;
      clear(results);
      staleNote(hourly);
      const source = { fetchedAt: hourly.fetchedAt, stale: hourly.stale };
      if (!res.ok) {
        results.append(
          h('div.state.state--error', { role: 'alert' }, res.error.message),
          ...(res.legs.length ? [h('h3.route__heading', null, L('Tronçons calculés avant l’arrêt', 'Legs calculated before it stopped')), planNode(legsFromTimeStep(points, res.legs, names), 'polar', source, coast, undefined, way)] : []),
          cautionNode(prefs.profile === 'custom', route.status)
        );
        ctx.announce(res.error.message);
        return;
      }
      const timed: RouteSample[] = samples.map((sm) => ({ ...sm, etaMs: timeAtDistance(res.track, sm.distKm) }));
      // The wind the boat was sailed with, so that table, chart and plan agree
      const rows = rowsFromBlocks(timed, hourly.blocks).map((r) => {
        const w = wind(r, r.etaMs, r.distKm);
        return w ? { ...r, wind: w.twsKn / KN_PER_MS, direction: w.twd } : r;
      });
      const legs = attachGusts(
        legsFromTimeStep(points, res.legs, names),
        rows.map((r) => ({ distKm: r.distKm, gustKn: r.gusts === null ? null : r.gusts * KN_PER_MS }))
      );
      // Judged as « Meilleure heure de départ » judges it, with the same waves, gusts and limits
      const waves = await fetchRouteWaves(ctx.client, samples, departure, departure + horizonMs, Date.now(), ctrl.signal).catch(() => null);
      if (ctrl.signal.aborted) return;
      const gustAt: GustFn = (i, t) => {
        const g = pickHour(hourly.blocks[i], t).gusts;
        return g === null ? null : g * KN_PER_MS;
      };
      const judged = evaluateDeparture({ points, polar, efficiency: eff, settings: sail, wind, windText: (kn) => windText(kn, units()) }, departure, gustAt, samples.map((sm) => sm.distKm), waves?.at);
      const overLimits = judged.ok ? planLimitsText(judge(judged, limits()), limits(), units()) : null;
      planExport = { points: points.slice(), names, etasMs: [departure, ...legs.map((l) => l.endMs)], legs, distUnit: 'NM', coast: route.status };
      refreshExport();
      await renderResults(rows, route, hourly.stale ? hourly.fetchedAt : null, polarExtra(res, polar, eff, total, legs, planNode(legs, 'polar', source, coast, undefined, way), route.status, overLimits, waves !== null));
    } catch (e) {
      showFailure(e, ctrl, () => void compute());
    } finally {
      ctx.loading.end('route-polar');
    }
  }

  /** The departure planner: one forecast request, the route sailed at each whole hour, a score table. */
  async function computeDepartures() {
    if (wp.points.length < 2) return;
    invalidate();
    const polar = resolvePolar(prefs);
    // From the departure chosen, never in the past; the default one is simply the next hour
    const from = Math.max(Date.now(), departure);
    const candidates = departureCandidates(from);
    const period = departure > nextHour ? L(`5 jours à partir du ${dayTimeFmt.format(candidates[0])}`, `5 days from ${dayTimeFmt.format(candidates[0])}`) : undefined;
    const first = candidates[0];
    const last = candidates[candidates.length - 1];
    const ctrl = new AbortController();
    abort = ctrl;
    const bar = h('progress', { max: '100', value: '0', 'aria-label': L('Progression de la comparaison des départs', 'Progress of the comparison of departures') });
    const barText = h('span.muted.small', null, L('Vérification du trait de côte…', 'Checking the coastline…'));
    const cancel = h('button.btn', { type: 'button', onclick: () => {
      ctrl.abort();
      clear(results);
      results.append(h('p.muted', { role: 'status' }, L('Comparaison annulée.', 'Comparison cancelled.')));
      ctx.announce(L('Comparaison des départs annulée.', 'Comparison of departures cancelled.'));
    } }, L('Annuler', 'Cancel'));
    results.append(h('div.state.route__progress', { role: 'status' }, bar, barText, cancel));
    ctx.loading.begin('route-departures');
    try {
      const route = await followedNow();
      if (ctrl.signal.aborted) return;
      const { points } = route;
      // Same horizon rule as the polar calculation: enough for a slow passage from the last departure
      const horizonMs = passageHorizonMs(pathLength(points));
      const samples = planRoute(points, first, 4 * KM_PER_NM);
      barText.textContent = L(`Chargement du vent en ${samples.length} points…`, `Loading the wind at ${samples.length} points…`);
      const hourly = await fetchRouteHourly(ctx.client, samples, first, last + horizonMs, Date.now(), ctrl.signal);
      if (ctrl.signal.aborted) return;
      const series = hourly.blocks.map((b) => seriesFromBlock(b, KN_PER_MS));
      const sampleKm = samples.map((sm) => sm.distKm);
      // Gust at that sample point, at the hour nearest that time (never assumed)
      const gustAt: GustFn = (i, t) => {
        const g = pickHour(hourly.blocks[i], t).gusts;
        return g === null ? null : g * KN_PER_MS;
      };
      barText.textContent = L('Chargement des vagues…', 'Loading the waves…');
      const waves = await fetchRouteWaves(ctx.client, samples, first, last + horizonMs, Date.now(), ctrl.signal);
      if (ctrl.signal.aborted) return;
      barText.textContent = L(`Calcul de ${candidates.length} départs…`, `Calculating ${candidates.length} departures…`);
      const evals = await sweepDepartures(
        { points, polar, efficiency: prefs.efficiency, settings: sailSettings(prefs), wind: alongRouteWind(samples, series), windText: (kn) => windText(kn, units()) },
        candidates,
        gustAt,
        sampleKm,
        {
          isCancelled: () => ctrl.signal.aborted,
          waveAt: waves?.at,
          onProgress: (done, n) => {
            bar.value = Math.round((100 * done) / n);
            barText.textContent = L(`Départ ${done} sur ${n} calculé…`, `Departure ${done} of ${n} calculated…`);
          }
        }
      );
      if (!evals || ctrl.signal.aborted) return;
      clear(results);
      const source = { stale: hourly.stale || (waves?.stale ?? false), fetchedAt: waves?.stale ? Math.min(hourly.fetchedAt, waves.fetchedAt) : hourly.fetchedAt };
      staleNote(source);
      // « Conseillé » speaks of the weather only: what is known against the track goes with it
      const track = mode.id === 'boat' ? trackNote(await askHazards(points).catch(() => null), route.status === 'avoided') : null;
      if (ctrl.signal.aborted) return;
      // Judged only now: the limits may have changed while the dangers were read
      const verdict = judgeDepartures(evals, limits());
      const node = departuresNode(verdict, waves !== null, period, track);
      results.append(node, cautionNode(prefs.profile === 'custom', route.status, false, true));
      shownSweep = { evals, node, wavesKnown: waves !== null, period, track };
      results.scrollIntoView?.({ block: 'nearest' });
      ctx.announce(L(`Comparaison des départs terminée. ${departureLead(verdict, limits(), units(), period, track)}${source.stale ? ` Prévision hors ligne du ${staleFmt.format(source.fetchedAt)}.` : ''}`, `Comparison of departures finished. ${departureLead(verdict, limits(), units(), period, track)}${source.stale ? ` Offline forecast of ${staleFmt.format(source.fetchedAt)}.` : ''}`));
    } catch (e) {
      showFailure(e, ctrl, () => void computeDepartures());
    } finally {
      ctx.loading.end('route-departures');
    }
  }

  /** The departures judged; « Choisir » sets that departure and plans it. */
  function departuresNode(verdict: ReturnType<typeof judgeDepartures>, wavesKnown: boolean, period?: string, track: string | null = null): HTMLElement {
    return renderDepartures({
      ...verdict,
      limits: limits(),
      limitsChosen: ctx.settings.get().windowChosen,
      wavesKnown,
      onEditLimits: limitFields.open,
      units: units(),
      period,
      trackNote: track,
      goesRound: (followed?.added ?? 0) > 0,
      onChoose: (ms) => {
        departure = ms;
        depInput.value = localInputValue(ms);
        ctx.announce(L(`Départ fixé ${dayTimeFmt.format(ms)}. Calcul du plan de passage.`, `Departure set to ${dayTimeFmt.format(ms)}. Calculating the passage plan.`));
        void compute();
      }
    });
  }

  function polarExtra(res: Extract<TimeStepResult, { ok: true }>, polar: Polar, eff: number, totalKm: number, legs: PlanLeg[], plan: HTMLElement, coast: CoastStatus, overLimits: string | null = null, seaJudged = false): RenderExtra {
    const mi = imperial(ctx);
    const hours = (res.etaMs - departure) / HOUR;
    const fixed = departure + (totalKm / speed) * HOUR;
    const tacking = res.legs.filter((l) => l.tackH > 0).length;
    const gybing = res.legs.filter((l) => l.mode === 'gybe').length;
    const lines = [L(`Calcul aux polaires (${polar.label}, rendement ${Math.round(eff * 100)} %) : durée ${formatDuration(hours)}.`, `Calculated from the polars (${polar.label}, efficiency ${Math.round(eff * 100)}%): duration ${formatDuration(hours)}.`), L(`À vitesse fixe de ${knFmt.format(speed / KM_PER_NM)} nœuds, l’arrivée serait ${dayTimeFmt.format(fixed)}.`, `At a fixed speed of ${knFmt.format(speed / KM_PER_NM)} knots, the arrival would be ${dayTimeFmt.format(fixed)}.`)];
    if (tacking > 0) lines.push(L(`${tacking} tronçon${tacking > 1 ? 's' : ''} face au vent, sous l’angle limite de la polaire : calculé en louvoyant au meilleur VMG, la distance réellement parcourue sera plus longue que celle affichée, et les bords eux-mêmes ne sont pas vérifiés contre la côte.`, `${tacking} leg${tacking > 1 ? 's' : ''} into the wind, inside the polar’s no-go angle: calculated by tacking at best VMG. The distance really sailed will be longer than the one shown, and the tacks themselves are not checked against the coast.`));
    if (gybing > 0) lines.push(L(`${gybing} tronçon${gybing > 1 ? 's' : ''} vent arrière : calculé en empannant au meilleur VMG, bords non vérifiés contre la côte.`, `${gybing} leg${gybing > 1 ? 's' : ''} running: calculated by gybing at best VMG, gybes not checked against the coast.`));
    const summary = summarize(legs, departure, 0);
    return {
      lead: L(`${dstr(totalKm, mi)}, arrivée prévue ${dayTimeFmt.format(res.etaMs)}.`, `${dstr(totalKm, mi)}, expected arrival ${dayTimeFmt.format(res.etaMs)}.`),
      lines,
      mix: L(`Allures : ${summary.shares.map((s) => `${s.pct} % ${POINT_OF_SAIL_LABEL[s.pos]}`).join(', ')}.`, `Points of sail: ${summary.shares.map((s) => `${s.pct}% ${POINT_OF_SAIL_LABEL[s.pos]}`).join(', ')}.`),
      maxWind: res.legs.reduce<RenderExtra['maxWind']>((m, l) => (m && m.kn >= l.maxTws.kn ? m : l.maxTws), null),
      nodes: [...(overLimits ? [h('div.state.state--error.route__over', { role: 'alert', 'data-testid': 'route-over-limits' }, overLimits, ' ', limitsButton())] : []), cautionNode(prefs.profile === 'custom', coast, false, seaJudged), plan, returnButton(res.etaMs)],
      etaAtKm: (km) => timeAtDistance(res.track, km)
    };
  }

  /** Level 2: isochrone optimisation between the first and last point, on a coarse wind grid and the land mask. */
  async function computeIsochrone() {
    const polar = resolvePolar(prefs);
    const eff = prefs.efficiency;
    const sail = sailSettings(prefs);
    const start = wp.points[0];
    const end = wp.points[wp.points.length - 1];
    const directKm = pathLength([start, end]);
    const refuse = (msg: string, coast: CoastStatus = 'unchecked') => results.append(h('div.state.state--error', { role: 'alert' }, msg), cautionNode(prefs.profile === 'custom', coast));
    const limit = routingLimitMessage(directKm, departure, Date.now());
    if (limit) return refuse(limit);
    const ctrl = new AbortController();
    abort = ctrl;
    const bar = h('progress', { max: '100', value: '0', 'aria-label': L('Progression du routage', 'Routing progress') });
    const barText = h('span.muted.small', null, L('Vérification du trait de côte…', 'Checking the coastline…'));
    const cancel = h('button.btn', { type: 'button', onclick: () => {
      ctrl.abort();
      clear(results);
      results.append(h('p.muted', { role: 'status' }, L('Calcul annulé.', 'Calculation cancelled.')));
      ctx.announce(L('Calcul du routage annulé.', 'Routing calculation cancelled.'));
    } }, L('Annuler', 'Cancel'));
    results.append(h('div.state.route__progress', { role: 'status' }, bar, barText, cancel));
    ctx.loading.begin('route-isochrone');
    try {
      // The user's own route first (for the comparison), then the first and last point alone, whose mask the search needs
      const route = await followedNow();
      const ends = [start, end];
      const way = await askCoast(ends, true);
      if (ctrl.signal.aborted) return;
      if (way && !way.ok) {
        clear(results);
        return refuse(coastSentences(followedRoute(ends, way, true))[0].replace(L(/ Le tracé direct.*$/, / The direct track.*$/), ''), 'no-way');
      }
      const area = way ? way.path : ends;
      // The wind is needed all along the way round, which may leave the box of the two ends
      const grid = planGrid({ lat: Math.min(...area.map((p) => p.lat)), lon: Math.min(...area.map((p) => p.lon)) }, { lat: Math.max(...area.map((p) => p.lat)), lon: Math.max(...area.map((p) => p.lon)) }, ROUTING_MAX_LOCATIONS);
      const toMs = departure + ROUTING_MAX_DAYS * DAY;
      const request = windGridRequest(grid, departure, toMs, Date.now());
      // The free tier is shared: refuse rather than queue a request that can never fit
      if (!Number.isFinite(ctx.client.budget.waitFor(request.cost))) {
        clear(results);
        return refuse(L('Le quota gratuit de prévisions ne permet pas ce calcul pour le moment : réessayez plus tard.', 'The free forecast quota does not allow this calculation at the moment: try again later.'));
      }
      barText.textContent = L('Chargement du vent sur la zone…', 'Loading the wind over the area…');
      // The current is optional: asked only when the free tier takes it without waiting, and a
      // failed marine request routes without it (fetchCurrentGrid returns null)
      const currentCost = currentGridRequest(grid, departure, toMs, Date.now()).cost;
      const askCurrent = ctx.client.budget.waitFor(request.cost + currentCost) === 0;
      const [wind, fetchedCurrent] = await Promise.all([
        fetchWindGrid(ctx.client, grid, departure, toMs, Date.now(), ctrl.signal),
        askCurrent ? fetchCurrentGrid(ctx.client, grid, departure, toMs, Date.now(), ctrl.signal) : Promise.resolve(null)
      ]);
      if (ctrl.signal.aborted) return;
      // A current forecast that ends before the departure is no current at all
      const fetchedGrid = fetchedCurrent ? new CurrentGrid(fetchedCurrent) : null;
      const usable = fetchedGrid !== null && (fetchedGrid.endMs ?? -Infinity) > departure;
      const currentData = usable ? fetchedCurrent : null;
      const currents = usable ? fetchedGrid : null;
      barText.textContent = L('Calcul des isochrones…', 'Calculating the isochrones…');
      // The route is computed on the mask, then the finest tiles are read along it: land they add means computing again
      let sailed = way;
      let coast: CoastStatus = way ? 'partial' : 'unchecked';
      let close: string[] = [];
      let result: Awaited<ReturnType<typeof runIsochrone>>;
      for (let round = 1; ; round++) {
        const land = sailed?.ok ? await router.mask() : null;
        if (sailed?.ok && !land) throw new DOMException('Mask replaced', 'AbortError');
        const [from, to] = sailed?.ok ? [sailed.path[0], sailed.path[sailed.path.length - 1]] : ends;
        result = await runIsochrone(
          { start: { lat: from.lat, lon: from.lon }, end: { lat: to.lat, lon: to.lon }, departureMs: departure, polar, efficiency: eff, settings: sail, stepMs: prefs.stepMin * 60_000, maxMs: ROUTING_MAX_DAYS * DAY, grid: wind.data, current: currentData, land },
          {
            signal: ctrl.signal,
            onProgress: (p) => {
              bar.value = Math.round(100 * Math.min(1, Math.max(0, 1 - p.remainingKm / p.totalKm)));
              barText.textContent = L(`Isochrone ${p.step} : ${formatNauticalMiles(p.remainingKm)} restants`, `Isochrone ${p.step}: ${formatNauticalMiles(p.remainingKm)} to go`);
            }
          }
        );
        if (!result.ok || !land) break;
        barText.textContent = L('Contrôle du trait de côte le long de la route…', 'Checking the coastline along the route…');
        const seen = await router.check(result.path);
        if (ctrl.signal.aborted) return;
        if (seen && !seen.changed) {
          close = clearanceSentences(seen.reduced, clearance, pathLength(result.path));
          coast = seen.checked ? 'avoided' : 'partial';
          break;
        }
        const next = seen && round < ISOCHRONE_ROUNDS ? await router.again() : null;
        if (!next?.ok) {
          clear(results);
          return refuse(L('La route optimisée touche encore la terre aux détails les plus fins de la carte : elle n’est pas proposée. Utilisez le calcul « Polaires », qui contourne la côte.', 'The optimised route still touches land at the finest detail of the map: it is not offered. Use the “Polars” calculation, which goes round the coast.'), 'no-way');
        }
        // The new way was sought with the same marks, some of them unread
        sailed = { ...next, marksUnread: sailed?.ok && sailed.marksUnread };
      }
      if (result.ok) await askHazards(result.path);
      if (ctrl.signal.aborted) return;
      const coastInfo = { status: coast, ...(sailed?.ok ? { cellKm: sailed.cellKm, clearanceNm: clearance } : {}) };
      clear(results);
      staleNote(wind);
      if (!result.ok) {
        results.append(h('div.state.state--error', { role: 'alert' }, result.error.message), cautionNode(prefs.profile === 'custom', coast));
        ctx.announce(result.error.message);
        return;
      }
      const field = new WindGrid(wind.data);
      const direct = timeStepRoute({ points: route.points, departureMs: departure, polar, efficiency: eff, settings: sail, wind: (p, t) => field.at(p, t), windText: (kn) => windText(kn, units()), current: currents ? (p, t) => currents.at(p, t) : undefined });
      overlay.set(result.path, result.isochroneLines, result.path[0]);
      const snaps = sailed?.ok ? coastSentences(followedRoute(ends, { ...sailed, reduced: [], path: [sailed.path[0], sailed.path[sailed.path.length - 1]] }, true)) : [];
      renderIsochroneResults(result, direct, route, field, { ...coastInfo, notes: [...snaps, ...close] }, polar, eff, { fetchedAt: wind.fetchedAt, stale: wind.stale }, currents ? { maxKn: result.maxCurrentKn, endMs: currents.endMs } : null);
    } catch (e) {
      showFailure(e, ctrl, () => void compute());
    } finally {
      ctx.loading.end('route-isochrone');
    }
  }

  function renderIsochroneResults(res: Extract<Awaited<ReturnType<typeof runIsochrone>>, { ok: true }>, direct: TimeStepResult, route: FollowedRoute, field: WindGrid, coast: { status: CoastStatus; cellKm?: number; clearanceNm?: number; notes: string[] }, polar: Polar, eff: number, source: { fetchedAt: number; stale: boolean }, current: { maxKn: number; endMs: number | null } | null) {
    const mi = imperial(ctx);
    const optH = (res.etaMs - departure) / HOUR;
    const parts: string[] = [L(`Route optimisée aux polaires (${polar.label}, rendement ${Math.round(eff * 100)} %) : arrivée prévue ${dayTimeFmt.format(res.etaMs)}, durée ${formatDuration(optH)}, ${formatNauticalMiles(res.distKm)} parcourus.`, `Route optimised from the polars (${polar.label}, efficiency ${Math.round(eff * 100)}%): expected arrival ${dayTimeFmt.format(res.etaMs)}, duration ${formatDuration(optH)}, ${formatNauticalMiles(res.distKm)} sailed.`)];
    parts.push(L(`${res.tacks} virement${res.tacks > 1 ? 's' : ''} de bord, ${res.gybes} empannage${res.gybes > 1 ? 's' : ''}.`, `${res.tacks} tack${res.tacks === 1 ? '' : 's'}, ${res.gybes} gybe${res.gybes === 1 ? '' : 's'}.`));
    parts.push(currentSentence(current, res.etaMs));
    if (direct.ok) {
      const dirH = (direct.etaMs - departure) / HOUR;
      const gain = Math.round((dirH - optH) * 60);
      parts.push(L(`Route ${route.added ? 'par vos étapes, déviée pour contourner la côte' : 'directe par vos étapes'}${route.status === 'avoided' || route.status === 'partial' ? '' : ' (côte non évitée)'}, mêmes polaires et mêmes vents : arrivée ${dayTimeFmt.format(direct.etaMs)}, durée ${formatDuration(dirH)}${direct.totalKm ? `, ${formatNauticalMiles(direct.totalKm)}` : ''}.`, `${route.added ? 'Route through your waypoints, taken round the coast' : 'Direct route through your waypoints'}${route.status === 'avoided' || route.status === 'partial' ? '' : ' (coast not avoided)'}, same polars and same winds: arrival ${dayTimeFmt.format(direct.etaMs)}, duration ${formatDuration(dirH)}${direct.totalKm ? `, ${formatNauticalMiles(direct.totalKm)}` : ''}.`));
      parts.push(gain > 5 ? L(`L’optimisation gagne ${formatDuration(gain / 60)}.`, `The optimisation gains ${formatDuration(gain / 60)}.`) : gain >= -5 ? L('La route directe est déjà quasi optimale ici (écart inférieur à 5 min, dans la marge du calcul).', 'The direct route is already close to the best here (less than 5 min apart, within the margin of the calculation).') : L(`La route directe est plus rapide de ${formatDuration(-gain / 60)} : le calcul par pas de ${prefs.stepMin < 60 ? `${prefs.stepMin} min` : `${prefs.stepMin / 60} h`} est approché, utilisez plutôt la route directe.`, `The direct route is faster by ${formatDuration(-gain / 60)}: the calculation in steps of ${prefs.stepMin < 60 ? `${prefs.stepMin} min` : `${prefs.stepMin / 60} h`} is approximate, use the direct route instead.`));
    } else parts.push(L(`Route directe de comparaison non calculable : ${direct.error.message}`, `The direct route could not be calculated for comparison: ${direct.error.message}`));
    parts.push(L(`Sur la carte : tirets épais = route optimisée ; traits gris fins = isochrones (positions atteignables toutes les ${prefs.stepMin < 60 ? `${prefs.stepMin} min` : `${prefs.stepMin / 60} h`}) ; ${route.added ? 'trait fin = route par vos étapes, côte contournée' : 'tirets fins = route directe'}.`, `On the map: thick dashes = optimised route; thin grey lines = isochrones (positions within reach every ${prefs.stepMin < 60 ? `${prefs.stepMin} min` : `${prefs.stepMin / 60} h`}); ${route.added ? 'thin line = route through your waypoints, round the coast' : 'thin dashes = direct route'}.`));
    if (res.path.length > 2 && wp.points.length > 2) parts.push(L('Les étapes intermédiaires ne sont pas imposées à la route optimisée.', 'The optimised route does not have to pass through the waypoints in between.'));
    parts.push(...coast.notes);
    if (res.path.some((p) => p.mode)) parts.push(L('Dans les passages resserrés face au vent ou vent arrière, la durée compte les bords à tirer mais le tracé reste au milieu : ces bords ne sont pas vérifiés contre la côte.', 'In narrow passages into the wind or running, the duration counts the tacks or gybes needed but the track stays in the middle: they are not checked against the coast.'));
    const names = optimisedNames(res.path.length, wp.points.length);
    const legs = attachField(legsFromIsochrone(res.path, sailSettings(prefs), names), (p, t) => field.at(p, t), (p, t) => field.gustAt(p, t));
    planExport = { points: res.path.map((p) => ({ lat: p.lat, lon: p.lon })), names, etasMs: res.path.map((p) => p.tMs), legs, distUnit: 'NM', coast: coast.status };
    refreshExport();
    results.append(
      h('h3.route__heading', null, L('Routage optimisé', 'Optimised routing')),
      cautionNode(prefs.profile === 'custom', coast.status, current !== null),
      planNode(legs, 'isochrone', source, coast, current, { nodes: res.path, wind: (p, t) => field.at(p, t) }),
      returnButton(res.etaMs),
      notesList(parts.slice(1)),
      h('p.muted.small', null, L(`Distance directe ${dstr(pathLength([wp.points[0], wp.points[wp.points.length - 1]]), mi)}. La météo détaillée (pluie, températures) s’obtient avec le calcul « Polaires ».`, `Direct distance ${dstr(pathLength([wp.points[0], wp.points[wp.points.length - 1]]), mi)}. For the detailed weather (rain, temperatures), use the “Polars” calculation.`))
    );
    results.scrollIntoView?.({ block: 'nearest' });
    ctx.announce(L(`Routage optimisé terminé. ${parts.slice(0, 4).join(' ')}${source.stale ? ` Prévision hors ligne du ${staleFmt.format(source.fetchedAt)}.` : ''}`, `Optimised routing finished. ${parts.slice(0, 4).join(' ')}${source.stale ? ` Offline forecast of ${staleFmt.format(source.fetchedAt)}.` : ''}`));
  }

  /** Notes as a list: easier to scan than one paragraph. */
  const notesList = (items: string[]) => h('ul.route__notes', null, ...items.map((t) => h('li', null, t)));

  async function renderResults(rows: RouteRow[], route: FollowedRoute, staleSince: number | null = null, extra?: RenderExtra) {
    const units = ctx.settings.get().units;
    const say = (kn: number) => windText(kn, units);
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
    const parts: string[] = [extra?.lead ?? L(`${dstr(last.distKm, mi)}, arrivée prévue ${dayTimeFmt.format(last.etaMs)}.`, `${dstr(last.distKm, mi)}, expected arrival ${dayTimeFmt.format(last.etaMs)}.`), ...(extra?.lines ?? [])];
    const strongest = extra?.maxWind ?? (windMax ? { kn: windMax.wind! * KN_PER_MS, distKm: windMax.distKm, tMs: windMax.etaMs } : null);
    // With a passage plan its header says it
    if (!extra && boat) parts.push(lightSentence(passageLight(rows.map((r) => ({ lat: r.lat, lon: r.lon, tMs: r.etaMs }))), timeFmt));
    if (!extra && boat) {
      const near: PassageWind = (_p, _t, km) => {
        const r = rows.reduce((a, b) => (Math.abs(b.distKm - km) < Math.abs(a.distKm - km) ? b : a));
        return r.wind === null || r.direction === null ? null : { twsKn: r.wind * KN_PER_MS, twd: r.direction };
      };
      const met = crossings(rows.map((r) => ({ lat: r.lat, lon: r.lon, tMs: r.etaMs, distKm: r.distKm })), near);
      parts.push(...met.map((c) => crossingText(c, multiDay ? dayTimeFmt : timeFmt, units)), ...(met.some((c) => c.stream) ? [STREAMS_IGNORED] : []));
    }
    if (strongest) parts.push(L(`Vent le plus fort ${say(strongest.kn)} vers ${dstr(strongest.distKm, mi)} (${fmtTime(strongest.tMs)})${gustMax?.gusts != null ? `, rafales jusqu’à ${formatValue(gustMax.gusts, 'speed', units)}` : ''}.`, `Strongest wind ${say(strongest.kn)} around ${dstr(strongest.distKm, mi)} (${fmtTime(strongest.tMs)})${gustMax?.gusts != null ? `, gusts up to ${formatValue(gustMax.gusts, 'speed', units)}` : ''}.`));
    if (have.length) parts.push(rainSentence(rainMax?.precipitation ?? null, rainMax ? L(`Précipitations les plus fortes ${formatValue(rainMax.precipitation, 'precipitation', units, true)} vers ${dstr(rainMax.distKm, mi)}.`, `Heaviest precipitation ${formatValue(rainMax.precipitation, 'precipitation', units, true)} around ${dstr(rainMax.distKm, mi)}.`) : ''));
    if (temps.length) parts.push(temperatureSentence(Math.min(...temps), Math.max(...temps), (v) => formatValue(v, 'temperature', units)));
    if (missing > 0) parts.push(L(`Pas de prévision pour ${missing} point${missing > 1 ? 's' : ''} : l’heure de passage sort de la période couverte (16 jours au plus).`, `No forecast for ${missing} point${missing > 1 ? 's' : ''}: the time you pass is outside the period covered (16 days at most).`));
    /* Sailing: wind angle on the heading of each leg */
    const sailing = mode.id === 'boat';
    const sail = rows.map((r) => {
      if (!sailing || r.direction === null || r.heading === undefined) return null;
      const twa = trueWindAngle(r.heading, r.direction);
      return { twa, pos: pointOfSail(twa) };
    });
    if (extra) parts.push(extra.mix);
    else if (sailing) {
      const known = sail.filter((x): x is NonNullable<typeof x> => x !== null);
      if (known.length) {
        const share = (p: PointOfSail) => Math.round((100 * known.filter((x) => x.pos === p).length) / known.length);
        const order: PointOfSail[] = ['debout', 'pres', 'travers', 'largue', 'arriere'];
        const mix = order.filter((p) => share(p) > 0).map((p) => L(`${share(p)} % ${POINT_OF_SAIL_LABEL[p]}`, `${share(p)}% ${POINT_OF_SAIL_LABEL[p]}`));
        parts.push(L(`Allures : ${mix.join(', ')}.`, `Points of sail: ${mix.join(', ')}.`));
        if (share('debout') > 0) parts.push(L('Des passages face au vent demanderont de tirer des bords : la distance réelle sera plus longue.', 'Some stretches into the wind will need tacking: the real distance will be longer.'));
      }
    }
    // With a passage plan the caution above it already says what the coast check is worth
    if (boat) parts.push(...coastSentences(route), ...(extra ? [] : [`${COAST_CAUTION[route.status][0].toUpperCase()}${COAST_CAUTION[route.status].slice(1)}.`]));
    parts.push(L('La carte montre l’heure choisie dans la frise, pas l’heure de passage.', 'The map shows the time chosen on the timeline, not the time you pass.'));
    // With a passage plan the header already says distance, ETA, duration and the mix of points of sail
    const summary = extra ? notesList(parts.slice(1).filter((t) => !t.startsWith(L('Allures :', 'Points of sail:')))) : h('p.route__summary', null, parts.join(' '));

    /* Data table */
    const tableId = uid('route-table');
    const table = h(
      'table.data-table',
      { id: tableId, hidden: true },
      h('caption.sr-only', null, L('Météo le long du trajet', 'Weather along the route')),
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', { scope: 'col' }, `Distance (${distUnit})`),
          h('th', { scope: 'col' }, L('Passage', 'Time')),
          h('th', { scope: 'col' }, L('Vent', 'Wind')),
          h('th', { scope: 'col' }, L('Rafales', 'Gusts')),
          h('th', { scope: 'col' }, 'Direction'),
          sailing ? h('th', { scope: 'col' }, L('Allure', 'Point of sail')) : null,
          h('th', { scope: 'col' }, L('Précipitations', 'Precipitation')),
          h('th', { scope: 'col' }, L('Température', 'Temperature'))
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
    const tableBtn = h('button.btn', { type: 'button', 'aria-expanded': 'false', 'aria-controls': tableId }, L('Voir le tableau', 'Show the table'));
    tableBtn.addEventListener('click', () => {
      const open = table.hidden;
      table.hidden = !open;
      tableBtn.setAttribute('aria-expanded', String(open));
      tableBtn.textContent = open ? L('Masquer le tableau', 'Hide the table') : L('Voir le tableau', 'Show the table');
    });

    const chartHost = h('div.route__chart', { role: 'img', 'aria-label': L(`Graphique du vent, des rafales, des précipitations et de la température le long du trajet. ${parts.join(' ')}`, `Chart of wind, gusts, precipitation and temperature along the route. ${parts.join(' ')}`) });
    results.append(h('h3.route__heading', null, extra ? L('Plan de passage', 'Passage plan') : L('Météo le long du trajet', 'Weather along the route')), ...(extra?.nodes ?? []), summary, ...(extra ? [] : [returnButton(last.etaMs)]), ...(extra ? [h('h4.route__subheading', null, L('Météo le long du trajet', 'Weather along the route'))] : []), chartHost, tableBtn, h('div.route__table', null, table));

    /* Chart (loaded on demand) */
    try {
      const uPlot = await loadUPlot();
      if (!chartHost.isConnected) return;
      const speedU = unitLabel('speed', units);
      const precipU = unitLabel('precipitation', units, true);
      const tempU = unitLabel('temperature', units);
      const axis = token('--color-chart-axis', '--color-text');
      const grid = token('--color-chart-grid', '--color-text');
      const font = `12px ${getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() || 'sans-serif'}`;
      const data: uPlotType.AlignedData = [
        rows.map((r) => dist(r.distKm)),
        rows.map((r) => conv(r.wind, 'speed')),
        rows.map((r) => conv(r.gusts, 'speed')),
        rows.map((r) => conv(r.precipitation, 'precipitation')),
        rows.map((r) => conv(r.temperature, 'temperature'))
      ];
      const etaAt = (d: number) => (extra?.etaAtKm ? extra.etaAtKm(d * kmPerUnit) : departure + ((d * kmPerUnit) / speed) * HOUR);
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
            { label: L(`Vent (${speedU})`, `Wind (${speedU})`), scale: 'speed', stroke: token('--series-wind', '--color-text'), width: 2, value: (_u, v) => (v == null ? '—' : numFmt.format(v)) },
            { label: L(`Rafales (${speedU})`, `Gusts (${speedU})`), scale: 'speed', stroke: token('--series-gust', '--color-text'), width: 1.5, dash: [5, 4], value: (_u, v) => (v == null ? '—' : numFmt.format(v)) },
            { label: L(`Précipitations (${precipU})`, `Precipitation (${precipU})`), scale: 'precip', stroke: token('--series-precip', '--color-text'), fill: token('--series-band', '--color-text'), paths: uPlot.paths.bars!({ size: [0.7, 24] }), value: (_u, v) => (v == null ? '—' : v.toLocaleString(LOCALE, { maximumFractionDigits: 1 })) },
            { label: L(`Température (${tempU})`, `Temperature (${tempU})`), scale: 'temp', stroke: token('--series-temp', '--color-text'), width: 2, value: (_u, v) => (v == null ? '—' : numFmt.format(v)) }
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
      chartHost.replaceWith(h('p.state.small', null, L('Le graphique n’a pas pu être affiché ; le tableau reste disponible.', 'The chart could not be shown; the table is still available.')));
    }
    results.scrollIntoView?.({ block: 'nearest' });
    ctx.announce(L(`Météo du trajet chargée${staleSince === null ? '' : `, hors ligne, du ${staleFmt.format(staleSince)}`}. ${parts.join(' ')}`, `Weather along the route loaded${staleSince === null ? '' : `, offline, from ${staleFmt.format(staleSince)}`}. ${parts.join(' ')}`));
  }

  // "Itinéraire vers ce lieu" without a known start: the destination is placed, the first tap is the start
  let startFirst = takeStartFirst();
  /** Keep the start for « Itinéraire vers ce lieu », which reopens this tool. */
  const laid = () => {
    holdRouteStart(startFirst ? [] : wp.points);
    if (!startFirst) rememberRouteStart(wp.points[0]);
  };
  wp = new Waypoints(ctx.map, 'route', () => {
    if (startFirst && wp.points.length >= 2) {
      wp.points = [wp.points[wp.points.length - 1], ...wp.points.slice(0, -1)];
      wp.render();
      startFirst = false;
    }
    laid();
    renderList();
    refreshCoast();
    invalidate();
  });
  const handed = initial ?? takeHandoff('route');
  if (handed?.length) {
    wp.points = handed;
    wp.render();
    laid();
  }
  let speedUnit = units().speed;
  const besideLimits = () => JSON.stringify({ ...ctx.settings.get(), window: null, windowChosen: null });
  let others = besideLimits();
  const unsubscribeSettings = ctx.settings.subscribe(() => {
    limitFields.sync();
    // The limits do not change what was computed, only how it is judged
    if (besideLimits() === others) return judgeAgain();
    others = besideLimits();
    if (units().speed !== speedUnit) {
      speedUnit = units().speed;
      polarPanel.refresh();
    }
    renderList();
    invalidate();
  });
  clear(host);
  showKnots();
  panel.body.append(totalLine, lastBtn, coastBox, listHost, io, form, results);
  host.append(panel.root);
  syncControls();
  renderList();
  refreshCoast();
  ctx.announce(startFirst ? L('Météo sur un trajet : le lieu est l’arrivée. Touchez la carte pour poser le départ.', 'Weather along a route: the place is the destination. Tap the map to set the start.') : handed?.length === 1 ? L('Météo sur un trajet : le lieu est le départ. Touchez la carte ou cherchez un lieu pour poser l’arrivée.', 'Weather along a route: the place is the start. Tap the map or search for a place to set the destination.') : handed?.length ? L(`Météo sur un trajet : ${handed.length} points repris.`, `Weather along a route: ${handed.length} points carried over.`) : L('Météo sur un trajet : touchez la carte pour poser les étapes.', 'Weather along a route: tap the map to set the waypoints.'));
  return stop;
}
