/**
 * The passage plan: legs with their times, headings and wind (from either calculation), a summary
 * for the header, the list of assumptions behind the numbers, CSV and GPX export and GPX import.
 * Pure functions (GPX parsing uses DOMParser), unit-tested.
 */
import { L, LOCALE } from '../../i18n';
import { POINT_OF_SAIL_LABEL, pointOfSail, type PointOfSail } from '../../panels/sailing';
import { convert, DEFAULT_UNITS, KN_PER_MS, type UnitPrefs } from '../../data/units';
import { bearing, destination, haversine, KM_PER_NM, type LatLon } from '../geo';
import { windNumber, windText, windUnit } from '../route-wind';
import { measuredWords } from '../lived-apply';
import { withMargin, type CalcMode, type SailSettings } from '../polars';
import type { RoutePoint } from './isochrone';
import type { CoastStatus } from '../route-coast';
import type { TimeStepLeg } from './timestep';
import type { WindFn } from './wind';

const HOUR = 3_600_000;

/** « bâbord » / « tribord », for display. */
export const SIDE_LABEL: Record<'babord' | 'tribord', string> = { babord: L('bâbord', 'port'), tribord: L('tribord', 'starboard') };

export interface PlanLeg {
  index: number;
  /** Name of the point the leg ends on when it is not simply its number: « 1a » for a waypoint added to clear the coast. */
  toName?: string;
  from: LatLon;
  to: LatLon;
  distKm: number;
  /** Distance from the start to the end of the leg, km. */
  cumKm: number;
  startMs: number;
  /** Passage time at the end of the leg. */
  endMs: number;
  durationH: number;
  /** True course, degrees. */
  headingDeg: number;
  /** Average wind on the leg. */
  twsKn: number;
  /** Strongest wind met on it. */
  maxTwsKn: number;
  gustKn: number | null;
  /** Wind angle, 0-180. */
  twa: number;
  side: 'babord' | 'tribord';
  pointOfSail: PointOfSail;
  boatKn: number;
  alongKn: number;
  mode: 'direct' | 'tack' | 'gybe';
  motor: boolean;
  /** Hours of the leg actually spent under engine. */
  motorH: number;
  maneuvers: { tacks: number; gybes: number };
  lostS: number;
}

export function legsFromTimeStep(points: LatLon[], legs: TimeStepLeg[], names?: string[]): PlanLeg[] {
  let cum = 0;
  return legs.map((l) => {
    cum += l.distKm;
    return {
      index: l.index,
      ...(names?.[l.index + 1] ? { toName: names[l.index + 1] } : {}),
      from: points[l.index],
      to: points[l.index + 1],
      distKm: l.distKm,
      cumKm: cum,
      startMs: l.startMs,
      endMs: l.endMs,
      durationH: l.durationH,
      headingDeg: l.headingDeg,
      twsKn: l.twsKn,
      maxTwsKn: l.maxTws.kn,
      gustKn: null,
      twa: l.twa,
      side: l.side,
      pointOfSail: l.pointOfSail,
      boatKn: l.boatKn,
      alongKn: l.alongKn,
      mode: l.mode,
      motor: l.motor,
      motorH: l.motorH,
      maneuvers: l.maneuvers,
      lostS: l.lostS
    };
  });
}

