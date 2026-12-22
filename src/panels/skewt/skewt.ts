/**
 * Skew-T / log-p sounding for a point, a time and a model, from Open-Meteo pressure-level data.
 * Renders its own loading, error and empty states, a model selector and an hour stepper
 * that moves inside the fetched three-day window without refetching.
 */
import { L, LOCALE } from '../../i18n';
import '../../styles/skewt.css';
import { scaleLinear, scaleLog } from 'd3-scale';
import { area, line } from 'd3-shape';
import type { AppContext } from '../../app';
import { API, buildUrl, estimateCost, NetworkError, RateLimitedError, UpstreamError } from '../../data/point-client';
import { compass, convert, formatValue, KN_PER_MS, toBase, type UnitPrefs } from '../../data/units';
import { clear, h, icon, uid } from '../../ui/dom';
import { ICONS } from '../../ui/icons';
import {
  capeCin,
  dryAdiabatTemperature,
  interpolateLogP,
  moistAdiabat,
  temperatureAtMixingRatio,
  type BuoyancySample,
  type CapeCin,
  type EnvLevel
} from './thermo';

/** Display order: Météo-France first, like the model picker. The default is set apart below. */
export const SOUNDING_MODELS = [
  { id: 'meteofrance_seamless', label: 'AROME/ARPEGE' },
  { id: 'ecmwf_ifs025', label: 'ECMWF IFS' },
  { id: 'gfs_global', label: 'GFS' },
  { id: 'icon_seamless', label: 'ICON' }
] as const;

/** Default sounding model, independent of the display order. */
export const DEFAULT_SOUNDING_MODEL: (typeof SOUNDING_MODELS)[number]['id'] = 'ecmwf_ifs025';

export const PRESSURE_LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200, 150, 100] as const;
const LEVEL_VARIABLES = ['temperature', 'dew_point', 'wind_speed', 'wind_direction', 'geopotential_height'] as const;
const SURFACE_VARIABLES = ['temperature_2m', 'dew_point_2m', 'surface_pressure', 'cape'] as const;

export interface ForecastResponse {
  latitude: number;
  longitude: number;
  elevation: number;
  hourly: Record<string, (number | null)[]> & { time: number[] };
}

export interface SoundingLevel {
  p: number;
  /** Geopotential height above sea level (m). */
  z: number | null;
  t: number;
  td: number | null;
  /** Wind speed (m/s) and direction it blows from (degrees). */
  ws: number | null;
  wd: number | null;
}

export interface Sounding {
  /** Valid time (ms since epoch). */
  time: number;
  elevation: number;
  surface: { p: number; t: number; td: number };
  /** Levels above the ground with a temperature, by decreasing pressure; missing levels are skipped. */
  levels: SoundingLevel[];
  /** CAPE reported by the model (J/kg). */
  modelCape: number | null;
}

/**
 * The sounding at one hour of an Open-Meteo response. Levels without a temperature (a model that
 * lacks them, such as ECMWF IFS at 975/950/900/800 hPa) and levels below the ground are skipped,
 * so traces stay continuous. Null when the surface values are missing for that hour.
 */
export function extractSounding(data: ForecastResponse, index: number): Sounding | null {
  const hr = data.hourly;
  const at = (key: string): number | null => {
    const v = hr[key]?.[index];
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };
  const p = at('surface_pressure');
  const t = at('temperature_2m');
  const td = at('dew_point_2m');
  if (p === null || t === null || td === null) return null;
  const levels: SoundingLevel[] = [];
  for (const lp of PRESSURE_LEVELS) {
    const lt = at(`temperature_${lp}hPa`);
    if (lp >= p || lt === null) continue;
    levels.push({
      p: lp,
      z: at(`geopotential_height_${lp}hPa`),
      t: lt,
      td: at(`dew_point_${lp}hPa`),
      ws: at(`wind_speed_${lp}hPa`),
      wd: at(`wind_direction_${lp}hPa`)
    });
  }
  if (levels.length < 2) return null;
  return { time: hr.time[index] * 1000, elevation: data.elevation, surface: { p, t, td }, levels, modelCape: at('cape') };
}

