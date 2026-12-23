/** Forecast over the race window, model by model: rotation, strength, gusts, and how far they agree. */
import { bboxContains, type BBox } from '../data/catalogue';
import { API, buildUrl, estimateCost } from '../data/point-client';
import { WIND_VARIABLES } from '../data/wind-request';
import { deg, rad } from '../tools/geo';
import { angleDiff } from '../tools/nav-math';
import { norm360 } from './plane';
import { meanDirection } from './wind';

type Values = (number | null)[];

export interface ModelWind {
  label: string;
  /** UNIX seconds, hourly. */
  time: number[];
  /** Knots. */
  speed: Values;
  dir: Values;
  gust: Values;
}

interface BriefingModel {
  api: string;
  label: string;
  region?: BBox;
}

/** Fine models first: on an inshore course they see the coast, the global ones do not. */
const MODELS: BriefingModel[] = [
  { api: 'meteofrance_arome_france_hd', label: 'AROME HD', region: [-8, 38, 12, 53] },
  { api: 'meteofrance_arome_france', label: 'AROME', region: [-12, 37.5, 16, 55.4] },
  { api: 'meteofrance_arpege_europe', label: 'ARPEGE', region: [-32, 20, 42, 72] },
  { api: 'icon_seamless', label: 'ICON' },
  { api: 'ecmwf_ifs', label: 'ECMWF' },
  { api: 'gfs_global', label: 'GFS' }
];

const DAY_S = 86_400;

export function briefingRequest(lat: number, lon: number, fromS: number, toS: number, nowS: number): { url: string; cost: number; models: BriefingModel[] } {
  const models = MODELS.filter((m) => !m.region || bboxContains(m.region, lon, lat));
  // The last hour asked for is the one after the end: the wind is read between two hours
  const endS = Math.ceil(toS / 3600) * 3600;
  const days = Math.min(7, Math.max(1, Math.floor(endS / DAY_S) - Math.floor(nowS / DAY_S) + 1));
  const past = fromS < Math.floor(nowS / DAY_S) * DAY_S ? 1 : undefined;
  const url = buildUrl(API.forecast, { latitude: lat.toFixed(4), longitude: lon.toFixed(4), hourly: [...WIND_VARIABLES], models: models.map((m) => m.api), forecast_days: days, past_days: past, wind_speed_unit: 'kn', timeformat: 'unixtime' });
  return { url, cost: estimateCost({ variables: WIND_VARIABLES.length, models: models.length, days: days + (past ?? 0) }), models };
}

export interface BriefingResponse {
  hourly?: Record<string, Values>;
}

export function modelsFromResponse(r: BriefingResponse, models: { api: string; label: string }[]): ModelWind[] {
  const h = r.hourly ?? {};
  const column = (v: string, api: string): Values => h[`${v}_${api}`] ?? (models.length === 1 ? h[v] : undefined) ?? [];
  return models.map(({ api, label }) => ({ label, time: (h.time ?? []).map(Number), speed: column('wind_speed_10m', api), dir: column('wind_direction_10m', api), gust: column('wind_gusts_10m', api) }));
}

export interface ModelBrief {
  label: string;
  fromDir: number;
  /** Speed at the start of the window. */
  fromKn: number;
  toDir: number;
  /** Signed rotation over the window, positive to the right. */
  rotationDeg: number;
  meanKn: number;
  gustKn: number | null;
  meanDir: number;
  /** Furthest left and furthest right in the window: a swing there and back does not show in start and end. */
  leftDir: number;
  rightDir: number;
  swingDeg: number;
}

/** The models together at one moment. */
export interface BriefHour {
  /** UNIX seconds. */
  t: number;
  dir: number;
  /** Model furthest to the left and furthest to the right. */
  leftDir: number;
  rightDir: number;
  kn: number;
  /** Highest gust any model gives for the hour; null when none gives one. */
  gustKn: number | null;
}

export interface Briefing {
  models: ModelBrief[];
  /** Mean of the models over the window. */
  twd: number;
  twsKn: number;
  /** Largest distance of a model from that mean. */
  spreadDeg: number;
  spreadKn: number;
  /** Widest swing any model sees during the window. */
  swingDeg: number;
  /** Largest rotation of a model over the window, signed; in the direction of `rotation` when they agree on one. */
  rotationDeg: number;
  /** How far the wind comes back on itself at most: what is left of the swing once the rotation is taken off. */
  backDeg: number;
  /** The start, each full hour, and the end. */
  hours: BriefHour[];
  /** « split »: models turn in opposite directions. */
  rotation: 'right' | 'left' | 'steady' | 'split';
  /** The models at the start of the window: the wind the line and the first beat are set for, not the mean of the race. */
  start: { twd: number; twsKn: number; spreadDeg: number };
}

/** Under this, a rotation over the window is not worth a plan. */
const STEADY_DEG = 5;

