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
import { API, buildUrl, CEILINGS, estimateCost, RateLimitedError, type PointClient } from '../data/point-client';
import { compass, convert, formatValue, KN_PER_MS, unitLabel } from '../data/units';
import { advancedFold } from '../ui/advanced';
import { clear, h, icon, token, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { POINT_OF_SAIL_LABEL, pointOfSail, trueWindAngle, type PointOfSail } from '../panels/sailing';
import { boundsOf, formatDistance, formatNauticalMiles, haversine, KM_PER_MILE, KM_PER_NM, pathLength, samplePolyline, type LatLon, type PathSample } from './geo';
import { claimTool, convertTo, imperial, keepToolFocus, toolPanel, waypointList, Waypoints } from './measure';
import { requestNavigation, setNavRoute } from './nav';
import { markDoubt } from './nav-eta';
import { markTurns, type NavPoint } from './nav-math';
import { loadSession, navHours, type NavPlan, type RouteTrip } from './nav-session';
import { sunEvents } from '../panels/day-summary';
import { arrivalLocal, dayHm as dayTimeFmt, dayMonth, hm as timeFmt, inputValue, readInput, recallZone, rememberZone, routeZone, sameDay, setRouteZone, stamp as staleFmt, zoneSentence } from './route-time';
import { windText } from './route-wind';
import { defaultRoutePrefs, routeChanges } from './route-advanced';
import { createLimitFields } from './route-limits';
import { guardSlider } from './route-slider';
import { renderPlan, type PlanWarning } from './plan-view';
import { DEFAULT_CLEARANCE_NM, CLEARANCES_NM, clearanceParts, COAST_CAUTION, coastParts, coastSentences, followedRoute, loadClearance, loadGoRound, optimisedNames, saveClearance, saveGoRound, type CoastStatus, type FollowedRoute } from './route-coast';
import { hazardSentences, readRouteHazards, type HazardReport } from './route-hazards';
import { createPolarPanel } from './polar-view';
import { holdRouteStart, rememberRouteStart, takeHandedDeparture, takeHandoff, takeStartFirst } from './waypoint-ops';
import { Favourites } from './favourites';
import { createRouteFields, type Slot } from './route-fields';
import { createChoices, noGain, type Choice } from './route-choices';
import { createSavedList } from './route-saved';
import { loadDraft, pointLabel, recentPlaces, routeTitle, saveDraft, SavedRoutes } from './route-store';
import { locationAllowed } from './place-search';
import { nameOfPoint } from './point-name';
import { createFutures, type FuturesView } from './futures-view';
import type { RouteChoice, RouteLink, RoutePoint } from '../state/route-link';
import { HomePort } from '../state/home';
import { encodeState } from '../state/url';
import { SNAP_FRACTIONS, type Snap } from '../ui/sheet';
import { boatButton } from './boat-picker';
import { boatToken, createSenderNote } from './route-boat';
import { adjustPolar, boatChosen, clampEfficiency, isEdited, loadPolarPrefs, MAX_EFFICIENCY, MIN_EFFICIENCY, polarOrigin, profilePolar, resolvePolar, sailSettings, sailSpeed, savePolarPrefs, STEP_CHOICES_MIN, withMargin, type CalcMode, type Polar, type PolarOrigin } from './polars';
import { RoutingOverlay } from './routing/overlay';
import { assumptions, attachField, attachGusts, buildCsv, buildGpx, legsFromIsochrone, legsFromTimeStep, parseGpx, summarize, type PlanLeg } from './routing/plan';
import { findTileSource, maskBox, WIDEST } from './routing/land-tiles';
import { warningMarks, type PlacedMark } from './routing/keep-out';
import { markStore } from '../layers/marks/store';
import { runIsochrone } from './routing/runner';
import { WaterRouter, type WaterAnswer } from './routing/water-router';
import { timeAtDistance, timeStepRoute, type TimeStepResult } from './routing/timestep';
import { alongRouteGust, alongRouteWind, gridAround, seriesFromBlock, WindGrid, type HourlySeries } from './routing/wind';
import { CurrentGrid, currentGridRequest, fetchCurrentGrid, type CurrentFn } from './routing/current';
import { fetchWindGrid, routingDays, routingLimitMessage, routingLocations, windGridRequest, ROUTING_MAX_NM, ROUTING_SHORT_NM, RoutingDataError } from './routing/windfield';
import { departureCandidates, departureLimits, evaluateDeparture, evaluatePlan, judge, judgeDepartures, passageHorizonMs, sweepDepartures, takeOlderLimit, type DepartureEval, type DepartureOk, type GustFn, type JudgedOk } from './routing/departures';
import { isDark, legNodes, lightSentence, passageLight } from './routing/daylight';
import { arrivalDoubt, lightInDoubt, WITHOUT_STREAM, type ArrivalDoubt } from './arrival';
import { portEnds } from './port-access-view';
import { crossings, crossingText, STREAMS_IGNORED, STREAMS_SOURCE, STREAMS_UNDERSTATED, trackNodes, unknownStreams, type PassageWind, type RouteNode } from './routing/passages';
import { fetchRouteWaves } from './routing/waves';
import { isOcean, type OceanStage } from './routing/ocean';
import { OCEAN_PASSAGES } from './routing/ocean-passages';
import { FORECAST_MS, oceanEstimate, oceanPace, oceanSamples, reachKm, sailOcean, SURE_MS } from './ocean-plan';
import { aboutText, betweenText, durationText, renderOcean, type OceanTold } from './ocean-view';
import { createArriveBefore, latestText, suggestedArrival } from './arrive-before';
import { driftOf, gateText, passageOf, renderGates } from './gates-view';
import { openBoard, type BoardInput } from './board-view';
import { createRouteReady, noting } from './route-ready';
import { routeBox, routeKey, type Answer } from '../offline/route-pack';
import { loadBoat } from './boat-id';
import type { ShoreLeg } from './board-data';
import { openShore } from './shore-view';
import { gateCrossings, gateMissed, gatesOn } from './routing/gates';
import { passHours, steadySail } from './routing/pass-hours';
import { fittingDeparture, latestDeparture, MIN_MARGIN_PCT, type Sail } from './routing/timing';
import { BREACH_WORDS, calmText, departureLead, limitsText, planLimitsText, renderDepartures, trackNote } from './departure-view';
import { keepInSight, type Sight } from '../map/keep-in-sight';
import type { Padding } from '../map/fit-padding';
import '../styles/route-board.css';
import '../styles/route-coast.css';
import '../styles/route-tool.css';
import '../styles/route-ocean.css';

/** Most forecast locations sampled along one route. */
export const MAX_SAMPLES = 100;
/** Locations per forecast request. */
const CHUNK = MAX_SAMPLES;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const MAX_FORECAST_DAYS = 16;
const MAX_PAST_DAYS = 92;
/** The way round is looked for this long after the last change of the points. */
const COAST_DEBOUNCE_MS = 500;
/** The result is computed this long after the last change: after the coast has been asked about. */
const COMPUTE_DEBOUNCE_MS = 600;
/** Names are waited for this long before the plan is written without them. */
const NAMES_WAIT_MS = 800;
/** Share of the hourly free quota kept for what the sailor asks for himself. */
const AUTO_QUOTA_SHARE = 0.5;
/** Days compared by « Meilleur départ ». */
const SWEEP_CHOICES = [1, 3, 5] as const;
type SweepDays = (typeof SWEEP_CHOICES)[number];
const SWEEP_KEY = 'kornog.route.days';
/** Past this, the coast is reported unchecked rather than waited for. */
const COAST_TIMEOUT_MS = 30_000;
/** From this length on, NM, a route the hourly calculation cannot finish is told as a crossing. */
const LONG_NM = 300;
/** A result that ends later than this from now is told with what its forecast is worth. */
const LONG_MS = 2 * 24 * 3_600_000;
/** The files of marks are small and usually stored: past this, the way round is looked for without them, and says so. */
const MARKS_TIMEOUT_MS = 6_000;
/** Times the optimised route is recomputed when finer tiles show land on it. */
const ISOCHRONE_ROUNDS = 3;
/** Most a wave request along a route can cost, in calls of the free tier. */
const WAVES_COST = 24;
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

/**
 * Forecast for every sample: one multi-location request per chunk, its cost (one weighted call
 * per location at least) reserved by the client's budget before it is sent.
 */
export interface RouteForecast {
  rows: RouteRow[];
  zones: RouteZones;
  /** True when any chunk came from an old cached copy (network or quota failure). */
  stale: boolean;
  /** When the oldest chunk was fetched, ms since epoch. */
  fetchedAt: number;
}

/** Time zones of the first and the last place; null when the answer does not tell. */
export interface RouteZones {
  start: string | null;
  end: string | null;
}
interface Told {
  hourly?: HourlyBlock;
  timezone?: string;
}

/** `kept`: a copy, perhaps from before the zone was asked, when every place answered « GMT ». */
export function zonesOf(told: readonly Told[], kept: boolean): RouteZones {
  const zone = (t: Told | undefined) => (t?.timezone && !(kept && t.timezone === 'GMT') ? t.timezone : null);
  return { start: zone(told[0]), end: zone(told[told.length - 1]) };
}

export interface RouteHourly {
  /** One hourly block per location (undefined when the API returned none for it). */
  blocks: (HourlyBlock | undefined)[];
  zones: RouteZones;
  stale: boolean;
  fetchedAt: number;
}

/**
 * Full hourly series for each location over [fromMs, toMs]: one multi-location request per chunk,
 * its cost reserved by the client's budget before it is sent.
 */
export async function fetchRouteHourly(client: PointClient, locations: LatLon[], fromMs: number, toMs: number, nowMs: number, signal?: AbortSignal): Promise<RouteHourly> {
  if (locations.length === 0) return { blocks: [], zones: { start: null, end: null }, stale: false, fetchedAt: nowMs };
  let stale = false;
  let fetchedAt = Infinity;
  // The days asked are those of each place, whose midnight may be any hour of ours: enough of them for all
  const hour = Math.floor(nowMs / HOUR);
  const pastDays = Math.min(MAX_PAST_DAYS, Math.max(0, Math.ceil((hour - Math.floor(Math.min(fromMs, toMs) / HOUR)) / 24)));
  const forecastDays = Math.min(MAX_FORECAST_DAYS, Math.max(1, Math.ceil((Math.ceil(Math.max(fromMs, toMs) / HOUR) - hour) / 24) + 1));
  const told: Told[] = [];
  const blocks: (HourlyBlock | undefined)[] = [];
  for (let start = 0; start < locations.length; start += CHUNK) {
    const chunk = locations.slice(start, start + CHUNK);
    const url = buildUrl(API.forecast, {
      latitude: chunk.map((s) => s.lat.toFixed(4)),
      longitude: chunk.map((s) => s.lon.toFixed(4)),
      hourly: [...HOURLY],
      wind_speed_unit: 'ms',
      timeformat: 'unixtime',
      timezone: 'auto',
      forecast_days: forecastDays,
      past_days: pastDays > 0 ? pastDays : undefined
    });
    const cost = estimateCost({ locations: chunk.length, variables: HOURLY.length, days: forecastDays + pastDays });
    const res = await client.get<Told | Told[]>(url, { cost, signal });
    stale ||= res.stale;
    fetchedAt = Math.min(fetchedAt, res.fetchedAt);
    const list = Array.isArray(res.data) ? res.data : [res.data];
    chunk.forEach((_, i) => blocks.push(list[i]?.hourly));
    told.push(...list);
  }
  return { blocks, zones: zonesOf(told, stale), stale, fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : nowMs };
}

/** Rows for each sample: the forecast hour nearest its arrival time. */
export function rowsFromBlocks(samples: RouteSample[], blocks: (HourlyBlock | undefined)[]): RouteRow[] {
  return samples.map((s, i) => ({ ...s, ...pickHour(blocks[i], s.etaMs) }));
}

export async function fetchRouteForecast(client: PointClient, samples: RouteSample[], nowMs: number, signal?: AbortSignal): Promise<RouteForecast> {
  if (samples.length === 0) return { rows: [], zones: { start: null, end: null }, stale: false, fetchedAt: nowMs };
  const etas = samples.map((s) => s.etaMs);
  const hourly = await fetchRouteHourly(client, samples, Math.min(...etas), Math.max(...etas), nowMs, signal);
  return { rows: rowsFromBlocks(samples, hourly.blocks), zones: hourly.zones, stale: hourly.stale, fetchedAt: hourly.fetchedAt };
}

/* ------------------------------------------------------------------ UI */

const numFmt = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

const minuteNow = () => Math.floor(Date.now() / 60_000) * 60_000;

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
export function routingCaution(polar: PolarOrigin | boolean, withCurrent = false, coast: CoastStatus = 'unchecked', seaJudged = false): string {
  const sea = seaJudged ? (withCurrent ? L('courant modèle (pas un atlas de marée), vagues sans effet sur la durée', 'model current (not a tidal stream atlas), waves with no effect on the duration') : L('pas de courant, vagues sans effet sur la durée', 'no current, waves with no effect on the duration')) : withCurrent ? L('courant modèle (pas un atlas de marée), pas de vagues', 'model current (not a tidal stream atlas), no waves') : L('pas de courant ni de vagues', 'no current and no waves');
  return L(`Routage indicatif : ${polar === 'model' ? 'polaire ORC du modèle' : polar === true || polar === 'imported' ? 'polaire importée, non vérifiée' : 'polaires génériques'}, vent modèle, ${sea} ; ${COAST_CAUTION[coast]}. Ne remplace pas la préparation de navigation.`, `Routing for guidance only: ${polar === 'model' ? 'ORC polar of the model' : polar === true || polar === 'imported' ? 'imported polar, not verified' : 'generic polars'}, model wind, ${sea}; ${COAST_CAUTION[coast]}. It does not replace passage planning.`);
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

function cautionNode(polar: PolarOrigin, coast: CoastStatus, withCurrent = false, seaJudged = false): HTMLElement {
  return h('p.route__caution', { role: 'note' }, icon(ICONS.info), routingCaution(polar, withCurrent, coast, seaJudged));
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

/** The plan of one route, for the exports and the navigation. */
interface PlanExport {
  points: RoutePoint[];
  names?: string[];
  etasMs: (number | null)[];
  legs: PlanLeg[];
  distUnit: 'NM' | 'km' | 'mi';
  coast: CoastStatus;
}

/** One of the two routes offered, with everything shown for it. */
interface RouteOption {
  id: RouteChoice;
  state: Choice['state'];
  body: HTMLElement;
  plan: PlanExport | null;
  /** What its page to take aboard says, the names and the hour of printing aside. */
  board: Omit<BoardInput, 'from' | 'to' | 'boatName' | 'nameOf' | 'nowMs'> | null;
  /** The figures of its card. */
  result: { etaMs: number; durationH: number; distKm: number } | null;
  /** Set when a contrary stream takes its hour of arrival away. */
  doubt: ArrivalDoubt | null;
  /** What it meets, for the limits; null when it was not sailed at the polars. */
  met: DepartureOk | null;
  /** What is told of an ocean crossing, in the place of a passage plan. */
  ocean: OceanTold | null;
  seaKnown: boolean;
  verdict: HTMLElement | null;
  /** What asks for another departure: right under the cards, before the plan of this one. */
  pass: HTMLElement | null;
  chart: uPlotType | null;
  abort: AbortController | null;
  /** The forecast requests it was made from, to be kept with it. */
  asked: Answer[];
}

interface ClosedRoute {
  points: RoutePoint[];
  /** null: « Maintenant ». */
  departure: number | null;
  mode: TravelMode;
  speed: number;
}
/** A segmented choice: one tab stop, the arrows choose. */
function radios<T extends string | number>(label: string, items: readonly (readonly [T, string])[], get: () => T, set: (v: T) => void): { root: HTMLElement; sync: () => void } {
  const buttons = items.map(([v, text]) => h('button', { type: 'button', role: 'radio', onclick: () => pick(v, false) }, text));
  const sync = () =>
    buttons.forEach((b, i) => {
      const on = items[i][0] === get();
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
  const pick = (v: T, focus: boolean) => {
    set(v);
    sync();
    if (focus) buttons[items.findIndex(([x]) => x === v)].focus();
  };
  const root = h('div.segmented.route__modes', { role: 'radiogroup', 'aria-label': label }, ...buttons);
  root.addEventListener('keydown', (e) => {
    const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    pick(items[(items.findIndex(([v]) => v === get()) + delta + items.length) % items.length][0], true);
  });
  sync();
  return { root, sync };
}

/** The last route closed, kept until the page goes: one touch too many must not cost the whole route. */
let closedRoute: ClosedRoute | null = null;
/** Set when the route opens again from « Annuler ». */
let reopening = false;
export const CLOSED_NOTICE = 'route-closed';
const NOT_SAVED = 'route-not-saved';
const DROPPED = 'route-dropped';

/** A navigation gives its route back: the plan opens again as it was. */
export function reopenTrip(t: RouteTrip): boolean {
  closedRoute = { points: t.points, departure: t.departure, mode: MODES.find((m) => m.id === t.mode) ?? MODES[3], speed: t.speed };
  reopening = true;
  const opened = convertTo('route', t.points);
  if (!opened) reopening = false;
  return opened;
}

/** Without the position of the device: a route kept or saved must not call an old place « Ma position ». */
const settled = (p: RoutePoint): RoutePoint => (p.here ? { lat: p.lat, lon: p.lon } : { ...p });

function loadDays(): SweepDays {
  try {
    const v = Number(localStorage.getItem(SWEEP_KEY));
    return SWEEP_CHOICES.find((d) => d === v) ?? 5;
  } catch {
    return 5;
  }
}
/** « les … », « des … ». */
const daysAhead = (d: SweepDays) => (d === 1 ? L('24 prochaines heures', 'next 24 hours') : L(`${d} prochains jours`, `next ${d} days`));

export function startRoute(ctx: AppContext, host: HTMLElement, initial?: LatLon[]): () => void {
  let wp: Waypoints;
  // Kornog is aimed at sailors: boat first
  const back = reopening ? closedRoute : null;
  reopening = false;
  ctx.notices.dismiss(CLOSED_NOTICE);
  let mode: TravelMode = back?.mode ?? MODES[3];
  let speed = back?.speed ?? mode.speed;
  let when: 'now' | 'pick' | 'before' = back?.departure ? 'pick' : 'now';
  let departure = back?.departure ?? minuteNow();
  /** An hour was typed before the zone of the start was known: its figures stand, read by the clock of the route. */
  let typed = false;
  /** Closing for navigation or for the measure tool: the points live on there. */
  let handedOn = false;
  let stopped = false;
  let prefs = loadPolarPrefs();
  const overlay = new RoutingOverlay(ctx.map);
  /** Where a long search of the way by water stands. */
  const STAGES: Record<OceanStage, string> = { way: L('Recherche de la route par les océans…', 'Looking for the way across the oceans…'), ports: L('Vérification des abords des ports…', 'Checking the approaches to the ports…') };
  const router = new WaterRouter({ onStage: (stage) => { for (const el of panel.root.querySelectorAll('.route__coast-wait')) el.textContent = STAGES[stage]; } });
  let goRound = loadGoRound();
  /** Distance to keep from the coast where there is room, NM. */
  let clearance = loadClearance();
  /** Answers about the coast, by list of points; the router's mask belongs to `maskKey`. */
  const answers = new Map<string, WaterAnswer>();
  let maskKey = '';
  let coastTimer = 0;
  /** What is followed between the user's points now; null while the coast is being checked. */
  let followed: FollowedRoute | null = null;
  const newOption = (id: RouteChoice): RouteOption => ({ id, state: 'idle', body: h('div.route__option'), plan: null, board: null, result: null, doubt: null, met: null, ocean: null, seaKnown: false, verdict: null, pass: null, chart: null, abort: null, asked: [] });
  const options: Record<RouteChoice, RouteOption> = { short: newOption('short'), fast: newOption('fast') };
  /** « Au plus rapide » was pressed here, not only remembered from another day. */
  let pressed = false;
  /** The optimiser works in steps: on a short passage the direct route may be as fast, or faster. */
  const notFaster = () => {
    const [f, s] = [options.fast, options.short];
    return wp.points.length === 2 && f.result !== null && s.result !== null && noGain({ ...f.result, doubt: f.doubt }, { ...s.result, doubt: s.doubt });
  };
  /** Long enough to be planned as an ocean crossing: one route, and a period of arrival instead of an hour. */
  const ocean = () => mode.id === 'boat' && (isOcean(wp.points) || outOfForecast || wayIsOcean());
  /** Two places near each other across a land may be an ocean apart by water: known once the way is found. */
  const wayIsOcean = () => goRound && !!followed?.answer?.ok && followed.answer.passages !== undefined;
  /** A long route the forecast does not carry hour by hour to its end (a calm, the end of the forecast): it is told as a crossing. */
  let outOfForecast = false;
  const chosenId = (): RouteChoice => (isoMode() && !ocean() && (pressed || !notFaster()) ? 'fast' : 'short');
  const chosen = () => options[chosenId()];
  let autoTimer = 0;
  /** Raised at each change: a computation of an older route stops there. */
  let turn = 0;
  const blobUrls = new Map<HTMLAnchorElement, string>();
  const setDownload = (a: HTMLAnchorElement, text: string, mime: string) => {
    const old = blobUrls.get(a);
    if (old) URL.revokeObjectURL(old);
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    blobUrls.set(a, url);
    a.href = url;
  };

  const units = () => ctx.settings.get().units;

  let sight: Sight | null = null;
  const stop = claimTool(ctx, 'route', () => {
    stopped = true;
    sight?.release();
    if (loosened) ctx.map?.setTransformConstrain(null);
    if (wp.points.length >= 2) handOverNavRoute();
    if (wp.points.length && !handedOn) offerReopen();
    ctx.store.update({ route: null });
    turn++;
    for (const o of Object.values(options)) o.abort?.abort();
    sweepAbort?.abort();
    latestAbort?.abort();
    clearTimeout(autoTimer);
    clearTimeout(coastTimer);
    // A request still reading its marks must not start a worker after this
    coastTurn++;
    router.destroy();
    for (const o of Object.values(options)) o.chart?.destroy();
    savedList.destroy();
    offSaved();
    overlay.destroy();
    wp.destroy();
    clearTimeout(foldTimer);
    clear(host);
    setRouteZone(null);
    unsubscribeSettings();
    ready?.dispose();
    for (const url of blobUrls.values()) URL.revokeObjectURL(url);
    blobUrls.clear();
    ctx.announce(L('Itinéraire fermé.', 'Route closed.'));
  }, () => {
    if (!compact() || folded() || !complete()) return false;
    showResult();
    return true;
  });

  /** « Terminer », Escape or browser Back closed the route: a few seconds to take it back. */
  function offerReopen() {
    closedRoute = { points: placed(), departure: when !== 'now' ? departure : null, mode, speed };
    ctx.notices.show({ id: CLOSED_NOTICE, kind: 'info', text: L('Itinéraire fermé.', 'Route closed.'), timeout: 10_000, actions: [{ label: L('Annuler', 'Undo'), run: reopenInTool }] });
  }
  function reopenInTool() {
    if (!closedRoute) return;
    reopening = true;
    if (!convertTo('route', closedRoute.points)) reopening = false;
  }

  const panel = toolPanel(L('Itinéraire', 'Route'), L('Touchez la carte ou cherchez un lieu pour poser les étapes, faites-les glisser pour les déplacer.', 'Tap the map or search for a place to set the waypoints, drag them to move them.'), stop);
  const listHost = h('div');
  const draft = loadDraft();
  const lastBtn = h('button.btn', { type: 'button', hidden: true, onclick: () => {
    const last = closedRoute ?? draft;
    if (!last) return;
    if (closedRoute) {
      selectMode(closedRoute.mode, false);
      speed = closedRoute.speed;
      speedInput.value = shownSpeed();
      showKnots();
    }
    // A departure already past is no departure
    if (last.departure !== null && last.departure > Date.now()) setDeparture(last.departure);
    openPoints(last.points);
    ctx.announce(L('Dernier itinéraire repris.', 'Last route restored.'));
  } }, icon(ICONS.refresh), h('span', null, L('Reprendre la route', 'Resume the route'), h('span.route__last', null)));
  const totalLine = h('p.tool__total');
  const optionHost = h('div.route__shown');
  const passBox = h('div.route__pass');
  const sender = createSenderNote();
  /** The route received by link: where it goes, and the boat it was sent for. */
  let sent: { to: string; boat: string | undefined } | null = null;
  const goal = () => (complete() ? JSON.stringify(placed().slice(-1).map((p) => [p.lat, p.lon])) : '');
  const sweepBox = h('div.route__sweep', { hidden: true });
  const choices = createChoices((id) => (id === 'best' ? takeBest() : choose(id)));

  /* The places: departure, arrival, steps */
  const home = new HomePort();
  const favourites = new Favourites();
  const mine = () => [...(home.get() ? [home.get()!] : []), ...favourites.list()].map((p) => ({ lat: p.lat, lon: p.lon, name: p.name }));
  const fields = createRouteFields({
    ctx,
    known: () => ({ canLocate: 'geolocation' in navigator, home: home.get(), favourites: favourites.list().map((p) => ({ lat: p.lat, lon: p.lon, name: p.name })), recent: recentPlaces() }),
    onChange: (tapped) => {
      if (!tapped) shownAll = false;
      wp.points = placed();
      wp.render();
      changed();
    },
    onEditing: (state) => {
      if (state === 'typing') askRoom('full');
      else if (state === 'map') askRoom('peek');
      else if (complete()) askRoom('half');
    }
  });
  /** The places filled in, in order: what the map shows. */
  const placed = (): RoutePoint[] => fields.slots().filter((x) => x !== null).map((p) => ({ ...p }));
  /** Both ends are known: a route can be computed. */
  const complete = () => {
    const all = fields.slots();
    return all[0] !== null && all[all.length - 1] !== null;
  };
  /** Phones: the sheet takes the height the moment needs. */
  const askRoom = (snap: Snap) => panel.root.dispatchEvent(new CustomEvent('sheet-snap', { detail: snap, bubbles: true }));

  /** Phones: once the result is there, the fields fold into this line. */
  const lineTitle = h('span.route-line__places');
  const lineSub = h('span.route-line__sub');
  const routeLine = h('button.route-line', { type: 'button', onclick: () => {
    setFolded(false);
    // On the title, not in a field: its list of places would cover the boat and the hour
    panel.root.querySelector<HTMLElement>('.tool__title')?.focus({ preventScroll: true });
    askRoom('full');
  } }, h('span.route-line__text', null, lineTitle, lineSub), h('span.route-line__edit', null, icon(ICONS.pencil), h('span', null, L('Modifier', 'Change'), h('span.sr-only', null, L(' le trajet', ' the route')))));
  const compact = () => document.documentElement.hasAttribute('data-compact');
  const folded = () => compact() && panel.root.hasAttribute('data-folded');
  function setFolded(on: boolean) {
    panel.root.toggleAttribute('data-folded', on);
    sayLine();
  }
  function sayLine() {
    lineTitle.textContent = routeTitle(placed());
    const leave = when === 'now' ? L('départ maintenant', 'leaving now') : L(`départ ${dayTimeFmt.format(departure)}`, `leaving ${dayTimeFmt.format(departure)}`);
    const zone = complete() ? zoneSentence(departure) : null;
    if (zoneNote.textContent !== (zone ?? '')) zoneNote.textContent = zone ?? '';
    zoneNote.hidden = !zone;
    lineSub.textContent = polarMode() ? `${profilePolar(prefs).label} · ${leave}` : leave;
  }

  /* Look at the boats around (an external map, opened in a new tab) */
  const aisLink = h('a.btn.route__ais', { href: marineTrafficUrl(47, -3, 8), target: '_blank', rel: 'noopener noreferrer', title: L('Ouvre MarineTraffic dans un nouvel onglet, centré sur la carte', 'Opens MarineTraffic in a new tab, centred on the map') }, L('Voir les bateaux autour (MarineTraffic)', 'See the boats around (MarineTraffic)'));
  aisLink.addEventListener('click', () => {
    const c = ctx.map?.getCenter();
    if (c && ctx.map) aisLink.href = marineTrafficUrl(c.lat, c.lng, ctx.map.getZoom());
  });

  /* Departure: now, a chosen time, or the best one */
  const depId = uid('route-dep');
  const depInput = h('input.input', { id: depId, type: 'datetime-local', value: inputValue(departure), step: '60' });
  const depField = h('label.field.route__when-field', { for: depId, hidden: when !== 'pick' }, L('Heure de départ', 'Departure time'), depInput);
  /** « Choisir » was tapped and no date set yet: on a phone the form stays open on its date. */
  let dateAsked = false;
  /** The last touch of the form, and the fold that waits for it to be left alone. */
  const FOLD_QUIET_MS = 1200;
  let touchedAt = -Infinity;
  let foldTimer = 0;
  /** Phones: under the form of a route that has both its places, the way on is its result; the cross of the sheet closes. */
  const seeResult = h('button.btn.btn--primary.route__see', { type: 'button', hidden: true, onclick: () => showResult() }, L('Voir le résultat', 'See the result'));
  panel.actions.append(seeResult);
  function showResult() {
    dateAsked = false;
    (document.activeElement as HTMLElement | null)?.blur?.();
    foldOnResult();
  }
  depInput.addEventListener('change', () => {
    const t = readInput(depInput.value);
    if (Number.isFinite(t)) {
      setDeparture(t);
      typed = !zoneKnown();
    }
    dateAsked = !Number.isFinite(t);
    departureChanged();
  });
  depInput.addEventListener('blur', () => {
    if (Number.isFinite(readInput(depInput.value))) depInput.value = inputValue(departure);
  });
  const arrive = createArriveBefore({ onChange: () => {
    typed ||= !zoneKnown();
    departureChanged();
  } });
  /** No departure arrives in time: there is no plan to show, only the reason. */
  let tooLate = false;
  let latestAbort: AbortController | null = null;
  const WHEN: ['now' | 'pick' | 'before', string][] = [
    ['now', L('Maintenant', 'Now')],
    ['pick', L('Choisir', 'Choose')],
    ['before', L('Arriver avant', 'Arrive before')]
  ];
  const whenGroup = radios(L('Départ', 'Departure'), WHEN, () => when, (v) => {
    arrive.hide();
    typed = false;
    if (v === 'before') {
      when = v;
      const eta = chosen().result ? chosen().result!.etaMs - departure + Date.now() : Date.now() + (pathLength(wp.points) / (5 * KM_PER_NM)) * HOUR;
      arrive.show(suggestedArrival(eta));
      typed = !zoneKnown();
    } else if (v === 'now') {
      when = 'now';
      departure = minuteNow();
      depInput.value = inputValue(departure);
    } else setDeparture(Math.max(departure, Math.ceil(Date.now() / HOUR) * HOUR));
    depField.hidden = v !== 'pick';
    dateAsked = v === 'pick';
    // Once laid out: the keyboard focus stays on the choice just made
    if (dateAsked) requestAnimationFrame(() => depField.scrollIntoView?.({ block: 'center' }));
    departureChanged();
  });
  function setDeparture(ms: number) {
    departure = ms;
    typed = false;
    when = 'pick';
    arrive.hide();
    dateAsked = false;
    depInput.value = inputValue(ms);
    depField.hidden = false;
    whenGroup.sync();
    sayLine();
  }
  /** Said only while the route and the device show different hours. */
  const zoneNote = h('p.route__zone', { role: 'status', hidden: true, 'data-testid': 'route-zone' });
  const zoneKnown = () => {
    const start = fields.slots()[0];
    return start !== null && recallZone(start) !== null;
  };
  /** Another clock for the route: the fields and lines already there follow it. True when the hour asked is another one. */
  function setClock(start: string | null, end: string | null): boolean {
    const before = routeZone();
    if (!start || !setRouteZone(start, end)) return false;
    const moved = typed && when !== 'now' && routeZone() !== before;
    if (moved && when === 'pick') departure = readInput(depInput.value);
    // Never under the fingers of who is writing there: what they enter is read by the new clock
    else if (document.activeElement !== depInput) depInput.value = inputValue(departure);
    if (when === 'before') arrive.zoneChanged(moved);
    typed = false;
    sayLine();
    if (shownSweep) redrawSweep();
    return moved;
  }
  /** The clock of the route, learnt from its wind. True when an hour typed before now means another one: computed again. */
  function learnClock({ start, end }: RouteZones): boolean {
    const all = fields.slots();
    const keep = (p: Slot, zone: string | null) => p && zone && !p.here && rememberZone(p, zone);
    keep(all[0], start);
    keep(all[all.length - 1], end);
    const moved = setClock(start, end);
    if (start) typed = false;
    if (moved) departureChanged();
    return moved;
  }
  /** Another departure: the comparison of departures still holds, the plan does not. */
  function departureChanged() {
    publish();
    invalidate(true);
    schedule();
    shownSweep?.futures.update();
  }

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
    redo();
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
    redo();
  }

  const knots = h('span.muted.small');
  const showKnots = () => {
    speedLabel.textContent = inKnots() ? L('Vitesse moyenne (nœuds)', 'Average speed (knots)') : L('Vitesse (km/h)', 'Speed (km/h)');
    knots.textContent = inKnots() ? L(`soit ${numFmt.format(speed)} km/h`, `or ${numFmt.format(speed)} km/h`) : '';
  };
  const capNote = h('p.muted.small.route__cap');

  /* Departure planner: the route sailed at every whole hour of the next 5 days, judged on the sailor's limits */
  const older = ctx.settings.get().windowChosen ? null : takeOlderLimit(ctx.settings.get().window);
  if (older) ctx.settings.update({ window: older });
  const limitFields = createLimitFields(ctx);
  const limits = () => departureLimits(ctx.settings.get().window);
  const limitsButton = () => h('button.btn', { type: 'button', onclick: limitFields.open }, L('Modifier les limites', 'Change the limits'));
  /** The last comparison on screen, judged again in place when the limits change; `days` were computed. */
  let shownSweep: { evals: DepartureEval[]; days: SweepDays; node: HTMLElement; wavesKnown: boolean; from: number | null; track: string | null; futures: FuturesView } | null = null;
  let sweepAbort: AbortController | null = null;
  let days = loadDays();
  const period = (from: number | null) => (from === null ? daysAhead(days) : L(`${days === 1 ? '24 heures' : `${days} jours`} à partir du ${dayTimeFmt.format(from)}`, `${days === 1 ? '24 hours' : `${days} days`} from ${dayTimeFmt.format(from)}`));
  /** The departures of the days chosen, judged on the limits as they are. */
  const verdictOf = (sweep: { evals: DepartureEval[] }) => judgeDepartures(sweep.evals.slice(0, days * 24), limits());
  const daysGroup = radios(L('Durée comparée', 'Period compared'), SWEEP_CHOICES.map((d) => [d, L(`${d} jour${d > 1 ? 's' : ''}`, `${d} day${d > 1 ? 's' : ''}`)] as const), () => days, (d) => {
    days = d;
    try {
      localStorage.setItem(SWEEP_KEY, String(d));
    } catch {
      // storage full or blocked: the choice simply is not kept
    }
    // Fewer days are already there; more have to be computed
    if (shownSweep && shownSweep.days >= d) return redrawSweep();
    void computeDepartures();
  });
  function redrawSweep(): string {
    if (!shownSweep) return '';
    const { from, wavesKnown, track, node, futures } = shownSweep;
    const verdict = verdictOf(shownSweep);
    const fresh = departuresNode(verdict, wavesKnown, period(from), track, futures.root);
    node.replaceWith(fresh);
    shownSweep.node = fresh;
    futures.update();
    renderChoices();
    return departureLead(verdict, limits(), units(), period(from), track);
  }
  function clearSweep() {
    sweepAbort?.abort();
    sweepAbort = null;
    shownSweep = null;
    clear(sweepBox);
    sweepBox.hidden = true;
  }
  function judgeAgain() {
    const said: string[] = [];
    for (const o of Object.values(options)) if (o.met && o.verdict) o.verdict.replaceWith((o.verdict = verdictNode(o)));
    const plan = chosen();
    if (plan.ocean) {
      plan.ocean = { ...plan.ocean, limits: limits(), ownLimits: ctx.settings.get().windowChosen };
      plan.body.querySelector('.ocean')?.replaceWith(oceanNode(plan.ocean));
    }
    if (plan.met) said.push(planLimitsText(judge(plan.met, limits()), limits(), units()) ?? calmText(judge(plan.met, limits()), limits(), units()) ?? L('Le plan affiché est dans les limites.', 'The plan shown is within the limits.'));
    if (shownSweep) said.push(redrawSweep());
    renderChoices();
    if (said.length) ctx.announce(L(`Limites changées. ${said.join(' ')}`, `Limits changed. ${said.join(' ')}`));
  }

  /** The tide at both ports for a passage by boat, and what it asks to check. */
  const portsAt = (departureMs: number, etaMs: number | null) => {
    const points = placed();
    return mode.id === 'boat' && points.length > 1 ? portEnds(ctx, points[0], points[points.length - 1], departureMs, etaMs, units(), redo) : null;
  };

  /** The weather of a plan against the sailor's limits: said first, with the reason. */
  function verdictNode(o: RouteOption): HTMLElement {
    const judged = o.met ? judge(o.met, limits()) : null;
    const over = judged && planLimitsText(judged, limits(), units());
    // Said here, the night needs no second warning under it: the sun's times stay, in plain words
    const nightOnly = judged?.breaches.length === 1 && judged.breaches[0] === 'night';
    if (over) return h('div.state.state--error.route__over', { class: nightOnly ? 'route__over--night' : undefined, role: 'alert', 'data-testid': 'route-over-limits' }, over, ' ', limitsButton());
    const calm = o.met ? calmText(judge(o.met, limits()), limits(), units()) : null;
    if (calm) return h('p.route-verdict.route-verdict--calm', null, icon(ICONS.minus), h('span', null, h('strong', null, calm), ' ', limitsButton()));
    const own = ctx.settings.get().windowChosen;
    // A tick would read « all is well », tide included
    const wary = (o.met && driftOf(o.met.passages, units())) || (o.met && portsAt(o.met.departureMs, o.doubt ? null : o.met.etaMs)?.caution);
    return h('p.route-verdict', { class: wary ? 'route-verdict--neutral' : undefined }, icon(wary ? ICONS.info : ICONS.check), h('span', null, h('strong', null, own ? L('Météo dans vos limites', 'Weather within your limits') : L('Météo dans les limites par défaut', 'Weather within the default limits')), L(` : ${limitsText(limits(), units())}.`, `: ${limitsText(limits(), units())}.`)));
  }

  const plannerBtn = h('button.btn', { type: 'button', 'data-testid': 'route-departures', onclick: () => void computeDepartures() }, icon(ICONS.sparkle), L('Meilleur départ', 'Best departure'));
  // Hands the route over to the navigation mode (GPS, HUD, alerts); the route tool then closes
  const navBtn = h('button.btn.btn--primary.route__navigate', { type: 'button', 'data-testid': 'route-navigate', disabled: true, onclick: () => void navigate() }, icon(ICONS.navigate), L('Naviguer', 'Navigate'));

  /* Kept and shared */
  const saved = new SavedRoutes();
  const savedList = createSavedList({
    routes: saved,
    notices: ctx.notices,
    announce: ctx.announce,
    onOpen: (r) => openPoints(r.points),
    onNavigate: (r) => {
      openPoints(r.points);
      void navigate();
    }
  });
  const saveBtn = h('button.btn', { type: 'button', onclick: () => void save() }, h('span', null, L('Enregistrer', 'Save')));
  async function save() {
    // « Ma position » is where the sailor is today: the route kept needs the place
    const points = await Promise.all(placed().map(async (p) => (p.here ? { lat: p.lat, lon: p.lon, name: (await nameOfPoint(p, ctx.map, mine())) ?? undefined } : p)));
    if (stopped) return;
    const { route: r, kept, dropped } = saved.add(points);
    syncSaved();
    if (kept) {
      ctx.notices.dismiss(NOT_SAVED);
      ctx.announce(L(`Route enregistrée sur cet appareil : ${r.name}.`, `Route saved on this device: ${r.name}.`));
      if (dropped) ctx.notices.show({ id: DROPPED, kind: 'info', timeout: 15_000, text: L(`« Mes routes » est pleine : la plus ancienne, ${dropped}, a été supprimée.`, `“My routes” is full: the oldest, ${dropped}, was deleted.`) });
    } else ctx.notices.show({ id: NOT_SAVED, kind: 'warning', text: L('La route n’a pas pu être enregistrée : stockage plein ou bloqué. Elle reste dans « Mes routes » jusqu’à la fermeture de la page ; partagez son lien pour la garder.', 'The route could not be saved: storage full or blocked. It stays in “My routes” until the page is closed; share its link to keep it.') });
  }
  function syncSaved() {
    const kept = saved.isKept(placed());
    saveBtn.querySelector('span')!.textContent = kept ? L('Enregistrée', 'Saved') : L('Enregistrer', 'Save');
    saveBtn.toggleAttribute('data-on', kept);
  }
  const offSaved = saved.subscribe(syncSaved);
  const shareBtn = h('button.btn', { type: 'button', onclick: () => (chosen().board ? openShare(!!shareMenu.hidden) : void shareRoute()) }, L('Partager', 'Share'));
  const shareItem = (text: string, run: () => void) => h('button.btn', { type: 'button', onclick: run }, text);
  const shareMenu = h('div.route-share', { hidden: true, role: 'group', 'aria-label': L('Partager', 'Share') }, shareItem(L('Lien de la route', 'Link to the route'), () => void shareRoute()), shareItem(L('Fiche de bord, à imprimer', 'Passage sheet, to print'), showBoard), shareItem(L('Prévenir quelqu’un à terre', 'Tell someone ashore'), () => void tellShore()));
  /** Once there is a plan, the button opens three choices; before, it shares the link. */
  function openShare(on: boolean) {
    shareMenu.hidden = !on;
    // It opens under the button, often under the fold of the panel
    if (on) shareMenu.scrollIntoView?.({ block: 'nearest' });
    if (chosen().board) shareBtn.setAttribute('aria-expanded', String(on));
    else shareBtn.removeAttribute('aria-expanded');
  }
  function showBoard() {
    const { board, met } = chosen();
    if (!board) return;
    const points = placed();
    // Judged now: the limits may have changed since the calculation
    const over = met ? planLimitsText(judge(met, limits()), limits(), units()) : null;
    openBoard({ ...board, warnings: over ? [{ text: over, danger: true }, ...board.warnings] : board.warnings, from: pointLabel(points[0]), to: pointLabel(points[points.length - 1]), boatName: loadBoat().name, nameOf: (label) => (/^\d+$/.test(label) ? points[Number(label) - 1]?.name : undefined), nowMs: Date.now() }, shareBtn);
  }
  async function tellShore() {
    const { board, plan, id } = chosen();
    if (!board || !plan) return;
    const points = placed();
    const start = points[0];
    const from = start.here ? (await nameOfPoint(start, ctx.map, mine())) ?? pointLabel({ lat: start.lat, lon: start.lon }) : pointLabel(start);
    if (stopped || chosen().board !== board) return;
    const link = routeLink();
    // Opened hours later, « now » would be another passage: the departure is always written
    const url = link && !points.some((p) => p.here) ? routeUrl({ ...link, departure: new Date(board.departureMs).toISOString() }) : null;
    openShore({ model: board.boatKnown ? board.boatModel : null, outward: outwardOf(points, board.departureMs), from, to: pointLabel(points[points.length - 1]), stops: id === 'fast' ? 0 : points.length - 2, departureMs: board.departureMs, etaMs: board.etaMs, doubt: board.doubt, points: plan.points, url }, shareBtn);
  }
  const routeUrl = (route: RouteLink | null) => `${location.origin}${location.pathname}?${encodeState({ ...ctx.store.get(), route })}`;
  async function shareRoute() {
    const url = routeUrl(routeLink());
    const hidden = fields.slots().some((p) => p?.here) ? L(' Votre position n’y figure pas : la route partira de la position de qui ouvre le lien.', ' Your position is not in it: the route will start from the position of whoever opens the link.') : '';
    try {
      if ('share' in navigator && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: L(`Itinéraire : ${routeTitle(placed())}`, `Route: ${routeTitle(placed())}`), url });
      else {
        await navigator.clipboard.writeText(url);
        ctx.notices.show({ id: 'share', kind: 'info', text: `${L('Lien de cette route copié.', 'Link to this route copied.')}${hidden}` });
      }
    } catch (e) {
      // Closing the share sheet is not an error; a clipboard refused is
      if ((e as { name?: string })?.name !== 'AbortError') ctx.notices.show({ id: 'share', kind: 'warning', text: L('Le lien n’a pas pu être copié : copiez l’adresse de la page, elle contient la route.', 'The link could not be copied: copy the address of the page, it contains the route.') });
    }
  }
  /** The route as the address carries it; null until both ends are known. */
  function routeLink(): RouteLink | null {
    if (!complete()) return null;
    return { points: placed().map((p) => (p.here ? { here: true as const } : p)), ...(when !== 'now' ? { departure: new Date(departure).toISOString() } : {}), ...(chosenId() === 'fast' ? { choice: 'fast' as const } : {}), ...(polarMode() ? { boat: boatToken(prefs) } : {}) };
  }
  const actions = h('div.route-actions', { hidden: true }, navBtn, saveBtn, shareBtn, shareMenu);
  /** What of this route is on the device, for a passage without network. */
  const ready = ctx.downloads && ctx.offline && ctx.connectivity ? createRouteReady({
    downloads: ctx.downloads,
    store: ctx.offline,
    connectivity: ctx.connectivity,
    announce: ctx.announce,
    inUse: () => [loadSession(Date.now())].flatMap((s) => (s ? [routeKey(s.points)] : [])),
    marksKnown: (track) => {
      const [west, south, east, north] = routeBox(track);
      return markStore.covers({ west, south, east, north });
    },
    onRenewed: redo
  }) : null;

  /** Navigate on the path really followed: the optimised route on screen, else the way round the coast. */
  async function navigate() {
    const plan = chosen().plan;
    let points = plan ? navPoints(plan.points, plan.names) : undefined;
    let coast = plan?.coast;
    if (!points) {
      navBtn.disabled = true;
      if (mode.id === 'boat' && !followed) ctx.announce(L('Vérification du trait de côte avant de naviguer…', 'Checking the coastline before navigating…'));
      try {
        const route = await followedNow();
        points = navPoints(route.points, route.names);
        coast = route.status;
      } catch {
        return; // the points changed meanwhile
      } finally {
        navBtn.disabled = wp.points.length < 2;
      }
    }
    if (beginNavigation(points, coast)) stop();
  }

  /** What the navigation keeps of this plan: its hours, and what opens it again. */
  const navPlan = (): NavPlan => ({ etasMs: navHours(chosen().plan?.etasMs), trip: { points: placed().map(settled), departure: when !== 'now' ? departure : null, mode: mode.id, speed } });

  /** The way as the navigation follows it: the turns told from the user's points, and the doubt of the plan on the legs it covers. */
  const navPoints = (points: LatLon[], names?: string[]): NavPoint[] => markDoubt(markTurns(points, names), chosen().plan?.etasMs.every((t) => t !== null) ? (chosen().plan!.etasMs as number[]) : steadyNodes(points).map((n) => n.tMs), chosen().doubt);

  /**
   * Start navigating; a path not known to clear the coast says so, since this panel closes. The doubt
   * on the arrival is on the plan: from there it is not said again over the first buttons.
   */
  function beginNavigation(points: NavPoint[], coast: CoastStatus | undefined, planInSight = true): boolean {
    const boat = mode.id === 'boat';
    const { doubt } = chosen();
    // A copy: the reported list itself would come back here
    if (!requestNavigation(points.slice(), navPlan())) return false;
    handedOn = true;
    if (boat && coast !== 'avoided') ctx.notices.show({ id: 'nav-coast', kind: 'warning', text: L(`Navigation sur un tracé à vérifier : ${COAST_CAUTION[coast ?? 'unchecked']}.`, `Navigating on a track that needs checking: ${COAST_CAUTION[coast ?? 'unchecked']}.`) });
    if (boat && doubt && !planInSight) ctx.notices.show({ id: 'nav-stream', kind: 'warning', text: doubt.text });
    return true;
  }

  /** What the toolbar's navigation button starts: at once on a checked path, else through navigate(). */
  function reportNavRoute(points: LatLon[], coast: CoastStatus | undefined, names = chosen().plan ? chosen().plan!.names : followed?.names) {
    setNavRoute(navPoints(points, names), mode.id === 'boat' && (coast !== 'avoided' || chosen().doubt) ? () => void navigate() : undefined, navPlan());
  }

  /** Once this tool is closed nothing is checked any more: say what is known of the path. */
  function handOverNavRoute() {
    const plan = chosen().plan;
    const points = navPoints(plan?.points ?? followed?.points ?? wp.points, plan ? plan.names : followed?.names);
    const coast = plan?.coast ?? followed?.status;
    setNavRoute(points, mode.id === 'boat' && (coast !== 'avoided' || chosen().doubt) ? () => void beginNavigation(points, coast, false) : undefined, navPlan());
  }

  /* Coast: the way round, looked for as soon as the points are laid */
  const coastBox = h('div.route__coast', { role: 'status', 'data-testid': 'route-coast', hidden: true });
  const roundId = uid('route-round');
  const roundInput = h('input', { id: roundId, type: 'checkbox', checked: goRound });
  roundInput.addEventListener('change', () => {
    goRound = roundInput.checked;
    saveGoRound(goRound);
    refreshCoast();
    redo();
  });
  const clearanceId = uid('route-clearance');
  const clearanceSelect = h('select', { id: clearanceId }, ...CLEARANCES_NM.map((v) => h('option', { value: String(v), selected: v === clearance }, `${v.toLocaleString(LOCALE)} NM (${Math.round((v * KM_PER_NM * 1000) / 10) * 10} m)`)));
  clearanceSelect.addEventListener('change', () => {
    clearance = Number(clearanceSelect.value);
    saveClearance(clearance);
    refreshCoast();
    redo();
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
    // As far as the search may widen: a way found out there must keep off the rocks too. An ocean is not read whole: round the ports
    const boxes = (ocean() ? points.map((p) => maskBox([p, p], WIDEST)) : [maskBox(points, WIDEST)]).filter((b) => b.east <= 180 && b.west >= -180);
    // null: not read in time, or not at all
    const read = await Promise.all(
      [...new Set(boxes.flatMap((b) => markStore.cellsIn(b)))].map((c) => {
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

  /** The question being asked about the coast: the plan, the navigation and the departures share its answer. */
  let asking: { key: string; answer: Promise<FollowedRoute> } | null = null;
  /** The path followed for the points as they are now, once the coast is checked. */
  function followedNow(): Promise<FollowedRoute> {
    clearTimeout(coastTimer);
    const key = `${mode.id} ${coastKey(wp.points)}`;
    if (asking?.key === key) return asking.answer;
    const mineToo = { key, answer: findFollowed() };
    asking = mineToo;
    const done = () => {
      if (asking === mineToo) asking = null;
    };
    mineToo.answer.then(done, done);
    return mineToo.answer;
  }
  async function findFollowed(): Promise<FollowedRoute> {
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

  let widened = '';
  /** A plan carries the dangers of its own track, and what describes it with the limits of its calculation: they are not said a second time under it. */
  function sayHazardsOnce() {
    for (const p of coastBox.querySelectorAll<HTMLElement>('.route__hazard, .route__track-note')) p.hidden = !!chosen().board || (!!chosen().ocean && p.classList.contains('route__track-note'));
    if (followed) coastBox.hidden = ![...coastBox.children].some((x) => !(x as HTMLElement).hidden);
  }
  function showFollowed(f: FollowedRoute) {
    followed = f;
    overlay.setWay(f.added > 0 || (goRound && f.answer?.ok && f.answer.snaps.length > 0) ? { points: f.points, added: f.points.filter((_, i) => !/^\d+$/.test(f.names[i])) } : null);
    const texts = coastParts(f);
    clear(coastBox);
    coastBox.hidden = texts.length === 0;
    coastBox.classList.toggle('route__coast--warn', f.status !== 'avoided');
    coastBox.append(...texts.map((t) => h('p', { class: t.note ? 'route__track-note' : undefined }, t.text)));
    void askHazards(f.points).then((report) => {
      if (followed !== f) return;
      coastBox.hidden = false;
      if (report.hazards.length || report.unread || report.outside) coastBox.classList.add('route__coast--warn');
      coastBox.prepend(...hazardSentences(report, f.names).map((t) => h('p.route__hazard', null, t)));
      sayHazardsOnce();
      if (report.hazards.length) ctx.announce(hazardSentences(report, f.names)[0]);
    });
    // A track found without all the marks may already carry a plan: that goes too
    if (!f.answer || (f.answer.ok && f.answer.marksUnread)) coastBox.append(h('button.btn', { type: 'button', onclick: () => { refreshCoast(); redo(); } }, icon(ICONS.refresh), L('Vérifier à nouveau', 'Check again')));
    renderSummaryLine();
    refreshExport();
    if (ocean()) {
      // The way found goes where the straight line did not: shown whole, once
      const key = keyOf(wp.points);
      if (!isOcean(wp.points) && widened !== key) shownAll = false;
      widened = key;
      bringInSight();
    }
  }

  /** Forget the path followed and look for it again shortly. */
  function refreshCoast() {
    clearTimeout(coastTimer);
    // Whatever was being asked is for points or settings that no longer hold
    coastTurn++;
    asking = null;
    followed = null;
    overlay.setWay(null);
    clear(coastBox);
    const boat = mode.id === 'boat' && wp.points.length >= 2;
    coastBox.hidden = !boat;
    if (!boat) return;
    const held = answers.get(coastKey(wp.points));
    if (held) return showFollowed(followedRoute(wp.points, held, goRound));
    coastBox.classList.remove('route__coast--warn');
    coastBox.append(h('p.route__coast-wait', null, L('Vérification du trait de côte…', 'Checking the coastline…')));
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
  /** Polars or a fixed speed; which of the two routes is shown is chosen on the results. */
  const CALC: ['polar' | 'fixed', string][] = [
    ['polar', L('Polaires', 'Polars')],
    ['fixed', L('Vitesse fixe', 'Fixed speed')]
  ];
  const calcGroup = radios(L('Calcul de la vitesse', 'Speed calculation'), CALC, () => (prefs.calc === 'fixed' ? 'fixed' : 'polar'), (c) => {
    setCalc(c);
    syncControls();
    redo();
  });
  function setCalc(c: CalcMode) {
    prefs = { ...prefs, calc: c };
    savePolarPrefs(prefs);
  }

  const myBoat = boatButton({
    announce: ctx.announce,
    onChange: (next) => {
      prefs = next;
      showEfficiency();
      polarPanel.refresh();
      publish();
      redo();
    }
  });
  myBoat.root.dataset.testid = 'my-boat';

  const effId = uid('route-eff');
  const effOut = h('output', { for: effId, class: 'route__eff-value' }, L(`${Math.round(prefs.efficiency * 100)} %`, `${Math.round(prefs.efficiency * 100)}%`));
  const effInput = h('input', { id: effId, type: 'range', min: String(MIN_EFFICIENCY * 100), max: String(MAX_EFFICIENCY * 100), step: '1', value: String(Math.round(prefs.efficiency * 100)) });
  const showEfficiency = () => {
    const pct = Math.round(prefs.efficiency * 100);
    effOut.textContent = L(`${pct} %`, `${pct}%`);
    effInput.value = String(pct);
  };
  guardSlider(effInput);
  effInput.addEventListener('input', () => {
    prefs = { ...prefs, efficiency: clampEfficiency(Number(effInput.value) / 100) };
    savePolarPrefs(prefs);
    showEfficiency();
    myBoat.refresh();
  });
  effInput.addEventListener('change', () => redo());
  const stepId = uid('route-step');
  const stepSelect = h('select.input', { id: stepId }, ...STEP_CHOICES_MIN.map((m) => h('option', { value: String(m), selected: m === prefs.stepMin }, m < 60 ? `${m} min` : `${m / 60} h`)));
  stepSelect.addEventListener('change', () => {
    prefs = { ...prefs, stepMin: Number(stepSelect.value) };
    savePolarPrefs(prefs);
    redo();
  });
  const polarPanel = createPolarPanel({
    getPrefs: () => prefs,
    units,
    update: (next) => {
      prefs = next;
      savePolarPrefs(prefs);
      redo();
    }
  });
  const polarOptions = h(
    'div.route__polar',
    null,
    h('label.field', { for: effId }, L('Rendement global ', 'Overall efficiency '), effOut, effInput, h('span.muted.small', null, L('Part de la vitesse de la polaire que le bateau atteint vraiment (60 à 110 %). Plus haut : arrivée annoncée plus tôt, donc moins prudent.', 'Share of the polar speed that the boat really reaches (60 to 110%). Higher: an earlier arrival is announced, so less cautious.'))),
    polarPanel.root
  );
  const stepField = h('label.field', { for: stepId }, L('Intervalle des isochrones', 'Interval between isochrones'), stepSelect);
  const calcField = h('div.field', null, h('span', { 'aria-hidden': 'true' }, L('Calcul de la vitesse', 'Speed calculation')), calcGroup.root);

  const speedField = h('label.field', { for: speedId }, speedLabel, speedInput, knots);

  /* Points: GPX in and out, and the way over to the measure tool */
  const gpxLink = h('a.btn.route__export', { download: L('kornog-itineraire.gpx', 'kornog-route.gpx'), href: '#', 'data-export': 'gpx' }, icon(ICONS.download), L('Exporter en GPX', 'Export as GPX'));
  const csvLink = h('a.btn.route__export', { download: L('kornog-plan-de-passage.csv', 'kornog-passage-plan.csv'), href: '#', 'data-export': 'csv', hidden: true }, icon(ICONS.download), L('Exporter le plan (CSV)', 'Export the plan (CSV)'));
  const gpxId = uid('route-gpx');
  const gpxInput = h('input', { id: gpxId, type: 'file', accept: '.gpx,application/gpx+xml,application/xml,text/xml', class: 'route__file', hidden: true });
  // The browser's own file button speaks the browser's language, not the page's
  const gpxButton = h('button.btn', { type: 'button', onclick: () => gpxInput.click() }, icon(ICONS.upload), L('Importer un GPX', 'Import a GPX'));
  const gpxMsg = h('p.small.route__import-note', { role: 'status', hidden: true });
  const toMeasure = h('button.btn', { type: 'button', onclick: () => { handedOn = true; handedOn = convertTo('measure', wp.points); } }, icon(ICONS.ruler), L('Transformer en mesure', 'Turn into a measurement'));
  const io = h('div.route__io', null, h('div.route__io-links', null, gpxLink, csvLink, gpxButton, toMeasure, aisLink), gpxInput, gpxMsg);
  gpxInput.addEventListener('change', async () => {
    const file = gpxInput.files?.[0];
    gpxInput.value = '';
    if (!file) return;
    const say = (msg: string, error: boolean, undo?: RoutePoint[]) => {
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
    const before = placed();
    wp.replace(parsed.points);
    const what = parsed.kind === 'rte' ? L('route', 'route') : parsed.kind === 'trk' ? L('trace', 'track') : L('repères', 'waypoints');
    say(L(`GPX importé : ${parsed.points.length} points (${what})${parsed.thinnedFrom ? `, réduits de ${parsed.thinnedFrom} à ${parsed.points.length} pour rester dans la limite de 100 points` : ''}.${parsed.ignored ? ` Seule la première ${parsed.kind === 'rte' ? 'route' : 'trace'} a été importée : ${parsed.ignored} autre${parsed.ignored > 1 ? 's' : ''} ${parsed.ignored > 1 ? 'itinéraires ignorés' : 'itinéraire ignoré'}.` : ''}`, `GPX imported: ${parsed.points.length} points (${what})${parsed.thinnedFrom ? `, reduced from ${parsed.thinnedFrom} to ${parsed.points.length} to stay within the limit of 100 points` : ''}.${parsed.ignored ? ` Only the first ${parsed.kind === 'rte' ? 'route' : 'track'} was imported: ${parsed.ignored} other${parsed.ignored > 1 ? 's' : ''} ignored.` : ''}`), false, before);
    shownAll = false;
    bringInSight();
  });

  /** Isochrones close enough for a short passage: about twenty of them, never wider apart than the setting. */
  const stepMin = () => {
    const hours = options.short.result?.durationH ?? pathLength(wp.points) / (5 * KM_PER_NM);
    return Math.min(prefs.stepMin, STEP_CHOICES_MIN.find((m) => m >= (hours * 60) / 20) ?? prefs.stepMin);
  };

  /** The map may show past the poles, for an ocean route on a phone. */
  let loosened = false;
  /** Bring the whole route in the part of the map that stays visible beside the panel. */
  function showAll() {
    const { map } = ctx;
    if (!map || wp.points.length < 2) return;
    // Phones: the sheet as it will stand under the result; elsewhere whatever is drawn over the map
    const fit = (padding: Padding) => {
      // Along the way followed: between two places far apart it may go round the other side of the world
      const way = followed?.points ?? [];
      const all = way.length > 1 ? [wp.points[0], ...way, wp.points[wp.points.length - 1]] : wp.points;
      if (all.length < 2) return;
      map.fitBounds(boundsOf(all), { padding, maxZoom: 12, duration: ctx.settings.reducedMotion() ? 0 : 600 });
    };
    // Half a world wide, a route only fits above the sheet if the map may end under it
    const loose = innerWidth < 768 && ocean();
    if (loose !== loosened) map.setTransformConstrain(loose ? (center, zoom) => ({ center, zoom: Math.max(0, zoom) }) : null);
    loosened = loose;
    if (innerWidth < 768) return fit({ top: 80, left: 40, right: 40, bottom: map.getContainer().clientHeight * SNAP_FRACTIONS.half + 24 });
    (sight ??= keepInSight(map, panel.root, fit)).frame();
  }

  /** The points of a path with the names of the places among them (« 1a » is a turn, « 2 » the second place). */
  function namedPath(points: readonly LatLon[], labels: readonly string[] | undefined): RoutePoint[] {
    const places = placed();
    return points.map((p, i) => {
      const label = labels?.[i] ?? String(i + 1);
      const name = /^\d+$/.test(label) ? places[Number(label) - 1]?.name : undefined;
      return { lat: p.lat, lon: p.lon, ...(name ? { name } : {}) };
    });
  }

  /** Keep the export links in step with the points and the plan being shown. */
  function refreshExport() {
    const plan = chosen().plan;
    const names = plan ? plan.names : followed?.names;
    const pts = namedPath(plan?.points ?? followed?.points ?? wp.points, names);
    gpxLink.hidden = pts.length < 2;
    toMeasure.disabled = wp.points.length < 2;
    const title = wp.points.length >= 2 && wp.points.some((p: RoutePoint) => p.name) ? routeTitle(placed()) : L('Kornog : itinéraire', 'Kornog: route');
    if (pts.length >= 2) setDownload(gpxLink, buildGpx({ name: title, points: pts, names, etasMs: plan?.etasMs.map((t) => (t !== null && t > (chosen().doubt?.fromMs ?? Infinity) ? null : t)) }), 'application/gpx+xml');
    if (pts.length >= 2) reportNavRoute(pts, plan?.coast ?? followed?.status);
    csvLink.hidden = !plan?.legs.length;
    if (plan?.legs.length) setDownload(csvLink, buildCsv(plan.legs, { distUnit: plan.distUnit, units: units(), sureUntilMs: chosen().doubt?.fromMs }), 'text/csv;charset=utf-8');
  }

  const setup = h('div.route__setup', null, myBoat.root, h('div.route__when', null, whenGroup.root, plannerBtn), depField, arrive.root);
  for (const el of [fields.root, setup]) el.addEventListener('pointerdown', () => (touchedAt = performance.now()));
  const advanced = advancedFold(
    {
      testid: 'route-advanced',
      changed: () => routeChanges({ boat: mode.id === 'boat', prefs, goRound, clearance, limits: ctx.settings.get().window }),
      reset: () => {
        prefs = defaultRoutePrefs(prefs);
        savePolarPrefs(prefs);
        saveGoRound((goRound = roundInput.checked = true));
        saveClearance((clearance = DEFAULT_CLEARANCE_NM));
        clearanceSelect.value = String(clearance);
        stepSelect.value = String(prefs.stepMin);
        calcGroup.sync();
        showEfficiency();
        myBoat.refresh();
        polarPanel.refresh();
        limitFields.reset();
        selectMode(MODES.find((m) => m.id === 'boat')!, false);
      }
    },
    h(
      'div.route__form',
      null,
      h('div.field', null, h('span', { id: `${depId}-mode` }, L('Mode de déplacement', 'Means of travel')), modeGroup),
      calcField,
      speedField,
      limitFields.root,
      roundField,
      polarOptions,
      stepField,
      capNote
    )
  );
  const more = h('details.route__fold', { 'data-testid': 'route-more' }, h('summary', null, L('Plus : points, GPX, mesure', 'More: points, GPX, measure')), listHost, io);
  modeGroup.setAttribute('aria-labelledby', `${depId}-mode`);
  modeGroup.removeAttribute('aria-label');

  /** Show the controls that apply to the travel mode and the way the speed is obtained. */
  function syncControls() {
    const boat = mode.id === 'boat';
    calcField.hidden = !boat;
    polarOptions.hidden = !polarMode();
    myBoat.root.hidden = !polarMode();
    stepField.hidden = !polarMode();
    speedField.hidden = polarMode();
    showPlanner();
    limitFields.root.hidden = !polarMode();
    // The optimised route always keeps off the coast
    roundField.hidden = !boat;
    renderSummaryLine();
  }

  /** Distance text: nautical miles in boat mode, else km or miles per the user's units. */
  const dstr = (km: number, mi: boolean) => (mode.id === 'boat' ? formatNauticalMiles(km) : formatDistance(km, mi));

  /** Departures are compared with a polar, and by the hour: that says nothing of weeks at sea. */
  function showPlanner() {
    plannerBtn.hidden = !polarMode() || ocean();
  }

  function renderSummaryLine() {
    const mi = imperial(ctx);
    const points = followed?.points ?? wp.points;
    const len = pathLength(points);
    navBtn.disabled = !complete();
    plannerBtn.disabled = !complete();
    showPlanner();
    actions.hidden = seeResult.hidden = !complete();
    panel.root.toggleAttribute('data-answer', complete());
    panel.root.toggleAttribute('data-empty', !complete());
    const plan = chosen().plan;
    reportNavRoute(plan?.points ?? points, plan?.coast ?? followed?.status);
    const last = closedRoute ?? draft;
    lastBtn.hidden = complete() || !last;
    if (last) lastBtn.querySelector('.route__last')!.textContent = L(` : ${routeTitle(last.points)}`, `: ${routeTitle(last.points)}`);
    // The cards say it better
    totalLine.classList.toggle('sr-only', complete() && (chosen().state === 'ready' || tooLate));
    if (!complete()) {
      const start = !fields.slots()[0];
      totalLine.textContent = wp.points.length
        ? L(`Il manque ${start ? 'le départ' : 'l’arrivée'} : cherchez un lieu ou touchez la carte.`, `${start ? 'The start' : 'The destination'} is missing: search for a place or tap the map.`)
        : L('Touchez la carte au départ, puis à l’arrivée. Ou cherchez un lieu dans les deux champs.', 'Tap the map at the start, then at the destination. Or search for a place in the two fields.');
      capNote.textContent = L('La météo est relevée à intervalles réguliers le long du trajet, 100 points au plus.', 'The weather is read at regular intervals along the route, at 100 points at most.');
      return;
    }
    if (ocean()) {
      totalLine.textContent = L(`Trajet : ${formatNauticalMiles(len)}, longue traversée.`, `Route: ${formatNauticalMiles(len)}, long crossing.`);
      capNote.textContent = L('Météo relevée en 25 points au plus, jusqu’où porte la prévision (environ 15 jours).', 'Weather read at 25 points at most, as far as the forecast reaches (about 15 days).');
      return;
    }
    const step = chooseStep(len);
    const n = samplePolyline(points, step).length;
    totalLine.textContent = polarMode()
        ? L(`Trajet : ${formatNauticalMiles(len)}. Calcul de la durée selon le vent prévu, pour : ${profilePolar(prefs).label}…`, `Route: ${formatNauticalMiles(len)}. Working out the duration from the forecast wind, for: ${profilePolar(prefs).label}…`)
        : mode.id === 'boat'
        ? L(`Trajet : ${formatNauticalMiles(len)}, environ ${formatDuration(len / speed)} à ${(speed / KM_PER_NM).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} nœuds.`, `Route: ${formatNauticalMiles(len)}, about ${formatDuration(len / speed)} at ${(speed / KM_PER_NM).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} knots.`)
        : L(`Trajet : ${formatDistance(len, mi)}, environ ${formatDuration(len / speed)} à ${numFmt.format(speed)} km/h.`, `Route: ${formatDistance(len, mi)}, about ${formatDuration(len / speed)} at ${numFmt.format(speed)} km/h.`);
    const sampled = L(`Météo relevée tous les ${dstr(step, mi)} (${n} points ; 100 points au plus).`, `Weather read every ${dstr(step, mi)} (${n} points; 100 points at most).`);
    capNote.textContent = polarMode() ? L(`${sampled} « Au plus rapide » joint le départ et l’arrivée sans vos étapes, sur une grille de vent ; ${ROUTING_MAX_NM} NM au plus, et au-delà de ${ROUTING_SHORT_NM} NM seulement quand vous la demandez.`, `${sampled} “Fastest” joins the departure and the arrival without your stops, on a wind grid; ${ROUTING_MAX_NM} NM at most, and beyond ${ROUTING_SHORT_NM} NM only when you ask for it.`) : sampled;
  }

  function renderList() {
    keepToolFocus(listHost, () => {
      const mi = imperial(ctx);
      clear(listHost);
      let cum = 0;
      const dists = wp.points.map((p, i) => (i === 0 ? 0 : (cum += pathLength([wp.points[i - 1], p]))));
      listHost.append(waypointList(ctx, wp, (i) => [...((wp.points[i] as RoutePoint).name ? [h('span.tool__place', null, (wp.points[i] as RoutePoint).name)] : []), ...(i === 0 ? [h('span.tool__segment', null, !fields.slots()[0] ? L('Arrivée', 'Destination') : L('Départ', 'Start'))] : [h('span.tool__segment', null, L(`à ${dstr(dists[i], mi)}`, `at ${dstr(dists[i], mi)}`))])]));
      renderSummaryLine();
      refreshExport();
    });
  }

  /** The routes shown no longer hold; `sameRoute`: only the departure moved, the comparison of departures does. */
  function invalidate(sameRoute = false) {
    turn++;
    clearTimeout(autoTimer);
    latestAbort?.abort();
    tooLate = false;
    outOfForecast = false;
    for (const o of Object.values(options)) reset(o);
    wp.setHover(null);
    overlay.clear();
    if (!sameRoute) clearSweep();
    showChosen();
  }
  function reset(o: RouteOption) {
    o.abort?.abort();
    o.chart?.destroy();
    clear(o.body);
    o.pass?.remove();
    Object.assign(o, { state: 'idle', plan: null, board: null, result: null, doubt: null, met: null, ocean: null, seaKnown: false, verdict: null, pass: null, chart: null, abort: null, asked: [] } satisfies Partial<RouteOption>);
  }
  /** What the figures depend on changed: compute again. */
  function redo() {
    invalidate();
    schedule();
  }
  function schedule() {
    clearTimeout(autoTimer);
    if (!complete()) return;
    const o = chosen();
    o.state = 'working';
    renderChoices();
    autoTimer = window.setTimeout(() => void computeAll(), COMPUTE_DEBOUNCE_MS);
  }

  /** The result of the route chosen, and everything that follows it: exports, navigation, map. */
  function showChosen() {
    const o = chosen();
    sender.show(sent && polarMode() && sent.to === goal() ? sent.boat : null, prefs);
    if (optionHost.firstElementChild !== o.body) optionHost.replaceChildren(o.body);
    passBox.replaceChildren(...(o.pass ? [o.pass] : []));
    // Setting off is not the thing to do on an arrival that does not hold
    navBtn.classList.toggle('btn--primary', !o.doubt);
    overlay.highlight(null);
    overlay.choose(o.id);
    renderChoices();
    renderSummaryLine();
    refreshExport();
    ready?.show(o.plan && o.board ? { name: routeTitle(placed()), track: o.plan.points, answers: o.asked, fetchedAt: o.board.fetchedAt, stale: o.board.stale } : null);
    sayHazardsOnce();
    // Shown again when a calculation ends: the menu stays under the finger of who is choosing
    if (!o.board || shareMenu.hidden) openShare(false);
  }

  function choose(id: RouteChoice) {
    const o = options[id];
    pressed = true;
    if (chosenId() !== id || isoMode() !== (id === 'fast')) {
      setCalc(id === 'fast' ? 'isochrone' : 'polar');
      publish();
      showChosen();
      if (o.ocean) ctx.announce(oceanLead(o.ocean));
      else if (o.result && o.doubt) ctx.announce(`${TITLE[id]}${L(' : ', ': ')}${o.doubt.text}`);
      else if (o.result) ctx.announce(L(`${TITLE[id]} : durée ${formatDuration(o.result.durationH)}, arrivée ${dayTimeFmt.format(o.result.etaMs)}.`, `${TITLE[id]}: duration ${formatDuration(o.result.durationH)}, arrival ${dayTimeFmt.format(o.result.etaMs)}.`));
    }
    if (o.state === 'idle' || o.state === 'failed') void (tooLate ? computeAll() : run(o));
  }

  const TITLE: Record<RouteChoice, string> = { fast: L('Au plus rapide', 'Fastest'), short: L('Au plus court', 'Shortest') };
  /** « vendredi » matters only when it is not today. */
  const clock = (ms: number) => (sameDay(ms, Date.now()) ? timeFmt : dayTimeFmt).format(ms);
  function renderChoices() {
    if (!polarMode() || !complete()) return choices.show([], 'short');
    if (ocean()) {
      const { state, ocean: t } = options.short;
      const title = L('Traversée', 'Crossing');
      const card: Choice = t
        ? { id: 'short', title, state: 'ready', main: durationText(t.departureMs, t.estimate.end), detail: `${aboutText(t.estimate.end)} · ${formatNauticalMiles(t.totalKm)}`, note: [...t.passages.filter((p) => p.passage.canal).map((p) => L(`par ${p.passage.name}`, `via ${p.passage.name}`)), ...(t.run && !t.run.arrived ? [L(`vent prévu jusqu’au ${dayMonth.format(t.run.endMs)}`, `wind forecast until ${dayMonth.format(t.run.endMs)}`)] : [])].join(' · ') || undefined }
        : { id: 'short', title, state, main: state === 'failed' ? L('Impossible', 'Not possible') : L('À calculer', 'To calculate'), detail: state === 'failed' ? L('voir pourquoi', 'see why') : undefined };
      return choices.show([card], 'short');
    }
    const list = (['fast', 'short'] as const).map((id): Choice => {
      const o = options[id];
      const steps = id === 'fast' && wp.points.length > 2 ? L('sans vos étapes', 'without your stops') : undefined;
      if (o.state !== 'ready' || !o.result) return { id, title: TITLE[id], state: o.state, main: o.state === 'failed' ? L('Impossible', 'Not possible') : L('À calculer', 'To calculate'), detail: o.state === 'failed' ? L('voir pourquoi', 'see why') : steps };
      const judged = o.met ? judge(o.met, limits()) : null;
      const why = judged?.breaches.filter((b) => b !== 'gustUnknown' && b !== 'waveUnknown').map((b) => BREACH_WORDS[b]).join(', ');
      const note = !judged ? undefined : !judged.breaches.length ? (judged.calm ? L('possible, trop calme', 'possible, too calm') : L('dans les limites', 'within limits')) : why ? L(`hors limites : ${why}`, `outside limits: ${why}`) : L('limites non vérifiables', 'limits cannot be checked');
      const unknown = judged && !judged.breaches.length && unknownStreams(judged.passages).length ? { short: L('courant non connu dans un passage', 'stream not known in a passage') } : null;
      const drift = judged && !judged.breaches.length ? driftOf(judged.passages, units()) : null;
      const wary = unknown ?? (drift ? { short: drift } : null) ?? (judged && !judged.breaches.length ? portsAt(judged.departureMs, judged.etaMs)?.caution : null);
      const even = notFaster();
      const title = !even ? TITLE[id] : id === 'fast' ? L('Route optimisée', 'Optimised route') : o.doubt ? TITLE.short : L('Au plus court et au plus rapide', 'Shortest and fastest');
      if (even && id === 'fast' && chosenId() !== 'fast') return { id, title, state: 'ready', line: o.doubt ? L('Route optimisée : sans gain.', 'Optimised route: no gain.') : L(`Route optimisée : ${formatDuration(o.result.durationH)}, sans gain.`, `Optimised route: ${formatDuration(o.result.durationH)}, no gain.`) };
      if (o.doubt) return { id, title, state: 'ready', main: o.doubt.blocked ? L('Pas à cette heure', 'Not at this time') : L('Arrivée non fiable', 'Arrival not reliable'), detail: [o.doubt.blocked ? L(`courant trop fort ${o.doubt.where}`, `stream too strong ${o.doubt.where}`) : L(`${formatDuration(o.result.durationH)} sans le courant contraire ${o.doubt.where}`, `${formatDuration(o.result.durationH)} without the foul stream ${o.doubt.where}`), formatNauticalMiles(o.result.distKm), steps ?? ''].filter(Boolean).join(' · '), note, fits: judged ? false : undefined };
      return { id, title, state: 'ready', main: formatDuration(o.result.durationH), detail: [L(`arr. ${clock(o.result.etaMs)}`, `arr. ${clock(o.result.etaMs)}`), formatNauticalMiles(o.result.distKm), steps ?? (even && id === 'fast' ? L('pas plus rapide ici', 'no faster here') : '')].filter(Boolean).join(' · '), note: wary?.short ?? note, fits: wary || (judged?.calm && !judged.breaches.length) ? undefined : !judged || (judged.breaches.length && !why) ? undefined : !judged.breaches.length };
    });
    const best = bestChoice();
    choices.show(best ? [...list, best] : list, chosenId());
  }

  /** « Meilleur départ » beside the two routes, until its hour is the one planned. */
  function bestChoice(): Choice | null {
    const title = L('Meilleur départ', 'Best departure');
    if (sweepAbort) return { id: 'best', title, state: 'working' };
    if (!shownSweep) return null;
    const r = verdictOf(shownSweep).recommended;
    if (!r) return { id: 'best', title, state: 'failed', main: L('Aucun', 'None'), detail: L('voir pourquoi', 'see why') };
    if (r.departureMs === departure) return null;
    return { id: 'best', title, state: 'ready', main: clock(r.departureMs), detail: L(`${formatDuration(r.durationH)} · arr. ${clock(r.etaMs)}`, `${formatDuration(r.durationH)} · arr. ${clock(r.etaMs)}`), ...bestNote(r) };
  }
  function bestNote(r: JudgedOk): Pick<Choice, 'note' | 'fits'> {
    const drift = driftOf(r.passages, units());
    const wary = drift ? { short: drift } : portsAt(r.departureMs, r.etaMs)?.caution;
    if (!wary && r.calm) return { note: L('possible, trop calme', 'possible, too calm') };
    return wary ? { note: wary.short } : { note: L('dans les limites', 'within limits'), fits: true };
  }
  function takeBest() {
    const r = shownSweep && verdictOf(shownSweep).recommended;
    if (r) leaveAt(r.departureMs);
    else sweepBox.scrollIntoView?.({ block: 'nearest' });
  }
  function leaveAt(ms: number) {
    setDeparture(ms);
    ctx.announce(L(`Départ fixé ${dayTimeFmt.format(ms)}. Calcul du plan de passage.`, `Departure set to ${dayTimeFmt.format(ms)}. Calculating the passage plan.`));
    departureChanged();
  }

  /** Both routes, the direct one first; the optimised one by itself only when it is cheap to have. */
  async function computeAll() {
    const mine = turn;
    if (when === 'now') {
      departure = minuteNow();
      depInput.value = inputValue(departure);
    }
    if (when === 'before' && !(await leaveInTime())) return;
    if (stopped || mine !== turn) return;
    await run(options.short);
    if (stopped || mine !== turn || !polarMode()) return;
    if (ocean()) return;
    if (chosenId() === 'fast') await run(options.fast);
    else if (options.short.state === 'ready' && fastComesFree()) await run(options.fast, true);
  }

  /** « Arriver avant »: the departure becomes the last one that arrives in time; false when there is none, or when overtaken. */
  async function leaveInTime(): Promise<boolean> {
    const ctrl = new AbortController();
    latestAbort = ctrl;
    const o = chosen();
    const marginPct = Math.max(prefs.marginPct, MIN_MARGIN_PCT);
    const byMs = arrive.byMs();
    const nowMs = Date.now();
    arrive.say(L('Recherche du dernier départ possible…', 'Looking for the latest possible departure…'));
    const none = (text: string, onLimits = false) => {
      tooLate = true;
      // Said beside the hour asked, and again where the plan would be
      arrive.say(text);
      o.state = 'failed';
      clear(o.body);
      o.body.append(h('div.state.state--error.route__over', { 'data-testid': 'route-arrive-none' }, text, onLimits ? limitsButton() : null));
      showChosen();
      return false;
    };
    const tooFar = () => none(L('Sur une longue traversée, la prévision s’arrête avant l’arrivée : aucun dernier départ ne peut être calculé. Choisissez un départ, la période d’arrivée sera donnée.', 'On a long crossing the forecast ends before the arrival: no latest departure can be worked out. Choose a departure, the period of arrival will be given.'));
    if (ocean()) return tooFar();
    try {
      const { points } = await followedNow();
      if (ctrl.signal.aborted) return false;
      if (ocean()) return tooFar();
      if (!polarMode()) {
        const leave = Math.floor((byMs - (pathLength(points) / speed) * HOUR) / 60_000) * 60_000;
        if (ctrl.signal.aborted) return false;
        if (leave < nowMs) return none(latestText({ found: null, inTime: 0, breaches: [], soonestMs: nowMs + byMs - leave, reason: null }, byMs, 0));
        departure = leave;
        arrive.say(L(`Dernier départ : ${dayTimeFmt.format(leave)}, à vitesse fixe. Ni vos limites ni les passages ne sont vérifiés.`, `Latest departure: ${dayTimeFmt.format(leave)}, at a fixed speed. Neither your limits nor the passages are checked.`));
      } else {
        const { sail } = await sailOver(points, nowMs, byMs, ctrl.signal);
        const r = await latestDeparture(sail, { byMs, notBeforeMs: nowMs, marginPct, limits: limits() }, { isCancelled: () => ctrl.signal.aborted });
        if (!r || ctrl.signal.aborted) return false;
        const text = latestText(r, byMs, marginPct);
        if (!r.found) return none(text, r.inTime > 0);
        departure = r.found.departureMs;
        arrive.say(text);
      }
      depInput.value = inputValue(departure);
      publish();
      return true;
    } catch (e) {
      if (ctrl.signal.aborted || stopped) return false;
      none('');
      clear(o.body);
      showFailure(o.body, e, () => void computeAll());
      return false;
    }
  }

  /**
   * The model's current over a route, asked as the optimiser asks it: every duration shown counts the same
   * water, or the gain of one route on another would be the current's. Optional: null when the free
   * tier would make it wait, when the request fails, or when no current is forecast there.
   */
  async function streamOver(points: LatLon[], fromMs: number, toMs: number, signal: AbortSignal, client: typeof ctx.client = ctx.client): Promise<CurrentGrid | null> {
    const grid = gridAround(points, routingLocations(pathLength(points)));
    if (ctx.client.budget.waitFor(currentGridRequest(grid, fromMs, toMs, Date.now()).cost) > 0) return null;
    const data = await fetchCurrentGrid(client, grid, fromMs, toMs, Date.now(), signal);
    const stream = data && new CurrentGrid(data);
    return stream && (stream.endMs ?? -Infinity) > fromMs ? stream : null;
  }
  const currentFrom = (stream: CurrentGrid | null): CurrentFn | undefined => (stream ? (p, t) => stream.at(p, t) : undefined);

  /** The route ready to be sailed from any departure between two times, with the wind, gusts and waves of the forecast. */
  async function sailOver(points: LatLon[], fromMs: number, toMs: number, signal: AbortSignal): Promise<{ sail: Sail }> {
    const samples = planRoute(points, fromMs, 4 * KM_PER_NM);
    const [hourly, waves] = await Promise.all([fetchRouteHourly(ctx.client, samples, fromMs, toMs, Date.now(), signal), fetchRouteWaves(ctx.client, samples, fromMs, toMs, Date.now(), signal)]);
    if (signal.aborted || learnClock(hourly.zones)) throw new DOMException('Another hour', 'AbortError');
    const wind = alongRouteWind(samples, hourly.blocks.map((b) => seriesFromBlock(b, KN_PER_MS)));
    const current = currentFrom(await streamOver(points, fromMs, toMs, signal));
    if (signal.aborted) throw new DOMException('Another hour', 'AbortError');
    const gustAt: GustFn = (i, t) => {
      const g = pickHour(hourly.blocks[i], t).gusts;
      return g === null ? null : g * KN_PER_MS;
    };
    const input = { points, polar: resolvePolar(prefs), efficiency: prefs.efficiency, settings: sailSettings(prefs), wind, current, windText: (kn: number) => windText(kn, units()) };
    return { sail: (t) => evaluateDeparture(input, t, gustAt, samples.map((sm) => sm.distKm), waves?.at) };
  }

  /** The passage at the fixed speed. */
  const steadyNodes = (points: LatLon[]): RouteNode[] => {
    let km = 0;
    return points.map((p, i) => ({ lat: p.lat, lon: p.lon, tMs: departure + ((km += i ? haversine(points[i - 1], p) : 0) / speed) * HOUR }));
  };

  /** The passes with a rule on this plan, and in a moment the departure that meets them. */
  function gatesNode(o: RouteOption, nodes: RouteNode[], sail?: Sail, passages = o.met?.passages ?? []): HTMLElement | null {
    const view = renderGates({ gates: gateCrossings(nodes, { notBeforeMs: Date.now() }), passages, units: units(), startMs: departure, onLeave: leaveAt });
    const [mine, planned] = [turn, departure];
    const isCancelled = () => stopped || mine !== turn;
    const listed = view && passHours(gateCrossings(nodes), planned, limits(), { sail, notBeforeMs: Date.now(), isCancelled }).then((list) => { if (list.length) view.hours(list); });
    if (view?.wanted && sail) {
      void fittingDeparture(sail, planned, limits(), { notBeforeMs: Date.now(), isCancelled }).then(async (found) => {
        await listed;
        if (!isCancelled() && found && found.departureMs !== planned) ctx.announce(view.offer(found, planned));
      });
    }
    if (!view?.wanted) return view?.root ?? null;
    o.pass = view.root;
    return null;
  }

  /** Asked at night by who sails by day: the same route after sunrise, when it is within the limits and its passes are right. */
  function morningNode(o: RouteOption, sail: Sail | undefined, from: LatLon): HTMLElement | null {
    if (when !== 'now' || !sail || !o.met || !judge(o.met, limits()).breaches.includes('night')) return null;
    const rise = sunEvents(departure / 1000, 24, from.lat, from.lon).find((e) => e.kind === 'rise');
    if (!rise) return null;
    const step = 5 * 60_000;
    const e = sail(Math.ceil((rise.t * 1000) / step) * step);
    if (!e.ok || judge(e, limits()).breaches.length || arrivalDoubt(e.passages, units())) return null;
    return h('div.route-morning', { 'data-testid': 'route-morning' }, h('p', null, L('De jour, dans vos limites :', 'In daylight, within your limits:')), h('button.btn', { type: 'button', onclick: () => leaveAt(e.departureMs) }, L(`Partir ${dayTimeFmt.format(e.departureMs)}`, `Leave ${dayTimeFmt.format(e.departureMs)}`)));
  }

  /** The optimiser joins two points: without steps, within its range, and with free quota to spare. */
  function fastComesFree(): boolean {
    if (wp.points.length !== 2 || navigator.onLine === false) return false;
    const [a, b] = wp.points;
    const km = pathLength([a, b]);
    if (km > ROUTING_SHORT_NM * KM_PER_NM || routingLimitMessage(km, departure, Date.now())) return false;
    const grid = gridAround([a, b], routingLocations(km));
    const { cost } = windGridRequest(grid, departure, departure + routingDays(km) * DAY, Date.now());
    const { budget } = ctx.client;
    return budget.waitFor(cost) === 0 && budget.usage().hour + cost < CEILINGS.hour * AUTO_QUOTA_SHARE;
  }

  /** Compute one route; `quiet`: nobody asked for it, a failure is not worth a word. */
  async function run(o: RouteOption, quiet = false) {
    reset(o);
    o.state = 'working';
    o.abort = new AbortController();
    const ctrl = o.abort;
    showChosen();
    try {
      if (ocean()) await computeOcean(o, ctrl);
      else if (!polarMode()) await computeSimple(o, ctrl);
      else if (o.id === 'fast') await computeIsochrone(o, ctrl);
      else await computePolar(o, ctrl);
      if (ctrl.signal.aborted) return;
      o.state = o.result ? 'ready' : 'failed';
    } catch (e) {
      if (ctrl.signal.aborted || stopped) return;
      clear(o.body);
      o.state = quiet ? 'idle' : 'failed';
      // Overtaken by another question about the coast: only an offer to ask again
      if (!quiet) showFailure(o.body, e, () => void run(o));
    }
    showChosen();
    if (o.state === 'ready' && o === chosen()) {
      foldIfFree();
    }
  }
  /** The answer is there: on a phone the fields make room for it, unless one is being used. */
  function foldIfFree() {
    const using = document.activeElement;
    if (!dateAsked && using !== depInput && !fields.root.contains(using) && !(when === 'before' && setup.contains(using))) foldOnResult();
  }
  function foldOnResult() {
    clearTimeout(foldTimer);
    const wait = touchedAt + FOLD_QUIET_MS - performance.now();
    // Never under the finger: the next touch would fall on something else
    if (compact() && wait > 0) {
      foldTimer = window.setTimeout(() => {
        if (chosen()?.state === 'ready') foldIfFree();
      }, wait);
      return;
    }
    setFolded(true);
    if (!compact()) return;
    askRoom('half');
    // The host scrolls on a phone, and stays from one tool to the next
    host.scrollTop = 0;
  }
  /** The route was brought in sight once for these places: after that the map is the sailor's. */
  let shownAll = true;
  function bringInSight() {
    if (shownAll || !complete() || !panel.root.isConnected) return;
    // Which side of the world an ocean route goes by is only known with its way by water
    if (ocean() && !followed) return;
    shownAll = true;
    showAll();
  }

  /** One place for the failure states every request shares. */
  function showFailure(out: HTMLElement, e: unknown, retry: () => void) {
    if (e instanceof RateLimitedError) {
      ctx.notices.rateLimited(e, retry);
      out.append(h('div.state', null, L('La demande est reportée : la limite de requêtes gratuites est atteinte pour le moment.', 'The request is postponed: the limit of free requests is reached for the moment.')));
      return;
    }
    out.append(
      h('div.state.state--error', { role: 'alert' }, e instanceof RoutingDataError ? e.message : L('La météo du trajet n’a pas pu être chargée.', 'The weather along the route could not be loaded.'), h('button.btn', { type: 'button', onclick: retry }, icon(ICONS.refresh), L('Réessayer', 'Try again')))
    );
  }

  const staleNote = (out: HTMLElement, forecast: { stale: boolean; fetchedAt: number }) => {
    // An old cached forecast must say so before anyone plans a passage on it
    if (forecast.stale) out.append(h('p.tab-stale', { role: 'status' }, icon(ICONS.info), L(`Prévision hors ligne du ${staleFmt.format(forecast.fetchedAt)} : elle peut avoir changé.`, `Offline forecast of ${staleFmt.format(forecast.fetchedAt)}: it may have changed.`)));
  };

  /** Everything to say at the head of the plan; other checks of the route add theirs here. */
  function planWarnings(legs: PlanLeg[], way: { nodes: RouteNode[]; wind: PassageWind }, multiDay: boolean, withCurrent: boolean, onPlan = true): PlanWarning[] {
    // A pass with a rule has its own line above
    const ruled = gateCrossings(way.nodes).map((g) => g.gate.name);
    const met = crossings(way.nodes, way.wind);
    // On the plan, what the stream does to the arrival belongs to the same line; the sheet has a line for it
    const held = (c: (typeof met)[number]) => (!onPlan || !c.held ? '' : c.held === 'stopped' ? L(' Plus fort que votre bateau : pas d’heure d’arrivée.', ' Faster than your boat: no time of arrival.') : L(' Non compté : arrivée non fiable.', ' Not counted: arrival not reliable.'));
    const streams: PlanWarning[] = met.filter((c) => !ruled.includes(c.name)).map((c) => ({ text: `${crossingText(c, multiDay ? dayTimeFmt : timeFmt, units())}${held(c)}`, danger: c.against || c.windAgainst || c.across || !!c.held || !c.stream }));
    if (met.some((c) => c.stream)) streams.push({ note: !!arrivalDoubt(met, units()), text: arrivalDoubt(met, units()) ? STREAMS_SOURCE : withCurrent ? STREAMS_UNDERSTATED : STREAMS_IGNORED });
    const path = legs.length ? [legs[0].from, ...legs.map((l) => l.to)] : [];
    const names = path.map((_, i) => legs[i - 1]?.toName ?? String(i + 1));
    const report = hazardReports.get(keyOf(path)) ?? { hazards: [], unread: true, outside: false };
    const dangers = hazardSentences(report, names).map((text, i) => ({ text, danger: i < new Set(report.hazards.map((z) => z.leg)).size || report.unread || report.outside, note: true }));
    return [...dangers, ...streams];
  }

  /** The passage plan of a result: summary, legs, assumptions; choosing a leg shows it on the map and moves the timeline. */
  function planNode(o: RouteOption, legs: PlanLeg[], calc: 'polar' | 'isochrone', source: { fetchedAt: number; stale: boolean }, coast: { status: CoastStatus; cellKm?: number; clearanceNm?: number }, current: { maxKn: number; endMs: number | null } | null | undefined, way: { nodes: RouteNode[]; wind: PassageWind; sail?: Sail }, notes: Node[] = []): HTMLElement {
    const sail = sailSettings(prefs);
    const summary = summarize(legs, departure, prefs.marginPct);
    const base = profilePolar(prefs);
    const multiDay = !sameDay(departure, summary.etaMs);
    const input = { units: units(), calc, profileLabel: base.label, imported: polarOrigin(prefs) === 'imported', modelBoats: base.boats, edited: isEdited(prefs), settings: sail, marginPct: prefs.marginPct, stepMin: stepMin(), fetchedAt: source.fetchedAt, stale: source.stale, current, coast };
    const warnings = planWarnings(legs, way, multiDay, !!current);
    const doubt = (o.doubt = arrivalDoubt(crossings(way.nodes, way.wind), units()));
    const ruled = gateCrossings(way.nodes).map((c) => c.gate.name);
    if (doubt) doubt.told = doubt.names.every((n) => ruled.includes(n));
    const ports = o.met && portsAt(departure, doubt ? null : summary.etaMs);
    const gates = gatesNode(o, way.nodes, way.sail);
    if (!o.pass) o.pass = morningNode(o, way.sail, way.nodes[0]);
    const node = renderPlan({
      legs,
      summary,
      assumptions: assumptions(input),
      distUnit: 'NM',
      units: units(),
      boat: boatChosen(prefs) ? base.label : L(`profil par défaut : ${base.label}`, `default profile: ${base.label}`),
      multiDay,
      // Its pass says it, among the gates or the warnings
      doubt: doubt && { ...doubt, told: true },
      access: ports?.nodes(),
      tides: ports?.tides,
      verdict: o.met ? (o.verdict = verdictNode(o)) : null,
      gates,
      conditions: o.met,
      placeOf: (label) => (/^\d+$/.test(label) ? placed()[Number(label) - 1]?.name : undefined),
      warnings,
      notes,
      onSelect: (leg) => {
        if (!leg) {
          overlay.highlight(null);
          return;
        }
        overlay.highlight(leg.from, leg.to);
        ctx.store.update({ time: new Date(leg.endMs).toISOString() });
        const passed = (l: PlanLeg) => `${dayTimeFmt.format(l.endMs)}${doubt && l.endMs > doubt.fromMs ? ` (${WITHOUT_STREAM})` : ''}`;
        ctx.announce(L(`Tronçon affiché sur la carte. Arrivée au point ${leg.toName ?? leg.index + 2} ${passed(leg)} ; la frise est placée à cette heure.`, `Leg shown on the map. Arrival at waypoint ${leg.toName ?? leg.index + 2} ${passed(leg)}; the timeline is set to that time.`));
      }
    });
    // Name the models and runs behind the wind, read at the departure as the place forecast does
    const at = legs[0]?.from;
    const line = node.querySelector<HTMLElement>('[data-key="wind"] dd');
    const models = !at || source.stale ? Promise.resolve(null) : modelsAt(ctx, at, Math.floor(departure / 1000), Math.ceil(summary.etaMs / 1000), routeZone());
    if (line && !source.stale) {
      void models.then((told) => {
        const row = assumptions({ ...input, models: told }).find((r) => r.key === 'wind');
        if (row) line.textContent = row.value;
      });
    }
    o.board = {
      boatModel: base.label,
      boatKnown: boatChosen(prefs),
      legs,
      ...summary,
      doubt,
      light: legs.length ? (lightInDoubt(passageLight(legNodes(legs)), doubt) ?? lightSentence(passageLight(legNodes(legs)), timeFmt)) : '',
      units: units(),
      gates: gateCrossings(way.nodes, { notBeforeMs: Date.now() }).map((c) => {
        const p = passageOf(c, o.met?.passages ?? []);
        return { text: gateText(c, p, units(), departure), danger: gateMissed(c) || !!p && (p.against || p.across || p.windAgainst) };
      }),
      warnings: [...(ports?.texts ?? []).map((text) => ({ text, danger: ports!.caution !== null })), ...planWarnings(legs, way, multiDay, !!current, false)],
      fetchedAt: source.fetchedAt,
      stale: source.stale,
      models
    };
    return node;
  }

  /** The way out, kept while its way back is prepared: both are told ashore. */
  let outward: (ShoreLeg & { back: string }) | null = null;
  const places = (list: readonly LatLon[]) => list.map((p) => `${p.lat},${p.lon}`).join(';');
  const outwardOf = (points: readonly LatLon[], leaveMs: number): ShoreLeg | null => (outward && outward.back === places(points) && outward.departureMs < leaveMs && outward.etaMs > Date.now() ? outward : null);

  /** The same route the other way, leaving at the first whole hour after this arrival (margin included). */
  function returnButton(etaMs: number, doubt: ArrivalDoubt | null = null): HTMLElement {
    let leave = (Math.floor(withMargin(departure, etaMs, prefs.marginPct) / HOUR) + 1) * HOUR;
    // For a sailor who only sails by day, the first hour of daylight there (none in polar night)
    const from = wp.points[wp.points.length - 1];
    if (limits().daylightOnly) for (let k = 0; k < 24; k++) if (!isDark(from, leave + k * HOUR)) { leave += k * HOUR; break; }
    return h(
      'div.route__return',
      null,
      h('button.btn', { type: 'button', onclick: () => {
        const points = placed();
        const link = points.some((p) => p.here) ? null : routeLink();
        outward = { departureMs: departure, etaMs, doubt, url: link && routeUrl({ ...link, departure: new Date(departure).toISOString() }), back: places(points.slice().reverse()) };
        setDeparture(leave);
        wp.replace(points.reverse());
        ctx.announce(L(`Route inversée, départ ${dayTimeFmt.format(leave)}. Calcul du retour.`, `Route reversed, departure ${dayTimeFmt.format(leave)}. Calculating the return.`));
      } }, L('Préparer le retour', 'Prepare the return')),
      h('span.muted.small', null, doubt ? L('Même route en sens inverse. L’arrivée n’étant pas fiable, choisissez vous-même l’heure du départ.', 'Same route the other way. As the arrival is not reliable, choose the time of departure yourself.') : L(`Même route en sens inverse, départ ${dayTimeFmt.format(leave)}, à changer selon votre escale.`, `Same route the other way, departure ${dayTimeFmt.format(leave)}, to change to suit your stopover.`))
    );
  }

  /**
   * Said at the head of a result that ends days from now: what such a forecast is worth, and where its
   * wind comes from. `gridKm`: the spacing of the wind places of an optimised route.
   */
  function longNote(etaMs: number, gridKm?: number): HTMLElement | null {
    if (etaMs - Date.now() <= LONG_MS) return null;
    const grid = gridKm ? L(` La route optimisée ne relève le vent que tous les ${formatNauticalMiles(gridKm)} environ.`, ` The optimised route reads the wind only every ${formatNauticalMiles(gridKm)} or so.`) : '';
    return h('p.route__caution', { role: 'note', 'data-testid': 'route-long-note' }, icon(ICONS.info), L(`Trajet de plusieurs jours, à prendre avec prudence : la prévision est la plus sûre aujourd’hui et demain, une tendance du 3ᵉ au 5ᵉ jour, une idée générale ensuite. Le vent vient des modèles les plus fins au début, puis de modèles mondiaux à plus longue échéance, moins précis. Refaites le calcul en route.${grid}`, `A passage of several days, to be taken with caution: the forecast is surest today and tomorrow, a trend from day 3 to day 5, a general idea beyond. The wind comes from the finest models at first, then from global models that reach further, less precise. Work it out again on the way.${grid}`));
  }

  const coastOf = (f: FollowedRoute) => ({ status: f.status, ...(f.answer?.ok ? { cellKm: f.answer.cellKm, clearanceNm: clearance } : {}) });

  /** The path followed, with a word on the wait while the coast is being checked. */
  async function followedFor(out: HTMLElement, ctrl: AbortController): Promise<FollowedRoute> {
    const wait = h('div.state.route__coast-wait', { role: 'status' }, L('Vérification du trait de côte…', 'Checking the coastline…'));
    if (mode.id === 'boat' && !followed?.answer) out.append(wait);
    const f = await followedNow();
    wait.remove();
    ctrl.signal.throwIfAborted();
    return f;
  }

  /** At a constant speed: the weather along the way, no passage plan. */
  async function computeSimple(o: RouteOption, ctrl: AbortController) {
    const route = await followedFor(o.body, ctrl);
    if (ocean()) return computeOcean(o, ctrl);
    const samples = planRoute(route.points, departure, speed);
    o.body.append(h('div.state', { role: 'status' }, h('div.skeleton.route__skeleton'), L(`Chargement de la météo en ${samples.length} points…`, `Loading the weather at ${samples.length} points…`)));
    const forecast = await fetchRouteForecast(ctx.client, samples, Date.now(), ctrl.signal);
    if (ctrl.signal.aborted || learnClock(forecast.zones)) return;
    clear(o.body);
    staleNote(o.body, forecast);
    const last = samples[samples.length - 1];
    o.result = { etaMs: last.etaMs, durationH: (last.etaMs - departure) / HOUR, distKm: last.distKm };
    renderResults(o, forecast.rows, route, forecast.stale ? forecast.fetchedAt : null);
  }

  const oceanNode = (t: OceanTold) => renderOcean(t, (followed ? coastParts(followed) : []).filter((x) => x.note).map((x) => h('p.small', null, x.text)));
  const oceanLead = (t: OceanTold) => {
    const { end } = t.estimate;
    return L(`Traversée de ${formatNauticalMiles(t.totalKm)}, ${durationText(t.departureMs, end)}, arrivée ${[aboutText(end), betweenText(end)].filter(Boolean).join(', ')}.`, `Crossing of ${formatNauticalMiles(t.totalKm)}, ${durationText(t.departureMs, end)}, arrival ${[aboutText(end), betweenText(end)].filter(Boolean).join(', ')}.`);
  };

  /** An ocean crossing: the forecast wind for as long as there is one, a stated average after it. */
  async function computeOcean(o: RouteOption, ctrl: AbortController) {
    ctx.loading.begin('route-ocean');
    try {
      const route = await followedFor(o.body, ctrl);
      // Straight across a continent, a duration would mean nothing
      if (route.status === 'no-way') throw new RoutingDataError(coastSentences(route)[0]);
      if (!route.answer) throw new RoutingDataError(L('La carte des côtes n’a pas pu être lue : aucune route par mer ne peut être donnée.', 'The map of the coasts could not be read: no way by sea can be given.'));
      const { points, names } = route;
      const now = Date.now();
      const polar = polarMode() ? resolvePolar(prefs) : null;
      const sail = sailSettings(prefs);
      const pace = polar ? oceanPace(polar, sail) : oceanPace(speed / KM_PER_NM);
      const swept = polar && adjustPolar(polar, sail.minTwa);
      const until = now + FORECAST_MS;
      let run: OceanTold['run'] = null;
      let wavesKnown = false;
      let source: { stale: boolean; fetchedAt: number } | null = null;
      if (departure < until - DAY) {
        const samples = oceanSamples(points, reachKm(now, departure, pace));
        const wait = h('div.state', { role: 'status' }, h('div.skeleton.route__skeleton'), L(`Chargement du vent en ${samples.length} points…`, `Loading the wind at ${samples.length} points…`));
        o.body.append(wait);
        const client = noting(ctx.client, o.asked);
        const [hourly, waves] = await Promise.all([fetchRouteHourly(client, samples, departure, until, now, ctrl.signal), fetchRouteWaves(client, samples, departure, until, now, ctrl.signal).catch(() => null)]);
        // The last place asked is not the port of arrival
        if (ctrl.signal.aborted || learnClock({ start: hourly.zones.start, end: null })) return;
        wait.remove();
        const series = hourly.blocks.map((b) => seriesFromBlock(b, KN_PER_MS));
        const nearest = (km: number) => samples.reduce((best, s, i) => (Math.abs(s.distKm - km) < Math.abs(samples[best].distKm - km) ? i : best), 0);
        run = sailOcean({
          points,
          departureMs: departure,
          untilMs: until,
          toKm: samples[samples.length - 1].distKm,
          speed: (twa, kn) => {
            if (!swept) return speed / KM_PER_NM;
            const { alongKn } = sailSpeed(swept, twa, kn, sail);
            return alongKn < sail.minAlongKn ? 0 : alongKn;
          },
          wind: alongRouteWind(samples, series),
          gust: alongRouteGust(samples, series),
          wave: (km, t) => waves?.at(nearest(km), t) ?? null,
          dayOf: (t) => dayMonth.format(t)
        });
        // No wind at all came back: nothing was sailed
        if (run.km === 0 && run.calmH === 0) run = null;
        wavesKnown = waves !== null;
        source = hourly;
      }
      const totalKm = pathLength(points);
      const estimate = oceanEstimate({ totalKm, departureMs: departure, run, sureUntilMs: now + SURE_MS, pace });
      const line = samplePolyline(points, 10);
      const passages = (route.added && route.answer.ok ? (route.answer.passages ?? []) : []).flatMap((id) => {
        const passage = OCEAN_PASSAGES.find((p) => p.id === id);
        if (!passage) return [];
        const mid = passage.mid ?? passage.track[passage.track.length >> 1];
        return [{ passage, km: line.reduce((a, b) => (haversine(b, mid) < haversine(a, mid) ? b : a)).distKm }];
      });
      const told: OceanTold = { departureMs: departure, totalKm, estimate, run, sureUntilMs: now + SURE_MS, pace, boat: polar ? profilePolar(prefs).label : null, passages, limits: limits(), ownLimits: ctx.settings.get().windowChosen, wavesKnown, units: units() };
      o.ocean = told;
      o.result = { etaMs: estimate.end.ms, durationH: (estimate.end.ms - departure) / HOUR, distKm: totalKm };
      // No hour at any point: neither the export nor the navigation may show one
      o.plan = { points: points.slice(), names, etasMs: points.map(() => null), legs: [], distUnit: 'NM', coast: route.status };
      clear(o.body);
      if (source) staleNote(o.body, source);
      o.body.append(...[longNote(estimate.end.ms), oceanNode(told)].filter((x) => x !== null));
      ctx.announce(oceanLead(told));
    } finally {
      ctx.loading.end('route-ocean');
    }
  }

  /** Level 1: the user's own route, sailed through time at the polar speed for the forecast wind. */
  async function computePolar(o: RouteOption, ctrl: AbortController) {
    const results = o.body;
    const polar = resolvePolar(prefs);
    const eff = prefs.efficiency;
    const sail = sailSettings(prefs);
    ctx.loading.begin('route-polar');
    try {
      const route = await followedFor(results, ctrl);
      if (ocean()) return await computeOcean(o, ctrl);
      const { points, names } = route;
      const coast = coastOf(route);
      const total = pathLength(points);
      // Fetch far enough for a slow passage; running past the data stops the calculation, it never assumes a wind
      // Through a pass, the right departure may be two tides later
      const horizonMs = passageHorizonMs(total) + (gatesOn(points).length ? DAY : 0);
      const samples = planRoute(points, departure, 4 * KM_PER_NM);
      results.append(h('div.state', { role: 'status' }, h('div.skeleton.route__skeleton'), L(`Chargement du vent en ${samples.length} points…`, `Loading the wind at ${samples.length} points…`)));
      const client = noting(ctx.client, o.asked);
      const hourly = await fetchRouteHourly(client, samples, departure, departure + horizonMs, Date.now(), ctrl.signal);
      if (ctrl.signal.aborted || learnClock(hourly.zones)) return;
      const series: (HourlySeries | undefined)[] = hourly.blocks.map((b) => seriesFromBlock(b, KN_PER_MS));
      const wind = alongRouteWind(samples, series);
      // Over the same days as the optimiser: it then finds the answer already there
      const stream = await streamOver(points, departure, departure + Math.max(horizonMs, routingDays(total) * DAY), ctrl.signal, client);
      if (ctrl.signal.aborted) return;
      const current = currentFrom(stream);
      const res = timeStepRoute({ points, departureMs: departure, polar, efficiency: eff, settings: sail, wind, current, windText: (kn) => windText(kn, units()) });
      const way = { nodes: trackNodes(points, res.track), wind };
      await askHazards(res.ok ? points : points.slice(0, res.legs.length + 1));
      if (ctrl.signal.aborted) return;
      if (!res.ok && res.error.kind !== 'current' && total >= LONG_NM * KM_PER_NM) {
        // Days at sea do not stop at the first calm: the boat waits for the wind, and the arrival is a period
        outOfForecast = true;
        clear(results);
        return await computeOcean(o, ctrl);
      }
      clear(results);
      staleNote(results, hourly);
      const source = { fetchedAt: hourly.fetchedAt, stale: hourly.stale };
      const met = stream && res.ok ? { maxKn: res.maxCurrentKn, endMs: stream.endMs } : null;
      if (!res.ok) {
        results.append(
          // Not sailed as far as the pass: its hours are still told
          ...(gateCrossings(way.nodes).length ? [] : [gatesNode(o, steadyNodes(points))]).filter((x) => x !== null),
          h('div.state.state--error', { role: 'alert' }, res.error.message),
          ...(res.legs.length ? [h('h3.route__heading', null, L('Tronçons calculés avant l’arrêt', 'Legs calculated before it stopped')), planNode(o, legsFromTimeStep(points, res.legs, names), 'polar', source, coast, stream ? { maxKn: 0, endMs: stream.endMs } : null, way)] : []),
          cautionNode(polarOrigin(prefs), route.status, stream !== null)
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
      const waves = await fetchRouteWaves(client, samples, departure, departure + horizonMs, Date.now(), ctrl.signal).catch(() => null);
      if (ctrl.signal.aborted) return;
      const gustAt: GustFn = (i, t) => {
        const g = pickHour(hourly.blocks[i], t).gusts;
        return g === null ? null : g * KN_PER_MS;
      };
      const input = { points, polar, efficiency: eff, settings: sail, wind, current, windText: (kn: number) => windText(kn, units()) };
      const leaving: Sail = (t) => evaluateDeparture(input, t, gustAt, samples.map((sm) => sm.distKm), waves?.at);
      const judged = leaving(departure);
      o.met = judged.ok ? judged : null;
      o.seaKnown = waves !== null;
      o.result = { etaMs: res.etaMs, durationH: (res.etaMs - departure) / HOUR, distKm: total };
      await named();
      if (ctrl.signal.aborted) return;
      o.plan = { points: points.slice(), names, etasMs: [departure, ...legs.map((l) => l.endMs)], legs, distUnit: 'NM', coast: route.status };
      renderResults(o, rows, route, hourly.stale ? hourly.fetchedAt : null, polarExtra(res, polar, eff, total, legs, planNode(o, legs, 'polar', source, coast, met, { ...way, sail: leaving }, [h('p.small', null, currentSentence(met, res.etaMs)), ...coastParts(route).filter((x) => x.note).map((x) => h('p.small', null, x.text)), cautionNode(polarOrigin(prefs), route.status, stream !== null, waves !== null)]), o.doubt));
    } finally {
      ctx.loading.end('route-polar');
    }
  }

  /** The departure planner: one forecast request, the route sailed at each whole hour, a score table. */
  async function computeDepartures() {
    if (!complete()) return;
    clearSweep();
    const results = sweepBox;
    results.hidden = false;
    const polar = resolvePolar(prefs);
    // From the departure chosen, never in the past; the default one is simply the next hour
    const from = Math.max(Date.now(), departure);
    const asked = days;
    const candidates = departureCandidates(from, asked);
    const start = when !== 'now' ? candidates[0] : null;
    const first = candidates[0];
    const last = candidates[candidates.length - 1];
    const ctrl = new AbortController();
    sweepAbort = ctrl;
    renderChoices();
    const bar = h('progress', { max: '100', value: '0', 'aria-label': L('Progression de la comparaison des départs', 'Progress of the comparison of departures') });
    const barText = h('span.muted.small', null, L('Vérification du trait de côte…', 'Checking the coastline…'));
    const cancel = h('button.btn', { type: 'button', onclick: () => {
      ctrl.abort();
      sweepAbort = null;
      renderChoices();
      clear(results);
      results.append(h('p.muted', { role: 'status' }, L('Comparaison annulée.', 'Comparison cancelled.')));
      ctx.announce(L('Comparaison des départs annulée.', 'Comparison of departures cancelled.'));
    } }, L('Annuler', 'Cancel'));
    results.append(h('div.state.route__progress', { role: 'status' }, bar, barText, cancel));
    ctx.loading.begin('route-departures');
    results.scrollIntoView?.({ block: 'nearest' });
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
      if (learnClock(hourly.zones)) return queueMicrotask(() => void computeDepartures());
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
      const current = currentFrom(await streamOver(points, first, last + horizonMs, ctrl.signal));
      if (ctrl.signal.aborted) return;
      barText.textContent = L(`Calcul de ${candidates.length} départs…`, `Calculating ${candidates.length} departures…`);
      const input = { points, polar, efficiency: prefs.efficiency, settings: sailSettings(prefs), wind: alongRouteWind(samples, series), current, windText: (kn: number) => windText(kn, units()) };
      const evals = await sweepDepartures(
        input,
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
      const source = { stale: hourly.stale || (waves?.stale ?? false), fetchedAt: waves?.stale ? Math.min(hourly.fetchedAt, waves.fetchedAt) : hourly.fetchedAt };
      // « Conseillé » speaks of the weather only: what is known against the track goes with it
      const track = mode.id === 'boat' ? trackNote(await askHazards(points).catch(() => null), route.status === 'avoided') : null;
      if (ctrl.signal.aborted) return;
      // Judged only now: the limits may have changed while the dangers were read
      sweepAbort = null;
      const verdict = verdictOf({ evals });
      const waveAt = waves?.at ?? (() => null);
      const futures = createFutures({
        client: ctx.client,
        input,
        sampleKm,
        waveAt,
        sail: (t) => evaluateDeparture(input, t, gustAt, sampleKm, waveAt),
        results: () => verdictOf({ evals }).results,
        planned: () => departure,
        limits,
        own: () => ctx.settings.get().windowChosen,
        units,
        nameOf: (p) => nameOfPoint(p, ctx.map, mine()),
        onTake: leaveAt,
        announce: (text) => ctx.announce(text),
        onFailure: showFailure
      });
      const node = departuresNode(verdict, waves !== null, period(start), track, futures.root);
      clear(results);
      staleNote(results, source);
      results.append(h('div.route__days', null, daysGroup.root), node, cautionNode(polarOrigin(prefs), route.status, current !== undefined, true));
      shownSweep = { evals, days: asked, node, wavesKnown: waves !== null, from: start, track, futures };
      renderChoices();
      results.scrollIntoView?.({ block: 'nearest' });
      ctx.announce(L(`Comparaison des départs terminée. ${departureLead(verdict, limits(), units(), period(start), track)}${source.stale ? ` Prévision hors ligne du ${staleFmt.format(source.fetchedAt)}.` : ''}`, `Comparison of departures finished. ${departureLead(verdict, limits(), units(), period(start), track)}${source.stale ? ` Offline forecast of ${staleFmt.format(source.fetchedAt)}.` : ''}`));
    } catch (e) {
      if (ctrl.signal.aborted || stopped) return;
      sweepAbort = null;
      clear(results);
      renderChoices();
      showFailure(results, e, () => void computeDepartures());
    } finally {
      ctx.loading.end('route-departures');
    }
  }

  /** The departures judged; « Choisir » sets that departure and plans it. */
  function departuresNode(verdict: ReturnType<typeof judgeDepartures>, wavesKnown: boolean, over: string, track: string | null = null, futures: HTMLElement | null = null): HTMLElement {
    return renderDepartures({
      futures,
      ...verdict,
      limits: limits(),
      limitsChosen: ctx.settings.get().windowChosen,
      wavesKnown,
      onEditLimits: limitFields.open,
      units: units(),
      period: over,
      trackNote: track,
      portNote: (r) => portsAt(r.departureMs, r.etaMs)?.texts.join(' ') || null,
      goesRound: (followed?.added ?? 0) > 0,
      onChoose: leaveAt
    });
  }

  function polarExtra(res: Extract<TimeStepResult, { ok: true }>, polar: Polar, eff: number, totalKm: number, legs: PlanLeg[], plan: HTMLElement, doubt: ArrivalDoubt | null = null): RenderExtra {
    const mi = imperial(ctx);
    const hours = (res.etaMs - departure) / HOUR;
    const fixed = departure + (totalKm / speed) * HOUR;
    const tacking = res.legs.filter((l) => l.tackH > 0).length;
    const gybing = res.legs.filter((l) => l.mode === 'gybe').length;
    const without = doubt ? ` ${WITHOUT_STREAM}` : '';
    const lines = [L(`Calcul aux polaires (${polar.label}, rendement ${Math.round(eff * 100)} %) : durée ${formatDuration(hours)}${without}.`, `Calculated from the polars (${polar.label}, efficiency ${Math.round(eff * 100)}%): duration ${formatDuration(hours)}${without}.`)];
    if (!doubt) lines.push(L(`À vitesse fixe de ${knFmt.format(speed / KM_PER_NM)} nœuds, l’arrivée serait ${dayTimeFmt.format(fixed)}.`, `At a fixed speed of ${knFmt.format(speed / KM_PER_NM)} knots, the arrival would be ${dayTimeFmt.format(fixed)}.`));
    if (tacking > 0) lines.push(L(`${tacking} tronçon${tacking > 1 ? 's' : ''} face au vent, sous l’angle limite de la polaire : calculé en louvoyant au meilleur VMG, la distance réellement parcourue sera plus longue que celle affichée, et les bords eux-mêmes ne sont pas vérifiés contre la côte.`, `${tacking} leg${tacking > 1 ? 's' : ''} into the wind, inside the polar’s no-go angle: calculated by tacking at best VMG. The distance really sailed will be longer than the one shown, and the tacks themselves are not checked against the coast.`));
    if (gybing > 0) lines.push(L(`${gybing} tronçon${gybing > 1 ? 's' : ''} vent arrière : calculé en empannant au meilleur VMG, bords non vérifiés contre la côte.`, `${gybing} leg${gybing > 1 ? 's' : ''} running: calculated by gybing at best VMG, gybes not checked against the coast.`));
    const summary = summarize(legs, departure, 0);
    return {
      lead: doubt ? `${dstr(totalKm, mi)}. ${doubt.text}` : L(`${dstr(totalKm, mi)}, arrivée prévue ${dayTimeFmt.format(res.etaMs)}.`, `${dstr(totalKm, mi)}, expected arrival ${dayTimeFmt.format(res.etaMs)}.`),
      lines,
      mix: L(`Allures : ${summary.shares.map((s) => `${s.pct} % ${POINT_OF_SAIL_LABEL[s.pos]}`).join(', ')}.`, `Points of sail: ${summary.shares.map((s) => `${s.pct}% ${POINT_OF_SAIL_LABEL[s.pos]}`).join(', ')}.`),
      maxWind: res.legs.reduce<RenderExtra['maxWind']>((m, l) => (m && m.kn >= l.maxTws.kn ? m : l.maxTws), null),
      nodes: [plan, returnButton(res.etaMs, doubt)],
      etaAtKm: (km) => timeAtDistance(res.track, km)
    };
  }

  /** Level 2: isochrone optimisation between the first and last point, on a coarse wind grid and the land mask. */
  async function computeIsochrone(o: RouteOption, ctrl: AbortController) {
    const results = o.body;
    const step = stepMin();
    const polar = resolvePolar(prefs);
    const eff = prefs.efficiency;
    const sail = sailSettings(prefs);
    const start = wp.points[0];
    const end = wp.points[wp.points.length - 1];
    const directKm = pathLength([start, end]);
    const refuse = (msg: string, coast: CoastStatus = 'unchecked') => results.append(h('div.state.state--error', { role: 'alert' }, msg), cautionNode(polarOrigin(prefs), coast));
    const limit = routingLimitMessage(directKm, departure, Date.now());
    if (limit) return refuse(limit);
    const bar = h('progress', { max: '100', value: '0', 'aria-label': L('Progression du routage', 'Routing progress') });
    const barText = h('span.muted.small', null, L('Vérification du trait de côte…', 'Checking the coastline…'));
    const cancel = h('button.btn', { type: 'button', onclick: () => {
      ctrl.abort();
      reset(o);
      showChosen();
      results.append(h('p.muted', { role: 'status' }, L('Calcul annulé. Touchez « Au plus rapide » pour le reprendre.', 'Calculation cancelled. Tap “Fastest” to start it again.')));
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
      const grid = gridAround(area, routingLocations(directKm));
      // The way round may be longer than the straight line, and the forecast has an end
      const days = routingDays(pathLength(area));
      const toMs = departure + days * DAY;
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
        fetchWindGrid(noting(ctx.client, o.asked), grid, departure, toMs, Date.now(), ctrl.signal),
        askCurrent ? fetchCurrentGrid(noting(ctx.client, o.asked), grid, departure, toMs, Date.now(), ctrl.signal) : Promise.resolve(null)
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
      let close: ReturnType<typeof clearanceParts> = [];
      let result: Awaited<ReturnType<typeof runIsochrone>>;
      for (let round = 1; ; round++) {
        const land = sailed?.ok ? await router.mask() : null;
        if (sailed?.ok && !land) throw new DOMException('Mask replaced', 'AbortError');
        const [from, to] = sailed?.ok ? [sailed.path[0], sailed.path[sailed.path.length - 1]] : ends;
        result = await runIsochrone(
          { start: { lat: from.lat, lon: from.lon }, end: { lat: to.lat, lon: to.lon }, departureMs: departure, polar, efficiency: eff, settings: sail, stepMs: step * 60_000, maxMs: days * DAY, grid: wind.data, current: currentData, land },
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
          close = clearanceParts(seen.reduced, clearance, pathLength(result.path));
          coast = seen.checked ? 'avoided' : 'partial';
          break;
        }
        const next = seen && round < ISOCHRONE_ROUNDS ? await router.again() : null;
        if (!next?.ok) {
          clear(results);
          return refuse(L('La route optimisée touche encore la terre aux détails les plus fins de la carte : elle n’est pas proposée. Choisissez « Au plus court », qui contourne la côte.', 'The optimised route still touches land at the finest detail of the map: it is not offered. Choose “Shortest”, which goes round the coast.'), 'no-way');
        }
        // The new way was sought with the same marks, some of them unread
        sailed = { ...next, marksUnread: sailed?.ok && sailed.marksUnread };
      }
      if (result.ok) await askHazards(result.path);
      if (ctrl.signal.aborted) return;
      const coastInfo = { status: coast, ...(sailed?.ok ? { cellKm: sailed.cellKm, clearanceNm: clearance } : {}) };
      clear(results);
      staleNote(results, wind);
      if (!result.ok) {
        results.append(h('div.state.state--error', { role: 'alert' }, result.error.message), cautionNode(polarOrigin(prefs), coast));
        ctx.announce(result.error.message);
        return;
      }
      const field = new WindGrid(wind.data);
      const direct = timeStepRoute({ points: route.points, departureMs: departure, polar, efficiency: eff, settings: sail, wind: (p, t) => field.at(p, t), windText: (kn) => windText(kn, units()), current: currents ? (p, t) => currents.at(p, t) : undefined });
      overlay.set(result.path, result.isochroneLines, result.path[0]);
      const snaps = sailed?.ok ? coastParts(followedRoute(ends, { ...sailed, reduced: [], path: [sailed.path[0], sailed.path[sailed.path.length - 1]] }, true)) : [];
      // The sea along the way found, for the limits: asked only when the free tier takes it without waiting
      const seaSamples = planRoute(result.path, departure, 6 * KM_PER_NM);
      const waves = ctx.client.budget.waitFor(WAVES_COST) === 0 ? await fetchRouteWaves(noting(ctx.client, o.asked), seaSamples, departure, result.etaMs, Date.now(), ctrl.signal).catch(() => null) : null;
      await named();
      if (ctrl.signal.aborted) return;
      const seaAt = (p: LatLon, t: number) => {
        if (!waves) return null;
        let near = 0;
        seaSamples.forEach((x, i) => {
          if (haversine(x, p) < haversine(seaSamples[near], p)) near = i;
        });
        return waves.at(near, t);
      };
      renderIsochroneResults(o, seaAt, result, direct, route, field, { ...coastInfo, notes: [...snaps.filter((x) => x.note), ...close.filter((x) => x.note)].map((x) => x.text), warn: [...snaps, ...close].filter((x) => !x.note).map((x) => x.text) }, polar, eff, { fetchedAt: wind.fetchedAt, stale: wind.stale }, currents ? { maxKn: result.maxCurrentKn, endMs: currents.endMs, at: currentFrom(currents) } : null);
    } finally {
      ctx.loading.end('route-isochrone');
    }
  }

  function renderIsochroneResults(o: RouteOption, seaAt: (p: LatLon, t: number) => number | null, res: Extract<Awaited<ReturnType<typeof runIsochrone>>, { ok: true }>, direct: TimeStepResult, route: FollowedRoute, field: WindGrid, coast: { status: CoastStatus; cellKm?: number; clearanceNm?: number; notes: string[]; warn: string[] }, polar: Polar, eff: number, source: { fetchedAt: number; stale: boolean }, current: { maxKn: number; endMs: number | null; at?: CurrentFn } | null) {
    const results = o.body;
    const step = stepMin();
    const mi = imperial(ctx);
    const optH = (res.etaMs - departure) / HOUR;
    const names = optimisedNames(res.path.length, wp.points.length);
    const legs = attachField(legsFromIsochrone(res.path, sailSettings(prefs), names), (p, t) => field.at(p, t), (p, t) => field.gustAt(p, t));
    const wind = (p: LatLon, t: number) => field.at(p, t);
    o.met = evaluatePlan(legs, wind, seaAt);
    o.doubt = arrivalDoubt(o.met.passages, units());
    const arrives = (ms: number) => (o.doubt ? o.doubt.short : L(`arrivée prévue ${dayTimeFmt.format(ms)}`, `expected arrival ${dayTimeFmt.format(ms)}`));
    const without = o.doubt ? ` ${WITHOUT_STREAM}` : '';
    const parts: string[] = [L(`Route optimisée aux polaires (${polar.label}, rendement ${Math.round(eff * 100)} %) : ${arrives(res.etaMs)}, durée ${formatDuration(optH)}${without}, ${formatNauticalMiles(res.distKm)} parcourus.`, `Route optimised from the polars (${polar.label}, efficiency ${Math.round(eff * 100)}%): ${arrives(res.etaMs)}, duration ${formatDuration(optH)}${without}, ${formatNauticalMiles(res.distKm)} sailed.`)];
    parts.push(L(`${res.tacks} virement${res.tacks > 1 ? 's' : ''} de bord, ${res.gybes} empannage${res.gybes > 1 ? 's' : ''}.`, `${res.tacks} tack${res.tacks === 1 ? '' : 's'}, ${res.gybes} gybe${res.gybes === 1 ? '' : 's'}.`));
    parts.push(currentSentence(current, res.etaMs));
    if (direct.ok) {
      const dirH = (direct.etaMs - departure) / HOUR;
      const gain = Math.round((dirH - optH) * 60);
      parts.push(L(`Route ${route.added ? 'par vos étapes, déviée pour contourner la côte' : 'directe par vos étapes'}${route.status === 'avoided' || route.status === 'partial' ? '' : ' (côte non évitée)'}, mêmes polaires et mêmes vents : ${o.doubt ? '' : `arrivée ${dayTimeFmt.format(direct.etaMs)}, `}durée ${formatDuration(dirH)}${without}${direct.totalKm ? `, ${formatNauticalMiles(direct.totalKm)}` : ''}.`, `${route.added ? 'Route through your waypoints, taken round the coast' : 'Direct route through your waypoints'}${route.status === 'avoided' || route.status === 'partial' ? '' : ' (coast not avoided)'}, same polars and same winds: ${o.doubt ? '' : `arrival ${dayTimeFmt.format(direct.etaMs)}, `}duration ${formatDuration(dirH)}${without}${direct.totalKm ? `, ${formatNauticalMiles(direct.totalKm)}` : ''}.`));
      parts.push(gain > 5 ? L(`L’optimisation gagne ${formatDuration(gain / 60)}.`, `The optimisation gains ${formatDuration(gain / 60)}.`) : gain >= -5 ? L('La route directe est déjà quasi optimale ici (écart inférieur à 5 min, dans la marge du calcul).', 'The direct route is already close to the best here (less than 5 min apart, within the margin of the calculation).') : L(`La route directe est plus rapide de ${formatDuration(-gain / 60)} : le calcul par pas de ${step < 60 ? `${step} min` : `${step / 60} h`} est approché, utilisez plutôt la route directe.`, `The direct route is faster by ${formatDuration(-gain / 60)}: the calculation in steps of ${step < 60 ? `${step} min` : `${step / 60} h`} is approximate, use the direct route instead.`));
    } else parts.push(L(`Route directe de comparaison non calculable : ${direct.error.message}`, `The direct route could not be calculated for comparison: ${direct.error.message}`));
    parts.push(L(`Sur la carte : tirets épais = route optimisée ; traits gris fins = isochrones (positions atteignables toutes les ${step < 60 ? `${step} min` : `${step / 60} h`}) ; ${route.added ? 'trait fin = route par vos étapes, côte contournée' : 'tirets fins = route directe'}.`, `On the map: thick dashes = optimised route; thin grey lines = isochrones (positions within reach every ${step < 60 ? `${step} min` : `${step / 60} h`}); ${route.added ? 'thin line = route through your waypoints, round the coast' : 'thin dashes = direct route'}.`));
    if (res.path.length > 2 && wp.points.length > 2) parts.push(L('Les étapes intermédiaires ne sont pas imposées à la route optimisée.', 'The optimised route does not have to pass through the waypoints in between.'));
    parts.push(...coast.notes);
    if (res.path.some((p) => p.mode)) parts.push(L('Dans les passages resserrés face au vent ou vent arrière, la durée compte les bords à tirer mais le tracé reste au milieu : ces bords ne sont pas vérifiés contre la côte.', 'In narrow passages into the wind or running, the duration counts the tacks or gybes needed but the track stays in the middle: they are not checked against the coast.'));
    // Another departure along the way found: near enough to choose an hour, computed again once chosen
    const seen = planRoute(res.path, departure, 6 * KM_PER_NM);
    const sail: Sail = (t) => evaluateDeparture({ points: res.path, polar, efficiency: eff, settings: sailSettings(prefs), wind, current: current?.at }, t, (i, x) => field.gustAt(seen[i], x), seen.map((x) => x.distKm), (i, x) => seaAt(seen[i], x));
    o.seaKnown = o.met.maxWaveM !== null;
    o.result = { etaMs: res.etaMs, durationH: optH, distKm: res.distKm };
    o.plan = { points: res.path.map((p) => ({ lat: p.lat, lon: p.lon })), names, etasMs: res.path.map((p) => p.tMs), legs, distUnit: 'NM', coast: coast.status };
    const note = longNote(res.etaMs, field.spacingKm);
    results.append(
      ...(note ? [note] : []),
      h('h3.route__heading', null, L('Plan de passage', 'Passage plan')),
      planNode(o, legs, 'isochrone', source, coast, current, { nodes: res.path, wind, sail }, [cautionNode(polarOrigin(prefs), coast.status, current !== null, o.seaKnown), notesList(parts.slice(1)), h('p.muted.small', null, L(`Distance directe ${dstr(pathLength([wp.points[0], wp.points[wp.points.length - 1]]), mi)}. La météo détaillée (pluie, températures) s’obtient avec « Au plus court ».`, `Direct distance ${dstr(pathLength([wp.points[0], wp.points[wp.points.length - 1]]), mi)}. For the detailed weather (rain, temperatures), use “Shortest”.`))]),
      coast.warn.length ? h('div.route__coast.route__coast--warn', null, ...coast.warn.map((t) => h('p', null, t))) : '',
      returnButton(res.etaMs, o.doubt)
    );
    if (o === chosen()) ctx.announce(L(`Routage optimisé terminé. ${parts.slice(0, 4).join(' ')}${source.stale ? ` Prévision hors ligne du ${staleFmt.format(source.fetchedAt)}.` : ''}`, `Optimised routing finished. ${parts.slice(0, 4).join(' ')}${source.stale ? ` Offline forecast of ${staleFmt.format(source.fetchedAt)}.` : ''}`));
  }

  /** Notes as a list: easier to scan than one paragraph. */
  const notesList = (items: string[]) => h('ul.route__notes', null, ...items.map((t) => h('li', null, t)));

  function renderResults(o: RouteOption, rows: RouteRow[], route: FollowedRoute, staleSince: number | null = null, extra?: RenderExtra) {
    const results = o.body;
    const units = ctx.settings.get().units;
    const say = (kn: number) => windText(kn, units);
    const mi = imperial(ctx);
    const boat = mode.id === 'boat';
    const distUnit = boat ? 'NM' : mi ? 'mi' : 'km';
    const kmPerUnit = boat ? KM_PER_NM : mi ? KM_PER_MILE : 1;
    const dist = (km: number) => km / kmPerUnit;
    const multiDay = !sameDay(rows[0].etaMs, rows[rows.length - 1].etaMs);
    /** Past a contrary stream, the hour is only the one of the calculation. */
    const fmtTime = (ms: number) => `${(multiDay ? dayTimeFmt : timeFmt).format(ms)}${o.doubt && ms > o.doubt.fromMs ? '\u00a0?' : ''}`;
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
    const near: PassageWind = (_p, _t, km) => {
      const r = rows.reduce((a, b) => (Math.abs(b.distKm - km) < Math.abs(a.distKm - km) ? b : a));
      return r.wind === null || r.direction === null ? null : { twsKn: r.wind * KN_PER_MS, twd: r.direction };
    };
    const met = !extra && boat ? crossings(rows.map((r) => ({ lat: r.lat, lon: r.lon, tMs: r.etaMs, distKm: r.distKm })), near) : [];
    if (!extra) o.doubt = arrivalDoubt(met, units);
    const local = arrivalLocal(last.etaMs) ? ` (${arrivalLocal(last.etaMs)})` : '';
    const parts: string[] = [extra?.lead ?? (o.doubt ? `${dstr(last.distKm, mi)}. ${o.doubt.text}` : null) ?? L(`${dstr(last.distKm, mi)}, arrivée prévue ${dayTimeFmt.format(last.etaMs)}${local}.`, `${dstr(last.distKm, mi)}, expected arrival ${dayTimeFmt.format(last.etaMs)}${local}.`), ...(extra?.lines ?? [])];
    const strongest = extra?.maxWind ?? (windMax ? { kn: windMax.wind! * KN_PER_MS, distKm: windMax.distKm, tMs: windMax.etaMs } : null);
    // With a passage plan its header says it
    if (!extra && boat) parts.push(lightSentence(passageLight(rows.map((r) => ({ lat: r.lat, lon: r.lon, tMs: r.etaMs }))), timeFmt));
    parts.push(...met.map((c) => crossingText(c, multiDay ? dayTimeFmt : timeFmt, units)), ...(met.some((c) => c.stream) ? [o.doubt ? STREAMS_SOURCE : STREAMS_IGNORED] : []));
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
    if (boat && !extra) parts.push(...coastSentences(route), `${COAST_CAUTION[route.status][0].toUpperCase()}${COAST_CAUTION[route.status].slice(1)}.`);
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
    const weather = [summary, chartHost, tableBtn, h('div.route__table', null, table)];
    const note = longNote(last.etaMs);
    results.append(...(note ? [note] : []), h('h3.route__heading', null, extra ? L('Plan de passage', 'Passage plan') : L('Météo le long du trajet', 'Weather along the route')), ...(extra?.nodes ?? []));
    // With a plan the curves are for whoever wants them, and drawn only then
    if (extra) {
      const fold = h('details.route__fold', { 'data-testid': 'route-weather' }, h('summary', null, L('Météo détaillée et notes', 'Detailed weather and notes')), ...weather);
      fold.addEventListener('toggle', () => void draw(), { once: true });
      results.append(fold);
    } else {
      results.append(...(portsAt(departure, o.doubt ? null : last.etaMs)?.nodes() ?? []), ...[boat ? gatesNode(o, steadyNodes(route.points), steadySail(steadyNodes(route.points)), met) : null].filter((x) => x !== null), summary, returnButton(last.etaMs, o.doubt), ...weather.slice(1));
      void draw();
    }

    async function draw() {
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
      o.chart = new uPlot(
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
    }
    if (o === chosen()) ctx.announce(L(`Météo du trajet chargée${staleSince === null ? '' : `, hors ligne, du ${staleFmt.format(staleSince)}`}. ${parts.join(' ')}`, `Weather along the route loaded${staleSince === null ? '' : `, offline, from ${staleFmt.format(staleSince)}`}. ${parts.join(' ')}`));
  }

  /* What changes with the places */
  const naming = new Map<string, Promise<void>>();
  /** Look for a name near each place without one; the fields, the plan and the exports take it when it comes. */
  function nameMissing() {
    fields.slots().forEach((slot) => {
      if (!slot || slot.name) return;
      const key = keyOf([slot]);
      if (naming.has(key)) return;
      naming.set(key, nameOfPoint(slot, ctx.map, mine()).then((name) => {
        if (!name || stopped) return;
        fields.slots().forEach((x, i) => {
          if (x && !x.name && keyOf([x]) === key) fields.name(i, name);
        });
        // Same places: nothing to compute again
        wp.points = placed();
        renderList();
        publish();
        setFolded(panel.root.hasAttribute('data-folded'));
      }, () => undefined));
    });
  }
  const named = () => Promise.race([Promise.all(naming.values()), new Promise((r) => setTimeout(r, NAMES_WAIT_MS))]);

  /** Keep the route in the address and on the device. */
  function publish() {
    ctx.store.update({ route: routeLink() });
    if (complete()) saveDraft({ points: placed().map(settled), departure: when !== 'now' ? departure : null });
  }

  function changed() {
    const all = fields.slots();
    // Keep the start for « Itinéraire vers ce lieu », which reopens this tool
    holdRouteStart(all[0] && wp.points.length === 1 ? [all[0]] : []);
    if (all[0]) rememberRouteStart(all[0]);
    if (!complete()) setFolded(false);
    // Until its wind has named the zone of a new start, the clock stays as it is
    const end = all[all.length - 1];
    if (all[0]) setClock(recallZone(all[0]), end && recallZone(end));
    sayLine();
    renderList();
    publish();
    syncSaved();
    refreshCoast();
    redo();
    nameMissing();
    bringInSight();
  }

  /** Lay these places, as if chosen one by one. */
  function openPoints(points: readonly RoutePoint[]) {
    shownAll = false;
    wp.replace(points.map(settled));
  }

  wp = new Waypoints(
    ctx.map,
    'route',
    () => {
      // Moved, inserted, removed or imported: the same slots while the count is the same
      const before = fields.slots();
      const points = wp.points as RoutePoint[];
      let k = 0;
      const next: Slot[] = points.length === before.filter(Boolean).length ? before.map((x) => (x ? points[k++] : null)) : points.length === 1 ? (keyOf([before[before.length - 1] ?? { lat: 99, lon: 0 }]) === keyOf(points) ? [null, points[0]] : [points[0], null]) : points.length ? points : [null, null];
      fields.set(next);
      changed();
    },
    (p, screen) => {
      if (screen) {
        const line = polarMode() ? overlay.hit(screen) : null;
        if (line && line !== chosenId() && options[line].state === 'ready') {
          choose(line);
          return true;
        }
        // The fields are folded away: a stray touch must not change the route
        if (folded()) return true;
      }
      fields.tap({ lat: p.lat, lon: p.lon });
      return true;
    }
  );

  // "Itinéraire vers ce lieu" without a known start: the destination is placed, the start is looked for
  const startFirst = takeStartFirst();
  const handed = (initial ?? takeHandoff('route')) as RoutePoint[] | null;
  const handedAt = takeHandedDeparture();
  const link = handed?.length ? null : ctx.store.get().route;
  if (link) {
    fields.set(link.points.map((p) => ('lat' in p ? { ...p } : null)));
    const at = link.departure ? new Date(link.departure).getTime() : NaN;
    if (at > Date.now()) setDeparture(at);
    if (link.choice === 'fast') prefs = { ...prefs, calc: 'isochrone' };
    shownAll = false;
  } else if (handed?.length) {
    fields.set(startFirst ? [null, ...handed] : handed);
    if (handedAt !== null && handedAt > Date.now()) setDeparture(handedAt);
    shownAll = false;
  }
  wp.points = placed();
  wp.render();
  if (link) sent = { to: goal(), boat: link.boat };

  /** An empty departure: my position when it can be had without a question, else my port, else the field itself. */
  async function prefillStart(ask: boolean, positionOnly: boolean) {
    const free = () => !stopped && fields.slots()[0] === null;
    if ((await locationAllowed()) && free()) {
      shownAll = false;
      if (await fields.locate(0, true)) return;
    }
    if (!free()) return;
    const port = home.get();
    const all = fields.slots();
    const end = all[all.length - 1];
    if (port && !positionOnly && !(end && haversine(port, end) < 0.5)) {
      shownAll = false;
      fields.set([{ lat: port.lat, lon: port.lon, name: port.name }, ...all.slice(1)]);
      wp.points = placed();
      wp.render();
      return changed();
    }
    if (ask && !fields.root.contains(document.activeElement)) fields.focus(0);
  }

  let speedUnit = units().speed;
  const besideLimits = () => JSON.stringify({ ...ctx.settings.get(), window: null, windowChosen: null });
  let others = besideLimits();
  const unsubscribeSettings = ctx.settings.subscribe(() => {
    limitFields.sync();
    advanced.sync();
    // The limits do not change what was computed, only how it is judged
    if (besideLimits() === others) return when === 'before' && polarMode() ? departureChanged() : judgeAgain();
    others = besideLimits();
    if (units().speed !== speedUnit) {
      speedUnit = units().speed;
      polarPanel.refresh();
    }
    renderList();
    redo();
  });
  clear(host);
  showKnots();
  // A navigation cut short: its route comes before another is asked for
  panel.body.append(routeLine, ...(loadSession(Date.now()) ? [lastBtn, fields.root, totalLine] : [fields.root, totalLine, lastBtn]), setup, zoneNote, sender.root, choices.root, passBox, actions, optionHost, sweepBox, coastBox, ...(ready ? [ready.root] : []), savedList.root, more, advanced.root);
  host.append(panel.root);
  host.scrollTop = 0;
  syncControls();
  changed();
  if (fields.slots()[0] === null) void prefillStart(startFirst || !!link, !!link);
  ctx.announce(complete() ? L(`Itinéraire : ${routeTitle(placed())}. Calcul en cours.`, `Route: ${routeTitle(placed())}. Calculating.`) : startFirst ? L(`Itinéraire vers ${pointLabel(placed()[0])}. Il manque le départ.`, `Route to ${pointLabel(placed()[0])}. The departure is missing.`) : handed?.length === 1 ? L(`Itinéraire depuis ${pointLabel(placed()[0])}. Il manque l’arrivée.`, `Route from ${pointLabel(placed()[0])}. The arrival is missing.`) : L('Itinéraire : cherchez un lieu ou touchez la carte pour le départ, puis l’arrivée.', 'Route: search for a place or tap the map for the departure, then the arrival.'));
  return stop;
}