/** Three UTC days around the requested time (the day before to the day after): a stable cache key per day. */
function soundingUrl(lat: number, lon: number, time: Date, model: string): string {
  const day = (offset: number) => new Date(time.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
  const hourly = [...SURFACE_VARIABLES, ...LEVEL_VARIABLES.flatMap((v) => PRESSURE_LEVELS.map((p) => `${v}_${p}hPa`))];
  return buildUrl(API.forecast, {
    latitude: Number(lat.toFixed(3)),
    longitude: Number(lon.toFixed(3)),
    hourly,
    models: model,
    wind_speed_unit: 'ms',
    timeformat: 'unixtime',
    timezone: 'GMT',
    start_date: day(-1),
    end_date: day(1)
  });
}

const VARIABLE_COUNT = SURFACE_VARIABLES.length + LEVEL_VARIABLES.length * PRESSURE_LEVELS.length;
/*
 * Open-Meteo bills a window shorter than 14 days as 14 days: X-RateLimit-Cost was 8.4 for these
 * 84 variables over 2 hours, and 2.0 for 20 variables over 1, 3 or 4 days (checked 2026-12-19).
 * Estimating with the real 3 days would under-count by a factor of 4.7 before the server corrects it.
 */
const COST = estimateCost({ variables: VARIABLE_COUNT, days: 14 });

/* ---------------------------------------------------------------- panel */

const hosts = new WeakMap<HTMLElement, object>();
let lastModel: string = DEFAULT_SOUNDING_MODEL;

const timeFormat = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export async function renderSounding(ctx: AppContext, host: HTMLElement, opts: { lat: number; lon: number; time: Date }): Promise<void> {
  // A later call on the same host wins: earlier requests finishing late must not draw.
  const token = {};
  hosts.set(host, token);
  const current = () => hosts.get(host) === token;

  clear(host);
  host.classList.add('skewt');

  let model = lastModel;
  let data: ForecastResponse | null = null;
  let index = 0;
  let selectedTime = opts.time.getTime();
  let tableOpen = false;

  const select = h(
    'select.select.skewt__model',
    {
      id: uid('skewt-model'),
      onchange: (e: Event) => {
        model = lastModel = (e.target as HTMLSelectElement).value;
        void load();
      }
    },
    SOUNDING_MODELS.map((m) => h('option', { value: m.id, selected: m.id === model }, m.label))
  );
  const prev = h('button.btn.btn--icon', { type: 'button', 'aria-label': L('Heure précédente', 'Previous hour'), disabled: true, onclick: () => step(-1) }, icon(ICONS.prev));
  const next = h('button.btn.btn--icon', { type: 'button', 'aria-label': L('Heure suivante', 'Next hour'), disabled: true, onclick: () => step(1) }, icon(ICONS.next));
  const timeLabel = h('output.skewt__time', { 'aria-live': 'polite' }, timeFormat.format(opts.time));
  const body = h('div.skewt__body');

  host.append(
    h(
      'div.skewt__controls',
      null,
      h('label.field.skewt__field', { for: select.id }, L('Modèle', 'Model'), select),
      h('div.skewt__stepper', { role: 'group', 'aria-label': L('Heure du sondage', 'Sounding time') }, prev, timeLabel, next)
    ),
    body
  );

  function updateStepper() {
    const n = data?.hourly.time.length ?? 0;
    prev.disabled = !data || index <= 0;
    next.disabled = !data || index >= n - 1;
    timeLabel.textContent = timeFormat.format(new Date(data ? data.hourly.time[index] * 1000 : selectedTime));
  }

  function step(delta: number) {
    if (!data) return;
    index = Math.max(0, Math.min(data.hourly.time.length - 1, index + delta));
    selectedTime = data.hourly.time[index] * 1000;
    updateStepper();
    draw();
  }

  function draw() {
    clear(body);
    const sounding = data ? extractSounding(data, index) : null;
    if (!sounding) {
      body.append(h('div.state', { role: 'status' }, L('Ce modèle ne fournit pas de sondage pour cette heure. Essayez une autre heure ou un autre modèle.', 'This model gives no sounding for this time. Try another time or another model.')));
      return;
    }
    const label = SOUNDING_MODELS.find((m) => m.id === model)?.label ?? model;
    body.append(...drawSounding(host, sounding, ctx.settings.get().units, label, opts.lat, tableOpen, (open) => (tableOpen = open)));
  }

  async function load() {
    clear(body);
    data = null;
    updateStepper();
    body.append(
      h('div.skeleton.skewt__skeleton', { 'aria-hidden': 'true' }),
      h('p.sr-only', { role: 'status' }, L('Chargement du sondage…', 'Loading the sounding…'))
    );
    const requested = model;
    ctx.loading.begin('sounding');
    let failed = false;
    try {
      const res = await ctx.client.get<ForecastResponse>(soundingUrl(opts.lat, opts.lon, new Date(selectedTime), requested), { cost: COST, ttlMs: 60 * 60_000 });
      if (!current() || requested !== model) return;
      data = res.data;
      const times = data.hourly?.time ?? [];
      index = 0;
      for (let i = 1; i < times.length; i++) if (Math.abs(times[i] * 1000 - selectedTime) < Math.abs(times[index] * 1000 - selectedTime)) index = i;
      updateStepper();
      draw();
    } catch (err) {
      if (!current() || requested !== model) return;
      failed = true;
      if (err instanceof RateLimitedError) ctx.notices.rateLimited(err, () => void load());
      clear(body);
      body.append(
        h(
          'div.state.state--error',
          { role: 'alert' },
          h('p', null, errorText(err)),
          h('button.btn', { type: 'button', onclick: () => void load() }, L('Réessayer', 'Try again'))
        )
      );
    } finally {
      if (failed) ctx.loading.fail('sounding');
      else ctx.loading.end('sounding');
    }
  }

  await load();
}

function errorText(err: unknown): string {
  if (err instanceof RateLimitedError) return L('Le sondage n’a pas pu être chargé : limite de requêtes Open-Meteo atteinte.', 'The sounding could not be loaded: Open-Meteo request limit reached.');
  if (err instanceof NetworkError) return L('Le sondage n’a pas pu être chargé : connexion impossible.', 'The sounding could not be loaded: connection failed.');
  if (err instanceof UpstreamError) return L(`Open-Meteo n’a pas pu fournir le sondage (${err.message}).`, `Open-Meteo could not provide the sounding (${err.message}).`);
  return L('Le sondage n’a pas pu être chargé.', 'The sounding could not be loaded.');
}

/* ---------------------------------------------------------------- diagram */

const SVG_NS = 'http://www.w3.org/2000/svg';
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, text?: string): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Colours come from design tokens, read at draw time (SVG attributes cannot hold var()). */
function readColours(el: Element) {
  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  const v = (name: string) => cs?.getPropertyValue(name).trim() || 'currentColor';
  return {
    grid: v('--skewt-grid'),
    gridStrong: v('--skewt-grid-strong'),
    dry: v('--skewt-dry-adiabat'),
    moist: v('--skewt-moist-adiabat'),
    mixing: v('--skewt-mixing-ratio'),
    zero: v('--skewt-zero'),
    axis: v('--skewt-axis'),
    temp: v('--skewt-temperature'),
    dew: v('--skewt-dewpoint'),
    parcel: v('--skewt-parcel'),
    cape: v('--skewt-cape'),
    cin: v('--skewt-cin'),
    wind: v('--skewt-wind'),
    text: v('--skewt-text')
  };
}