/** Legs of an optimised route: one per point of the path (the manoeuvre is booked on the leg that ends with it). */
export function legsFromIsochrone(path: RoutePoint[], sail: Pick<SailSettings, 'tackLossS' | 'gybeLossS'>, names?: string[]): PlanLeg[] {
  const legs: PlanLeg[] = [];
  let cum = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const dist = haversine(a, b);
    cum += dist;
    const durationH = (b.tMs - a.tMs) / HOUR;
    const twa = b.twa ?? 0;
    const tack = b.maneuver === 'tack';
    const gybe = b.maneuver === 'gybe';
    legs.push({
      index: i - 1,
      ...(names?.[i] ? { toName: names[i] } : {}),
      from: { lat: a.lat, lon: a.lon },
      to: { lat: b.lat, lon: b.lon },
      distKm: dist,
      cumKm: cum,
      startMs: a.tMs,
      endMs: b.tMs,
      durationH,
      headingDeg: b.heading ?? bearing(a, b),
      twsKn: b.twsKn ?? 0,
      maxTwsKn: b.twsKn ?? 0,
      gustKn: null,
      twa,
      side: b.side ?? 'tribord',
      pointOfSail: pointOfSail(twa),
      boatKn: b.boatKn ?? 0,
      alongKn: durationH > 0 ? dist / KM_PER_NM / durationH : 0,
      mode: b.mode ?? 'direct',
      motor: b.motor === true,
      motorH: b.motor === true ? durationH : 0,
      maneuvers: { tacks: tack ? 1 : 0, gybes: gybe ? 1 : 0 },
      lostS: tack ? sail.tackLossS : gybe ? sail.gybeLossS : 0
    });
  }
  return legs;
}

/** The strongest forecast gust among the samples that lie on each leg. */
export function attachGusts(legs: PlanLeg[], samples: { distKm: number; gustKn: number | null }[]): PlanLeg[] {
  return legs.map((l) => {
    const start = l.cumKm - l.distKm;
    let gust: number | null = null;
    for (const s of samples) if (s.gustKn !== null && s.distKm >= start - 1e-6 && s.distKm <= l.cumKm + 1e-6) gust = gust === null ? s.gustKn : Math.max(gust, s.gustKn);
    return { ...l, gustKn: gust };
  });
}

/** The strongest wind and gust of a wind field met along each leg, read every 10 minutes or 5 km. */
export function attachField(legs: PlanLeg[], wind: WindFn, gustAt: (p: LatLon, tMs: number) => number | null): PlanLeg[] {
  return legs.map((l) => {
    const n = Math.max(1, Math.ceil(l.durationH * 6), Math.ceil(l.distKm / 5));
    let maxTwsKn = l.maxTwsKn;
    let gustKn: number | null = null;
    for (let k = 0; k <= n; k++) {
      const p = destination(l.from, bearing(l.from, l.to), (l.distKm * k) / n);
      const t = l.startMs + ((l.endMs - l.startMs) * k) / n;
      maxTwsKn = Math.max(maxTwsKn, wind(p, t)?.twsKn ?? 0);
      const g = gustAt(p, t);
      if (g !== null) gustKn = Math.max(gustKn ?? 0, g);
    }
    return { ...l, maxTwsKn, gustKn };
  });
}

/* ------------------------------------------------------------------ summary */

export interface PlanSummary {
  distKm: number;
  departureMs: number;
  etaMs: number;
  /** ETA with the safety margin added to the duration. */
  etaMarginMs: number;
  marginPct: number;
  durationH: number;
  avgKn: number;
  /** Share of the sailing time per point of sail, whole percent, largest first. */
  shares: { pos: PointOfSail; pct: number }[];
  /** Strongest wind met at any moment, not an average. */
  maxTwsKn: number;
  maxGustKn: number | null;
  /** The hardest leg: the strongest wind (the gust when known). */
  worst: { index: number; windKn: number; gust: boolean; pointOfSail: PointOfSail } | null;
  tacks: number;
  gybes: number;
  lostS: number;
  motorH: number;
}