export function windAt(m: ModelWind, t: number): { dir: number; kn: number } | null {
  const i = m.time.findIndex((x, k) => k + 1 < m.time.length && x <= t && t <= m.time[k + 1]);
  if (i < 0) return null;
  const [d0, d1, s0, s1] = [m.dir[i], m.dir[i + 1], m.speed[i], m.speed[i + 1]];
  if (d0 == null || d1 == null || s0 == null || s1 == null) return null;
  const f = (t - m.time[i]) / (m.time[i + 1] - m.time[i]);
  // Direction through the wind vectors, so 350 to 010 goes by north and a light wind weighs little
  const x = s0 * Math.sin(rad(d0)) * (1 - f) + s1 * Math.sin(rad(d1)) * f;
  const y = s0 * Math.cos(rad(d0)) * (1 - f) + s1 * Math.cos(rad(d1)) * f;
  return { dir: norm360(deg(Math.atan2(x, y))), kn: s0 + (s1 - s0) * f };
}

function hourOf(models: ModelWind[], t: number): BriefHour | null {
  const winds = models.map((m) => windAt(m, t)).filter((w) => w !== null);
  const dir = meanDirection(winds.map((w) => w.dir));
  if (dir === null) return null;
  const off = winds.map((w) => angleDiff(dir, w.dir));
  // A gust is given for the hour that ends then
  const gusts = models.map((m) => m.gust[m.time.findIndex((x) => x >= t)]).filter((g) => g != null);
  return { t, dir, leftDir: norm360(dir + Math.min(...off)), rightDir: norm360(dir + Math.max(...off)), kn: winds.reduce((a, w) => a + w.kn, 0) / winds.length, gustKn: gusts.length ? Math.max(...gusts) : null };
}

const STEPS = 8;

function brief(m: ModelWind, fromS: number, toS: number): ModelBrief | null {
  const w = Array.from({ length: STEPS + 1 }, (_, k) => windAt(m, fromS + ((toS - fromS) * k) / STEPS));
  if (w.some((x) => x === null)) return null;
  const s = w as { dir: number; kn: number }[];
  // Added step by step, a rotation of more than 180 degrees keeps its direction
  let rotationDeg = 0;
  for (let k = 1; k < s.length; k++) rotationDeg += angleDiff(s[k - 1].dir, s[k].dir);
  // The even steps miss the hours of the model, where its extremes are
  const all = [fromS, ...m.time.filter((t) => t > fromS && t < toS), toS].map((t) => windAt(m, t)?.dir ?? s[0].dir);
  let turned = 0;
  const swing = all.map((d, k) => (turned += k ? angleDiff(all[k - 1], d) : 0));
  const [left, right] = [Math.min(...swing), Math.max(...swing)];
  const gusts = m.gust.filter((g, i): g is number => g != null && m.time[i] > fromS - 3600 && m.time[i] < toS + 3600);
  return { label: m.label, fromDir: s[0].dir, fromKn: s[0].kn, toDir: s[STEPS].dir, rotationDeg, meanKn: s.reduce((a, x) => a + x.kn, 0) / s.length, gustKn: gusts.length ? Math.max(...gusts) : null, meanDir: meanDirection(s.map((x) => x.dir)) ?? s[0].dir, leftDir: norm360(all[0] + left), rightDir: norm360(all[0] + right), swingDeg: right - left };
}

export function buildBriefing(models: ModelWind[], fromS: number, toS: number): Briefing | null {
  const known = models.map((m) => ({ m, b: brief(m, fromS, toS) })).filter((x): x is { m: ModelWind; b: ModelBrief } => x.b !== null);
  const list = known.map((x) => x.b);
  const twd = meanDirection(list.map((b) => b.meanDir));
  if (twd === null) return null;
  const twsKn = list.reduce((a, b) => a + b.meanKn, 0) / list.length;
  const right = list.filter((b) => b.rotationDeg >= STEADY_DEG).length;
  const left = list.filter((b) => b.rotationDeg <= -STEADY_DEG).length;
  const rotation = right && left ? 'split' : right * 2 > list.length ? 'right' : left * 2 > list.length ? 'left' : 'steady';
  const startTwd = meanDirection(list.map((b) => b.fromDir)) ?? twd;
  const start = { twd: startTwd, twsKn: list.reduce((a, b) => a + b.fromKn, 0) / list.length, spreadDeg: Math.max(...list.map((b) => Math.abs(angleDiff(startTwd, b.fromDir)))) };
  const full = Array.from({ length: Math.max(0, Math.ceil(toS / 3600) - Math.floor(fromS / 3600) - 1) }, (_, i) => (Math.floor(fromS / 3600) + 1 + i) * 3600);
  const hours = [fromS, ...full, toS].map((t) => hourOf(known.map((x) => x.m), t)).filter((x) => x !== null);
  const sign = rotation === 'left' ? -1 : rotation === 'right' ? 1 : 0;
  const rotationDeg = list.reduce((a, b) => ((sign ? b.rotationDeg * sign > a * sign : Math.abs(b.rotationDeg) > Math.abs(a)) ? b.rotationDeg : a), 0);
  return { hours, rotationDeg, backDeg: Math.max(...list.map((b) => b.swingDeg - Math.abs(b.rotationDeg))), start, models: list, twd, twsKn, spreadDeg: Math.max(...list.map((b) => Math.abs(angleDiff(twd, b.meanDir)))), spreadKn: Math.max(...list.map((b) => Math.abs(b.meanKn - twsKn))), swingDeg: Math.max(...list.map((b) => b.swingDeg)), rotation };
}