const W = 480;
const H = 440;
const M = { l: 40, r: 60, t: 16, b: 26 };
const P_BOTTOM = 1050;
const P_TOP = 100;
const T_MIN = -40;
const T_MAX = 50;
/** Isotherms rise one unit right per unit up: 45° on screen. */
const SKEW = 1;

function wind(ws: number, wd: number) {
  const r = (wd * Math.PI) / 180;
  return { u: -ws * Math.sin(r), v: -ws * Math.cos(r) };
}

/** Wind barb at the origin for a north wind (staff pointing up); rotate by the direction. */
export function barbPath(knots: number, side: 1 | -1): { staff: string; flags: string } | null {
  let v = Math.round(knots / 5) * 5;
  if (v < 5) return null;
  const L = 26;
  const len = 10;
  const gap = 4;
  let y = -L;
  let staff = `M0,0V${-L}`;
  let flags = '';
  while (v >= 50) {
    flags += `M0,${y}L${side * len},${y + 2}L0,${y + 5}Z`;
    y += 7;
    v -= 50;
  }
  while (v >= 10) {
    staff += `M0,${y}L${side * len},${y - 4}`;
    y += gap;
    v -= 10;
  }
  if (v >= 5) {
    if (y === -L) y += gap; // a lone half barb sits one step in from the tip
    staff += `M0,${y}L${(side * len) / 2},${y - 2}`;
  }
  return { staff, flags };
}