export function summarize(legs: PlanLeg[], departureMs: number, marginPct: number): PlanSummary {
  const distKm = legs.reduce((a, l) => a + l.distKm, 0);
  const etaMs = legs.length ? legs[legs.length - 1].endMs : departureMs;
  const durationH = (etaMs - departureMs) / HOUR;
  const byPos = new Map<PointOfSail, number>();
  let total = 0;
  for (const l of legs) {
    byPos.set(l.pointOfSail, (byPos.get(l.pointOfSail) ?? 0) + l.durationH);
    total += l.durationH;
  }
  const shares = [...byPos.entries()]
    .map(([pos, h]) => ({ pos, pct: total > 0 ? Math.round((100 * h) / total) : 0 }))
    .filter((s) => s.pct > 0)
    .sort((a, b) => b.pct - a.pct);
  let worst: PlanSummary['worst'] = null;
  let maxGust: number | null = null;
  for (const l of legs) {
    const w = l.gustKn ?? l.maxTwsKn;
    if (!worst || w > worst.windKn) worst = { index: l.index, windKn: w, gust: l.gustKn !== null, pointOfSail: l.pointOfSail };
    if (l.gustKn !== null) maxGust = maxGust === null ? l.gustKn : Math.max(maxGust, l.gustKn);
  }
  return {
    distKm,
    departureMs,
    etaMs,
    etaMarginMs: withMargin(departureMs, etaMs, marginPct),
    marginPct,
    durationH,
    avgKn: durationH > 0 ? distKm / KM_PER_NM / durationH : 0,
    shares,
    maxTwsKn: legs.reduce((m, l) => Math.max(m, l.maxTwsKn), 0),
    maxGustKn: maxGust,
    worst,
    tacks: legs.reduce((a, l) => a + l.maneuvers.tacks, 0),
    gybes: legs.reduce((a, l) => a + l.maneuvers.gybes, 0),
    lostS: legs.reduce((a, l) => a + l.lostS, 0),
    motorH: legs.reduce((a, l) => a + l.motorH, 0)
  };
}

/* ------------------------------------------------------------------ CSV */