function drawSounding(
  host: HTMLElement,
  s: Sounding,
  units: UnitPrefs,
  modelLabel: string,
  lat: number,
  tableOpen: boolean,
  onTable: (open: boolean) => void
): HTMLElement[] {
  const col = readColours(host);
  const y = scaleLog().domain([P_BOTTOM, P_TOP]).range([H - M.b, M.t]);
  const xT = scaleLinear().domain([T_MIN, T_MAX]).range([M.l, W - M.r]);
  const yBottom = H - M.b;
  const X = (t: number, p: number) => xT(t) + SKEW * (yBottom - y(p));
  const path = line<[number, number]>();
  const curve = (pts: { t: number; p: number }[]) => path(pts.map((q) => [X(q.t, q.p), y(q.p)])) ?? '';
  const tempLabel = (c: number) => formatValue(c, 'temperature', units);

  const env: EnvLevel[] = [
    { p: s.surface.p, t: s.surface.t, td: s.surface.td },
    ...s.levels.filter((l) => l.td !== null).map((l) => ({ p: l.p, t: l.t, td: l.td as number }))
  ];
  const parcel: CapeCin = capeCin(env);

  // Heights: geopotential, interpolated in ln p, the surface at the model elevation.
  const zLevels = [{ p: s.surface.p, z: s.elevation }, ...s.levels.filter((l) => l.z !== null).map((l) => ({ p: l.p, z: l.z as number }))];
  const zAt = (p: number) => interpolateLogP(zLevels, zLevels.map((l) => l.z), p);

  const profile = [{ p: s.surface.p, t: s.surface.t }, ...s.levels];
  let freezing: number | null = null;
  for (let i = 0; i < profile.length - 1; i++) {
    const a = profile[i];
    const b = profile[i + 1];
    if (a.t > 0 && b.t <= 0) {
      const f = a.t / (a.t - b.t);
      freezing = Math.exp(Math.log(a.p) + f * (Math.log(b.p) - Math.log(a.p)));
      break;
    }
  }

  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'skewt__svg', role: 'img', 'aria-labelledby': uid('skewt-title') });
  const titleId = root.getAttribute('aria-labelledby')!;
  const summaryId = uid('skewt-summary');
  root.setAttribute('aria-describedby', summaryId);
  root.append(svg('title', { id: titleId }, L(`Diagramme Skew-T log-p, modèle ${modelLabel}`, `Skew-T log-p diagram, ${modelLabel} model`)));

  const clipId = uid('skewt-clip');
  const defs = svg('defs');
  const clipPath = svg('clipPath', { id: clipId });
  clipPath.append(svg('rect', { x: M.l, y: M.t, width: W - M.l - M.r, height: H - M.t - M.b }));
  defs.append(clipPath);
  root.append(defs);

  const plot = svg('g', { 'clip-path': `url(#${clipId})` });
  root.append(plot);
  const stroke = (d: string, colour: string, width: number, extra: Record<string, string | number> = {}) =>
    svg('path', { d, fill: 'none', stroke: colour, 'stroke-width': width, ...extra });

  const sweep = (from: number, to: number, stepP: number) => {
    const ps: number[] = [];
    for (let p = from; p >= to; p -= stepP) ps.push(p);
    if (ps[ps.length - 1] !== to) ps.push(to);
    return ps;
  };

  // Isobars
  const isobars = [1000, 925, 850, 700, 600, 500, 400, 300, 250, 200, 150, 100];
  for (const p of isobars) plot.append(stroke(`M${M.l},${y(p)}H${W - M.r}`, col.grid, 1));

  // Isotherms, every 10 °C or 20 °F; the 0 °C isotherm stands out
  const isoStep = units.temperature === 'F' ? 20 : 10;
  const isoValues: number[] = [];
  for (let v = Math.ceil(convert(-130, 'temperature', units) / isoStep) * isoStep; v <= convert(T_MAX, 'temperature', units); v += isoStep) isoValues.push(v);
  for (const v of isoValues) {
    const c = toBase(v, 'temperature', units);
    plot.append(stroke(curve([{ t: c, p: P_BOTTOM }, { t: c, p: P_TOP }]), col.grid, 1));
  }
  plot.append(stroke(curve([{ t: 0, p: P_BOTTOM }, { t: 0, p: P_TOP }]), col.zero, 1.2, { 'stroke-dasharray': '4 3' }));

  // Dry adiabats, every 10 K of potential temperature
  const drySweep = sweep(P_BOTTOM, P_TOP, 25);
  for (let theta = 240; theta <= 460; theta += 10) {
    plot.append(stroke(curve(drySweep.map((p) => ({ p, t: dryAdiabatTemperature(theta, p) }))), col.dry, 0.8));
  }

  // Moist (pseudo-)adiabats, labelled by their temperature at 1000 hPa
  const moistSweep = sweep(P_BOTTOM, 200, 25);
  for (let t0 = -16; t0 <= 36; t0 += 4) {
    const ts = moistAdiabat(t0, 1000, moistSweep);
    plot.append(stroke(curve(moistSweep.map((p, i) => ({ p, t: ts[i] }))), col.moist, 0.8, { 'stroke-dasharray': '6 3' }));
  }

  // Mixing-ratio lines (g/kg), lower troposphere only
  const mixSweep = sweep(P_BOTTOM, 600, 50);
  for (const g of [0.4, 1, 2, 4, 7, 10, 16, 24]) {
    plot.append(stroke(curve(mixSweep.map((p) => ({ p, t: temperatureAtMixingRatio(g / 1000, p) }))), col.mixing, 0.8, { 'stroke-dasharray': '1 3' }));
    const tTop = temperatureAtMixingRatio(g / 1000, 600);
    plot.append(svg('text', { x: X(tTop, 600), y: y(600) - 3, fill: col.mixing, 'text-anchor': 'middle', class: 'skewt__tiny' }, L(String(g).replace('.', ','), String(g))));
  }

  // CAPE and CIN shading between the parcel and the environment
  const samples = parcel.samples;
  if (parcel.lfc !== null) {
    const lfc = parcel.lfc;
    const el = parcel.el ?? P_TOP;
    const band = area<BuoyancySample>()
      .x0((q) => X(q.env, q.p))
      .x1((q) => X(q.parcel, q.p))
      .y((q) => y(q.p));
    plot.append(svg('path', { d: band.defined((q) => q.p <= lfc && q.p >= el && q.b > 0)(samples) ?? '', fill: col.cape, 'data-area': 'cape' }));
    plot.append(svg('path', { d: band.defined((q) => q.p >= lfc && q.b < 0)(samples) ?? '', fill: col.cin, 'data-area': 'cin' }));
  }

  // Parcel path
  plot.append(stroke(curve(samples.map((q) => ({ p: q.p, t: q.parcel }))), col.parcel, 1.5, { 'stroke-dasharray': '5 3', 'data-trace': 'parcel' }));

  // Temperature and dew point traces, continuous through the levels the model provides
  plot.append(stroke(curve(profile), col.temp, 2.5, { 'data-trace': 'temperature', 'stroke-linejoin': 'round' }));
  const dew = [{ p: s.surface.p, t: s.surface.td }, ...s.levels.filter((l) => l.td !== null).map((l) => ({ p: l.p, t: l.td as number }))];
  plot.append(stroke(curve(dew), col.dew, 2.5, { 'data-trace': 'dewpoint', 'stroke-linejoin': 'round' }));

  // LCL and freezing level annotations
  const lclP = parcel.lcl.pressure;
  const lx = X(parcel.lcl.temperature, lclP);
  plot.append(stroke(`M${lx - 10},${y(lclP)}H${lx + 10}`, col.text, 1.5));
  plot.append(svg('text', { x: lx + 13, y: y(lclP) + 4, fill: col.text, class: 'skewt__label' }, 'LCL'));
  if (freezing !== null) {
    const fy = y(freezing);
    plot.append(stroke(`M${W - M.r - 44},${fy}H${W - M.r}`, col.zero, 1.5));
    plot.append(svg('text', { x: W - M.r - 4, y: fy - 4, fill: col.zero, 'text-anchor': 'end', class: 'skewt__label' }, tempLabel(0)));
  }

  // Computed CAPE and CIN, top left where the traces never reach
  const capeText = formatValue(Math.round(parcel.cape), 'energy', units);
  const cinText = formatValue(Math.round(parcel.cin), 'energy', units);
  plot.append(svg('text', { x: M.l + 6, y: M.t + 16, fill: col.text, 'text-anchor': 'start', class: 'skewt__label' }, `CAPE ${capeText}`));
  plot.append(svg('text', { x: M.l + 6, y: M.t + 32, fill: col.text, 'text-anchor': 'start', class: 'skewt__label' }, `CIN ${cinText}`));

  // Frame and axes
  root.append(svg('rect', { x: M.l, y: M.t, width: W - M.l - M.r, height: H - M.t - M.b, fill: 'none', stroke: col.gridStrong }));
  for (const p of isobars) {
    root.append(svg('text', { x: M.l - 4, y: y(p) + 4, fill: col.axis, 'text-anchor': 'end', class: 'skewt__tick' }, String(p)));
  }
  root.append(svg('text', { x: M.l - 4, y: H - 4, fill: col.axis, 'text-anchor': 'end', class: 'skewt__tick' }, 'hPa'));
  for (const v of isoValues) {
    const x = X(toBase(v, 'temperature', units), P_BOTTOM);
    if (x < M.l + 8 || x > W - M.r - 8) continue;
    root.append(svg('text', { x, y: H - 8, fill: col.axis, 'text-anchor': 'middle', class: 'skewt__tick' }, formatValue(toBase(v, 'temperature', units), 'temperature', units)));
  }

  // Wind barbs in knots on the right; feathers towards low pressure (left of the wind in the north)
  const side: 1 | -1 = lat >= 0 ? 1 : -1;
  const bx = W - 30;
  const barbs = svg('g', { class: 'skewt__barbs', stroke: col.wind, fill: col.wind, 'stroke-width': 1.5, 'stroke-linecap': 'round' });
  for (const l of s.levels) {
    if (l.ws === null || l.wd === null) continue;
    const g = svg('g', { transform: `translate(${bx},${y(l.p)}) rotate(${l.wd})` });
    const b = barbPath(l.ws * KN_PER_MS, side);
    if (b) {
      g.append(svg('path', { d: b.staff, fill: 'none' }));
      if (b.flags) g.append(svg('path', { d: b.flags, stroke: 'none' }));
    } else {
      g.append(svg('circle', { r: 3.5, fill: 'none' }));
    }
    barbs.append(g);
  }
  root.append(barbs);

  /* -------- text: statistics, summary for screen readers, legend and table */

  const lclHeight = zAt(lclP) - s.elevation;
  const freezingText =
    s.surface.t <= 0
      ? L('Température négative dès la surface.', 'Temperature below zero from the surface up.')
      : freezing === null
        ? L('Pas d’isotherme 0 °C dans le profil.', 'No 0°C level in the profile.')
        : L(`Isotherme ${tempLabel(0)} vers ${formatValue(Math.round(zAt(freezing) / 10) * 10, 'length', units)} d’altitude (${Math.round(freezing)} hPa).`, `${tempLabel(0)} level at about ${formatValue(Math.round(zAt(freezing) / 10) * 10, 'length', units)} altitude (${Math.round(freezing)} hPa).`);

  // Bulk shear between the lowest wind and 6 km above the ground, interpolated in height
  let shearText = '';
  const winds = s.levels.filter((l) => l.ws !== null && l.wd !== null && l.z !== null);
  if (winds.length >= 2) {
    const target = s.elevation + 6000;
    const above = winds.findIndex((l) => (l.z as number) >= target);
    if (above > 0) {
      const a = winds[above - 1];
      const b = winds[above];
      const f = (target - (a.z as number)) / ((b.z as number) - (a.z as number));
      const wa = wind(a.ws!, a.wd!);
      const wb = wind(b.ws!, b.wd!);
      const top = { u: wa.u + f * (wb.u - wa.u), v: wa.v + f * (wb.v - wa.v) };
      const low = wind(winds[0].ws!, winds[0].wd!);
      const shear = Math.hypot(top.u - low.u, top.v - low.v);
      shearText = L(`Cisaillement du vent entre ${winds[0].p} hPa et 6 km au-dessus du sol : ${formatValue(shear, 'speed', units)}.`, `Wind shear between ${winds[0].p} hPa and 6 km above the ground: ${formatValue(shear, 'speed', units)}.`);
    }
  }

  const modelCape = s.modelCape === null ? '' : L(` Le modèle indique ${formatValue(Math.round(s.modelCape), 'energy', units)}.`, ` The model gives ${formatValue(Math.round(s.modelCape), 'energy', units)}.`);
  const summary = [
    L(`Sondage ${modelLabel} du ${timeFormat.format(new Date(s.time))}.`, `${modelLabel} sounding for ${timeFormat.format(new Date(s.time))}.`),
    L(`Niveau de condensation (LCL) vers ${Math.round(lclP)} hPa, soit ${formatValue(Math.max(0, Math.round(lclHeight / 10) * 10), 'length', units)} au-dessus du sol.`, `Condensation level (LCL) at about ${Math.round(lclP)} hPa, or ${formatValue(Math.max(0, Math.round(lclHeight / 10) * 10), 'length', units)} above the ground.`),
    L(`CAPE calculée pour une particule de surface : ${capeText}, CIN : ${cinText}.${modelCape}`, `CAPE computed for a surface parcel: ${capeText}, CIN: ${cinText}.${modelCape}`),
    freezingText,
    shearText
  ]
    .filter(Boolean)
    .join(' ');

  const figure = h('figure.skewt__figure', null, root, h('p.sr-only', { id: summaryId }, summary));

  const legend = h(
    'ul.skewt__legend',
    { 'aria-hidden': 'true' },
    h('li', null, h('span.skewt__swatch.skewt__swatch--temperature'), L('Température', 'Temperature')),
    h('li', null, h('span.skewt__swatch.skewt__swatch--dewpoint'), L('Point de rosée', 'Dew point')),
    h('li', null, h('span.skewt__swatch.skewt__swatch--parcel'), L('Particule de surface', 'Surface parcel')),
    h('li', null, h('span.skewt__swatch.skewt__swatch--cape'), 'CAPE'),
    h('li', null, h('span.skewt__swatch.skewt__swatch--cin'), 'CIN')
  );

  const stats = h(
    'dl.skewt__stats',
    null,
    h('dt', null, 'LCL'),
    h('dd', null, L(`${Math.round(lclP)} hPa, ${formatValue(Math.max(0, Math.round(lclHeight / 10) * 10), 'length', units)} sol`, `${Math.round(lclP)} hPa, ${formatValue(Math.max(0, Math.round(lclHeight / 10) * 10), 'length', units)} above ground`)),
    h('dt', null, 'CAPE'),
    h('dd', null, s.modelCape === null ? capeText : L(`${capeText} (modèle ${formatValue(Math.round(s.modelCape), 'energy', units)})`, `${capeText} (model ${formatValue(Math.round(s.modelCape), 'energy', units)})`)),
    h('dt', null, 'CIN'),
    h('dd', null, cinText),
    h('dt', null, L(`Isotherme ${tempLabel(0)}`, `${tempLabel(0)} level`)),
    h('dd', null, freezing === null ? '—' : `${formatValue(Math.round(zAt(freezing) / 10) * 10, 'length', units)}`)
  );

  const tableId = uid('skewt-table');
  const rows = [
    { label: 'Surface', p: s.surface.p, z: s.elevation as number | null, t: s.surface.t, td: s.surface.td as number | null, ws: null as number | null, wd: null as number | null },
    ...s.levels.map((l) => ({ label: `${l.p} hPa`, ...l }))
  ];
  const table = h(
    'div.skewt__table',
    { id: tableId, hidden: !tableOpen },
    h(
      'table.data-table',
      null,
      h('caption.sr-only', null, L(`Niveaux du sondage ${modelLabel}`, `Levels of the ${modelLabel} sounding`)),
      h(
        'thead',
        null,
        h('tr', null, h('th', { scope: 'col' }, L('Niveau', 'Level')), h('th', { scope: 'col' }, 'Altitude'), h('th', { scope: 'col' }, L('Température', 'Temperature')), h('th', { scope: 'col' }, L('Point de rosée', 'Dew point')), h('th', { scope: 'col' }, L('Vent', 'Wind')))
      ),
      h(
        'tbody',
        null,
        rows.map((r) =>
          h(
            'tr',
            null,
            h('th', { scope: 'row' }, r.label === 'Surface' ? `Surface (${Math.round(r.p)} hPa)` : r.label),
            h('td', null, formatValue(r.z, 'length', units)),
            h('td', null, formatValue(r.t, 'temperature', units)),
            h('td', null, formatValue(r.td, 'temperature', units)),
            h('td', null, r.ws === null || r.wd === null ? '—' : `${compass(r.wd)} ${formatValue(r.ws, 'speed', units)}`)
          )
        )
      )
    )
  );
  const toggle = h(
    'button.btn.btn--quiet.skewt__toggle',
    {
      type: 'button',
      'aria-expanded': String(tableOpen),
      'aria-controls': tableId,
      onclick: () => {
        const open = Boolean(table.hidden);
        table.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        toggle.textContent = open ? L('Masquer le tableau', 'Hide the table') : L('Voir le tableau', 'Show the table');
        onTable(open);
      }
    },
    tableOpen ? L('Masquer le tableau', 'Hide the table') : L('Voir le tableau', 'Show the table')
  );

  return [figure, legend, stats, toggle, table];
}