const dec = (v: number, d: number) => v.toFixed(d).replace('.', L(',', '.'));
/** What spreadsheets of that language open without a question. */
const CSV_SEPARATOR = L(';', ',');
const csvCell = (s: string) => (L(/[;"\n\r]/, /[,"\n\r]/).test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const isoZ = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Semicolon CSV with decimal commas in French, comma CSV with decimal points in English, UTF-8 with BOM, units in the header. */
export function buildCsv(legs: PlanLeg[], opts: { distUnit: 'NM' | 'km' | 'mi'; units?: UnitPrefs; sureUntilMs?: number }): string {
  const units = opts.units ?? DEFAULT_UNITS;
  // One decimal, except for a Beaufort force
  const wind = (kn: number) => (units.speed === 'bft' ? windNumber(kn, units) : dec(convert(kn / KN_PER_MS, 'speed', units), 1));
  const perUnit = opts.distUnit === 'NM' ? KM_PER_NM : opts.distUnit === 'mi' ? 1.609344 : 1;
  const head = [L('Tronçon', 'Leg'), L('Passage (UTC)', 'Time (UTC)'), L('Route vraie (°)', 'True course (°)'), `Distance (${opts.distUnit})`, L(`Vent moyen (${windUnit(units)})`, `Mean wind (${windUnit(units)})`), L(`Rafales (${windUnit(units)})`, `Gusts (${windUnit(units)})`), L('Angle au vent (°)', 'Wind angle (°)'), L('Amures', 'Tack'), L('Allure', 'Point of sail'), L('Vitesse polaire (nd)', 'Polar speed (kn)'), L('VMG (nd)', 'VMG (kn)'), L('Virements', 'Tacks'), L('Empannages', 'Gybes'), L('Moteur', 'Engine'), L('Durée (min)', 'Duration (min)'), L('Latitude arrivée', 'Arrival latitude'), L('Longitude arrivée', 'Arrival longitude')];
  const rows = legs.map((l) =>
    [
      String(l.index + 1),
      l.endMs > (opts.sureUntilMs ?? Infinity) ? '' : isoZ(l.endMs),
      String(Math.round(l.headingDeg)),
      dec(l.distKm / perUnit, 2),
      wind(l.twsKn),
      l.gustKn === null ? '' : wind(l.gustKn),
      String(Math.round(l.twa)),
      SIDE_LABEL[l.side],
      POINT_OF_SAIL_LABEL[l.pointOfSail],
      dec(l.boatKn, 1),
      dec(l.alongKn, 1),
      String(l.maneuvers.tacks),
      String(l.maneuvers.gybes),
      l.motor ? L('oui', 'yes') : '',
      String(Math.round(l.durationH * 60)),
      dec(l.to.lat, 5),
      dec(l.to.lon, 5)
    ]
      .map(csvCell)
      .join(CSV_SEPARATOR)
  );
  return `﻿${[head.map(csvCell).join(CSV_SEPARATOR), ...rows].join('\r\n')}\r\n`;
}

/* ------------------------------------------------------------------ GPX */

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** <type> of the turns added around the coast: named « 1a », worked out again when Kornog reads the file. */
const COAST_TURN = 'kornog-coast-turn';
const isTurnName = (name: string | undefined) => /^\d+[a-z]+$/.test(name ?? '');

/** A GPX 1.1 file: the points as waypoints and as one route, with the passage time of each in <time> when known. */
export function buildGpx(plan: { name: string; points: (LatLon & { name?: string })[]; etasMs?: (number | null)[]; names?: string[] }): string {
  const pt = (tag: 'wpt' | 'rtept', p: LatLon & { name?: string }, i: number, indent: string) =>
    `${indent}<${tag} lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">\n${plan.etasMs?.[i] != null ? `${indent}  <time>${isoZ(plan.etasMs[i]!)}</time>\n` : ''}${indent}  <name>${p.name ? xml(p.name) : i === 0 ? L('Départ', 'Start') : `Point ${plan.names?.[i] ?? i + 1}`}</name>\n${isTurnName(plan.names?.[i]) ? `${indent}  <type>${COAST_TURN}</type>\n` : ''}${indent}</${tag}>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Kornog" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${xml(plan.name)}</name></metadata>
${plan.points.map((p, i) => pt('wpt', p, i, '  ')).join('\n')}
  <rte>
    <name>${xml(plan.name)}</name>
${plan.points.map((p, i) => pt('rtept', p, i, '    ')).join('\n')}
  </rte>
</gpx>
`;
}

export type GpxResult = { ok: true; points: (LatLon & { name?: string })[]; kind: 'rte' | 'trk' | 'wpt'; name: string | null; thinnedFrom?: number; ignored?: number } | { ok: false; error: string };

export const GPX_MAX_POINTS = 100;

/** Evenly thinned to at most `max` points, always keeping the first and the last. */
export function thin<T extends LatLon>(points: T[], max: number): T[] {
  if (points.length <= max) return points;
  const out: T[] = [];
  for (let k = 0; k < max; k++) out.push(points[Math.round((k * (points.length - 1)) / (max - 1))]);
  return out;
}

/** Route points, else track points, else waypoints of a GPX file. */
export function parseGpx(text: string): GpxResult {
  const fail = (error: string): GpxResult => ({ ok: false, error });
  if (!text.trim()) return fail(L('Le fichier est vide.', 'The file is empty.'));
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror') || !doc.documentElement) return fail(L('Ce fichier n’est pas un GPX lisible (XML invalide).', 'This file is not a readable GPX (invalid XML).'));
  const tags = (root: Document | Element, tag: string) => Array.from(root.getElementsByTagNameNS('*', tag));
  /** The names Kornog gives to points without one say nothing of the place. */
  const nameOf = (el: Element) => {
    const name = tags(el, 'name')[0]?.textContent?.trim().slice(0, 80);
    return name && !/^(Point \d+[a-z]*|Départ|Start)$/.test(name) ? { name } : {};
  };
  const read = (els: Element[]): (LatLon & { name?: string })[] | string => {
    const out: (LatLon & { name?: string })[] = [];
    for (const el of els) {
      const rawLat = el.getAttribute('lat');
      const rawLon = el.getAttribute('lon');
      const lat = rawLat === null || rawLat.trim() === '' ? NaN : Number(rawLat);
      const lon = rawLon === null || rawLon.trim() === '' ? NaN : Number(rawLon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return L(`Coordonnées absentes ou hors limites dans le GPX (« ${rawLat ?? 'manquant'} ; ${rawLon ?? 'manquant'} »).`, `Coordinates missing or out of range in the GPX (“${rawLat ?? 'missing'}; ${rawLon ?? 'missing'}”).`);
      out.push({ lat, lon, ...nameOf(el) });
    }
    return out;
  };
  const routes = tags(doc, 'rte');
  const tracks = tags(doc, 'trk');
  // Only the first route (or, without one, the first track with all its segments) is imported
  const candidates: { kind: 'rte' | 'trk' | 'wpt'; els: Element[]; container: Element | undefined; ignored: number }[] = [
    { kind: 'rte', els: routes[0] ? tags(routes[0], 'rtept').filter((p) => tags(p, 'type')[0]?.textContent !== COAST_TURN) : [], container: routes[0], ignored: routes.length - 1 + tracks.length },
    { kind: 'trk', els: tracks[0] ? tags(tracks[0], 'trkpt') : [], container: tracks[0], ignored: tracks.length - 1 },
    { kind: 'wpt', els: tags(doc, 'wpt'), container: tags(doc, 'metadata')[0], ignored: 0 }
  ];
  for (const { kind, els, container, ignored } of candidates) {
    const pts = read(els);
    if (typeof pts === 'string') return fail(pts);
    if (pts.length === 0) continue;
    if (pts.length < 2) return fail(L('Le GPX ne contient qu’un seul point : il en faut au moins deux pour un itinéraire.', 'The GPX contains only one point: a route needs at least two.'));
    const nameEl = container ? tags(container, 'name')[0] : undefined;
    const thinned = thin(pts, GPX_MAX_POINTS);
    return { ok: true, points: thinned, kind, name: nameEl?.textContent?.trim() || null, ...(thinned.length < pts.length ? { thinnedFrom: pts.length } : {}), ...(ignored > 0 ? { ignored } : {}) };
  }
  return fail(L('Aucun point d’itinéraire, de trace ou de repère dans ce GPX.', 'No route, track or waypoint in this GPX.'));
}

/* ------------------------------------------------------------------ assumptions */

export interface AssumptionInput {
  calc: CalcMode;
  /** Profile name, or the imported file name. */
  profileLabel: string;
  /** Unit of the winds named (default: knots). */
  units?: UnitPrefs;
  imported: boolean;
  /** For a boat chosen by its model: the number of certified boats behind it. */
  modelBoats?: number;
  edited: boolean;
  settings: SailSettings;
  marginPct: number;
  stepMin: number;
  /** When the wind forecast was fetched, ms. */
  fetchedAt: number;
  /**
   * Models and runs behind the wind, as told by the place forecast: absent while not known yet,
   * null when they could not be identified.
   */
  models?: string | null;
  stale: boolean;
  /**
   * Current used by the calculation: undefined when the mode never uses it, null when it could not
   * be loaded, else the strongest current met and the end of the current forecast.
   */
  current?: { maxKn: number; endMs: number | null } | null;
  /** What was done about the coast; absent = it was not checked. `cellKm` is the detail of the land mask. */
  coast?: { status: CoastStatus; cellKm?: number; clearanceNm?: number };
}

const pctFmt = (v: number) => L(`${Math.round(v * 100)} %`, `${Math.round(v * 100)}%`);
const numFr = (v: number, d = 1) => v.toLocaleString(LOCALE, { maximumFractionDigits: d });
const stamp = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/** Every assumption behind the result, so it can be audited: label and plain value. */
export function assumptions(a: AssumptionInput): { label: string; value: string; key?: string }[] {
  const s = a.settings;
  const eff = [L(`global ${pctFmt(s.efficiency)}`, `overall ${pctFmt(s.efficiency)}`)];
  if (s.effUpwind !== 1) eff.push(L(`près ${pctFmt(s.effUpwind)}`, `upwind ${pctFmt(s.effUpwind)}`));
  if (s.effDownwind !== 1) eff.push(L(`portant ${pctFmt(s.effDownwind)}`, `downwind ${pctFmt(s.effDownwind)}`));
  const model = a.models ? a.models : a.models === null ? L('mélange automatique, modèle non identifié', 'automatic blend, model not identified') : L('modèle automatique', 'automatic model');
  const rows: { label: string; value: string; key?: string }[] = [
    { label: L('Polaire', 'Polar'), value: `${a.profileLabel}${a.modelBoats ? L(` (médiane des certificats ORC de ${a.modelBoats} bateau${a.modelBoats > 1 ? 'x' : ''}, bien menés, voiles de régate)`, ` (median of the ORC certificates of ${a.modelBoats} boat${a.modelBoats > 1 ? 's' : ''}, well sailed, racing sails)`) : a.imported ? L(' (importée, non vérifiée)', ' (imported, not verified)') : L(' (profil générique)', ' (generic profile)')}${a.edited ? L(', valeurs modifiées', ', values edited') : ''}` },
    { label: L('Rendement', 'Efficiency'), value: measuredWords(s) ?? eff.join(', ') },
    { label: L('Ris', 'Reef'), value: s.reefTws === null ? L('aucune règle (vitesse polaire à tout vent)', 'no rule (polar speed in any wind)') : L(`au-delà de ${a.units && a.units.speed !== 'kt' ? windText(s.reefTws, a.units) : `${numFr(s.reefTws)} nd`}, vitesse × ${numFr(s.reefFactor, 2)}`, `above ${a.units && a.units.speed !== 'kt' ? windText(s.reefTws, a.units) : `${numFr(s.reefTws)} kn`}, speed × ${numFr(s.reefFactor, 2)}`) },
    { label: L('Angle de virement mini', 'Min. tacking angle'), value: s.minTwa === null ? L('celui de la polaire', 'that of the polar') : L(`${Math.round(s.minTwa)}° (zone interdite élargie si la polaire descend plus bas)`, `${Math.round(s.minTwa)}° (no-go zone widened if the polar goes closer to the wind)`) },
    { label: L('Virement', 'Tack'), value: L(`${Math.round(s.tackLossS)} s perdues par virement`, `${Math.round(s.tackLossS)} s lost per tack`) },
    { label: L('Empannage', 'Gybe'), value: L(`${Math.round(s.gybeLossS)} s perdues par empannage`, `${Math.round(s.gybeLossS)} s lost per gybe`) },
    { label: L('Moteur', 'Engine'), value: s.motorBelowKn === null ? L('non utilisé', 'not used') : L(`si la vitesse sur le fond tombe sous ${numFr(s.motorBelowKn)} nd, moteur à ${numFr(s.motorKn)} nd (tronçon marqué « moteur »)`, `if the speed over the ground drops below ${numFr(s.motorBelowKn)} kn, engine at ${numFr(s.motorKn)} kn (leg marked “engine”)`) },
    { label: L('Vitesse mini', 'Min. speed'), value: L(`${numFr(s.minAlongKn, 2)} nd : en dessous, le calcul s’arrête (calme)`, `${numFr(s.minAlongKn, 2)} kn: below it, the calculation stops (calm)`) },
    { label: L('Marge de sécurité', 'Safety margin'), value: a.marginPct > 0 ? L(`${numFr(a.marginPct)} % ajoutés à la durée pour l’ETA affichée en marge`, `${numFr(a.marginPct)}% added to the duration for the ETA shown with margin`) : L('aucune', 'none') },
    { key: 'wind', label: L('Vent', 'Wind'), value: L(`prévision Open-Meteo, ${model}, vent à 10 m (pas en tête de mât), récupérée le ${stamp.format(a.fetchedAt)}${a.stale ? ' (copie hors ligne)' : ''}`, `Open-Meteo forecast, ${model}, wind at 10 m (not at the masthead), fetched on ${stamp.format(a.fetchedAt)}${a.stale ? ' (offline copy)' : ''}`) }
  ];
  if (a.calc === 'isochrone') rows.push({ label: L('Pas de calcul', 'Calculation step'), value: a.stepMin < 60 ? L(`${a.stepMin} min entre isochrones`, `${a.stepMin} min between isochrones`) : L(`${a.stepMin / 60} h entre isochrones`, `${a.stepMin / 60} h between isochrones`) });
  if (a.current === null) rows.push({ label: L('Courant', 'Current'), value: L('prévision de courant indisponible : non pris en compte dans ce calcul', 'current forecast unavailable: not taken into account in this calculation') });
  else if (a.current) {
    const end = a.current.endMs !== null ? L(`, prévu jusqu’au ${stamp.format(a.current.endMs)} (nul au-delà)`, `, forecast until ${stamp.format(a.current.endMs)} (none after that)`) : '';
    rows.push({ label: L('Courant', 'Current'), value: L(`courant de surface Open-Meteo Marine (modèle océanique, maille de quelques km), ajouté à la marche du bateau, nul à terre et hors modèle ; jusqu’à ${numFr(a.current.maxKn)} nd sur la route${end}. Ce n’est pas un atlas de courants de marée : vérifiez les passages et estuaires`, `Open-Meteo Marine surface current (ocean model, grid of a few km), added to the boat’s own speed, none on land and outside the model; up to ${numFr(a.current.maxKn)} kn along the route${end}. This is not a tidal stream atlas: check narrow passages and estuaries`) });
  }
  const coast = a.coast ?? { status: 'unchecked' as const };
  const detail = coast.cellKm ? L(`, au détail de ${coast.cellKm < 1 ? `${Math.max(10, Math.round(coast.cellKm * 100) * 10)} m` : `${numFr(coast.cellKm)} km`}`, `, at a detail of ${coast.cellKm < 1 ? `${Math.max(10, Math.round(coast.cellKm * 100) * 10)} m` : `${numFr(coast.cellKm)} km`}`) : '';
  const COAST: Record<CoastStatus, string> = {
    avoided: L(`trait de côte du fond de carte (OpenStreetMap)${detail} : le tracé ne le touche pas${coast.clearanceNm ? ` et s’en écarte de ${numFr(coast.clearanceNm, 2)} NM, sauf aux endroits signalés` : ''}. S’écarter du trait de côte n’écarte pas des roches. Ponts, écluses et barrages ne sont pas connus, et une digue plus fine que ce détail peut manquer`, `coastline of the base map (OpenStreetMap)${detail}: the track does not touch it${coast.clearanceNm ? ` and keeps ${numFr(coast.clearanceNm, 2)} NM off it, except where stated` : ''}. Keeping off the coastline does not keep you off rocks. Bridges, locks and barrages are not known, and a breakwater thinner than this detail may be missing`),
    partial: L(`trait de côte du fond de carte (OpenStreetMap)${detail}, incomplet : une partie du tracé n’a pas pu être vérifiée`, `coastline of the base map (OpenStreetMap)${detail}, incomplete: part of the track could not be checked`),
    crossing: L('contournement désactivé : le tracé direct traverse la terre ou part d’un point à terre', 'way round the coast turned off: the direct track crosses land or starts from a point on land'),
    unchecked: L('non vérifié : le tracé peut traverser la terre', 'not checked: the track may cross land'),
    'no-way': L('aucun passage par l’eau trouvé : le tracé direct peut traverser la terre', 'no way by water found: the direct track may cross land')
  };
  rows.push({ label: L('Côte', 'Coast'), value: COAST[coast.status] });
  rows.push({ label: L('Non modélisé', 'Not modelled'), value: L(`${a.current ? '' : 'courant, '}profondeurs, roches et bancs, balisage, ponts, écluses et barrages, rails de trafic, hauteurs de marée, zones réglementées, vagues, bords tirés dans un tronçon face au vent (non vérifiés contre la côte), évolution des polaires avec l’état de la mer${a.current ? ', vent ressenti sur l’eau en mouvement' : ''}`, `${a.current ? '' : 'current, '}depths, rocks and banks, marks, bridges, locks and barrages, traffic separation schemes, tide heights, restricted areas, waves, tacks within a leg into the wind (not checked against the coast), change of the polars with the sea state${a.current ? ', wind felt on the moving water' : ''}`) });
  return rows;
}
