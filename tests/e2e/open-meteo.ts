/**
 * A weather service of our own for the browser tests: the same questions as Open-Meteo, answered
 * from formulas. The same place, model and hour of the day give the same figures on any date, so a
 * test depends neither on the weather nor on the free quota of the real service.
 *
 * What it cannot answer it refuses with `Unanswerable`: a new variable, model or parameter must be
 * added here, never left to a guess.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { bboxContains, MODELS, POINT_MODELS, type BBox } from '../../src/data/catalogue';

export class Unanswerable extends Error {}
export interface Answer {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

const HOUR = 3600;
const DAY = 24 * HOUR;
const sin = (turns: number) => Math.sin(2 * Math.PI * turns);
const rad = (deg: number) => (deg * Math.PI) / 180;
const round = (v: number, decimals: number) => Number(v.toFixed(decimals)) + 0;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const seeds = new Map<string, number>();
/** A number from 0 to 1 that belongs to a name. */
function seed(name: string): number {
  const known = seeds.get(name);
  if (known !== undefined) return known;
  let n = 2166136261;
  for (const c of name) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
  n = Math.imul(n ^ (n >>> 15), 2246822507);
  const value = ((n ^ (n >>> 13)) >>> 0) / 2 ** 32;
  seeds.set(name, value);
  return value;
}

/* ------------------------------------------------------------------ models */

/** Hours a run reaches. */
const REACH: Record<string, number> = {
  ecmwf_ifs: 360,
  ecmwf_ifs025: 360,
  ecmwf_aifs025_single: 360,
  gfs_global: 384,
  ncep_aigfs025: 384,
  icon_global: 180,
  meteofrance_arpege_world: 102,
  meteofrance_arpege_europe: 102,
  meteofrance_arome_france: 51,
  meteofrance_arome_france_hd: 48,
  ukmo_global_deterministic_10km: 168,
  ukmo_uk_deterministic_2km: 54,
  gem_global: 240,
  gem_hrdps_continental: 48,
  jma_gsm: 264,
  jma_msm: 78,
  cma_grapes_global: 240,
  icon_eu: 120,
  icon_d2: 48,
  meteoswiss_icon_ch1: 33,
  meteoswiss_icon_ch2: 120,
  italia_meteo_arpae_icon_2i: 72,
  knmi_harmonie_arome_europe: 60,
  dmi_harmonie_arome_europe: 60,
  metno_nordic: 66,
  gfs_hrrr: 48,
  ncep_nbm_conus: 264
};
/** Answers made of several models, each until its end; the first that covers the place goes first. */
const BLENDS: Record<string, string[]> = {
  best_match: ['meteofrance_arome_france_hd', 'meteofrance_arome_france', 'meteofrance_arpege_europe', 'gfs_hrrr', 'icon_eu', 'ecmwf_ifs', 'gfs_global'],
  meteofrance_seamless: ['meteofrance_arome_france_hd', 'meteofrance_arome_france', 'meteofrance_arpege_europe', 'meteofrance_arpege_world'],
  meteofrance_arome_seamless: ['meteofrance_arome_france_hd', 'meteofrance_arome_france'],
  icon_seamless: ['icon_d2', 'icon_eu', 'icon_global'],
  ukmo_seamless: ['ukmo_uk_deterministic_2km', 'ukmo_global_deterministic_10km'],
  gem_seamless: ['gem_hrdps_continental', 'gem_global'],
  jma_seamless: ['jma_msm', 'jma_gsm']
};
const ENSEMBLES: Record<string, { members: number; reach: number; region?: BBox; gusts?: false }> = {
  ecmwf_ifs025: { members: 51, reach: 360 },
  ecmwf_ifs_europe_ensemble: { members: 51, reach: 144, region: [-30, 30, 45, 72] },
  ecmwf_aifs025: { members: 51, reach: 360, gusts: false },
  gfs_seamless: { members: 31, reach: 384 },
  icon_seamless: { members: 40, reach: 180 },
  gem_global: { members: 21, reach: 384, gusts: false },
  ukmo_global_ensemble_20km: { members: 18, reach: 198 }
};
const REGIONS = new Map(MODELS.flatMap((m) => (m.pointApi && m.region ? [[m.pointApi, m.region] as const] : [])));
const WORLD: BBox = [-180, -90, 180, 90];
const covers = (model: string, p: Place) => bboxContains(REGIONS.get(model) ?? WORLD, p.lon, p.lat);
/** Models trained on a few fields only publish no gusts. */
const WITHOUT_GUSTS = new Set(['ecmwf_aifs025_single', 'ncep_aigfs025']);
/** Levels the 0.25° ECMWF files do not carry. */
const ECMWF_GAPS = new Set([975, 950, 900, 800]);
const DOMAINS = new Set([...MODELS.flatMap((m) => m.domains), ...POINT_MODELS.map((m) => m.runDomain)]);

/** Start of the latest run: one every six hours, out three hours and a half later. */
const lastRun = (now: number) => Math.floor((now - 3.5 * HOUR) / (6 * HOUR)) * 6 * HOUR;

/** The model that speaks at an hour, null past the end of all or outside their area. */
function speaker(model: string, p: Place, t: number, now: number): string | null {
  const chain = BLENDS[model] ?? [model];
  return chain.find((m) => covers(m, p) && t <= lastRun(now) + REACH[m] * HOUR) ?? null;
}

/* ------------------------------------------------------------------ the weather itself */

interface Place {
  lat: number;
  lon: number;
}
interface Hour {
  t: number;
  /** Hours since midnight UTC of the day of the question: what the weather depends on. */
  h: number;
}
/** Who speaks: a model, and for an ensemble which member. */
interface Voice {
  name: string;
  member: number;
}

/** What one model, or one member, adds to the common weather: slow, and wider with the hours for a member. */
function drift(v: Voice, h: number, what: string): number {
  const a = seed(`${v.name}/${what}`);
  const model = 0.5 * sin(h / 31 + a) + 0.5 * (2 * a - 1);
  if (!v.member) return model;
  const b = seed(`${v.name}/${what}/${v.member}`);
  return model + clamp(0.3 + h / 60, 0.3, 4) * (0.7 * (2 * b - 1) + 0.3 * sin(h / 40 + 7 * b));
}

/** Knots: 6 to 22, stronger in the afternoon, a system every four days or so. */
const windKn = (p: Place, h: number, v: Voice) => Math.max(1, 13.5 + 2.5 * sin((h - 9) / 24) + 5 * sin(h / 100 + p.lat / 60 + p.lon / 80) + 1.6 * drift(v, h, 'wind'));
const gustKn = (p: Place, h: number, v: Voice) => windKn(p, h, v) * 1.35 + 1.5 + 0.8 * Math.abs(drift(v, h, 'gust'));
const windFrom = (p: Place, h: number, v: Voice) => (((250 + 35 * sin(h / 130 + p.lon / 90) + 8 * drift(v, h, 'direction')) % 360) + 360) % 360;
/** mm in the hour: a front now and then. */
const rainMm = (p: Place, h: number, v: Voice) => Math.max(0, sin(h / 41 + p.lon / 50 + 0.05 * drift(v, h, 'rain')) - 0.8) * 9;
const temperature = (p: Place, h: number, v: Voice) => 11 + (48 - Math.abs(p.lat)) * 0.5 + 3 * sin((h - 9) / 24) + 0.8 * drift(v, h, 'temperature');
const seaPressure = (p: Place, h: number, v: Voice) => 1015 + 8 * sin(h / 120 + p.lat / 100) + 0.7 * drift(v, h, 'pressure');
const cloud = (p: Place, h: number, v: Voice, level: string) => clamp(45 + 60 * sin(h / 29 + seed(level) + p.lon / 60) + 8 * drift(v, h, level), 0, 100);

/** Height of the sun above the horizon, degrees. */
function sunHeight({ lat, lon }: Place, t: number): number {
  const day = (t / DAY + 10.5) % 365.2422;
  const declination = rad(-23.44 * Math.cos(rad((360 / 365.2422) * day)));
  const hourAngle = rad((t % DAY) / 240 - 180 + lon);
  return (Math.asin(Math.sin(rad(lat)) * Math.sin(declination) + Math.cos(rad(lat)) * Math.cos(declination) * Math.cos(hourAngle)) * 180) / Math.PI;
}

/** Wide areas without sea. Coarse on purpose: a place near a coast has sea. */
const INLAND: BBox[] = [
  [0.2, 43.9, 7.5, 49.2],
  [7.5, 45.8, 12, 53],
  [12, 47, 30, 53],
  [-7.5, 38, -1.5, 42.8]
];
const inland = (p: Place) => INLAND.some((b) => bboxContains(b, p.lon, p.lat));
const ground = (p: Place) => (inland(p) ? round(120 + 90 * seed(`${p.lat.toFixed(1)},${p.lon.toFixed(1)}`), 0) : 4);

/** Moon and sun tides from their places in the sky, with the range and the lag of Brest. */
function tide(p: Place, t: number): { level: number; stream: number } {
  const days = t / DAY - 10957.5;
  const moon = 218.316 + 13.176396 * days;
  const sun = 280.466 + 0.9856474 * days;
  const clock = ((t % DAY) / HOUR) * 15;
  const small = p.lat > 30 && p.lat < 46 && p.lon > -5 && p.lon < 36 ? 0.06 : 1;
  const wave = (shift: number) => 2.05 * Math.cos(rad(2 * (clock - moon + sun) - 138 + shift)) + 0.75 * Math.cos(rad(2 * clock - 178 + shift));
  return { level: small * wave(0), stream: small * 0.45 * wave(90) };
}

interface Variable {
  unit: string;
  decimals: number;
  /** In knots here, in the unit asked in the answer. */
  speed?: true;
  at: (p: Place, x: Hour, v: Voice) => number | null;
}

const WEATHER: Record<string, Variable> = {
  temperature_2m: { unit: '°C', decimals: 1, at: (p, { h }, v) => temperature(p, h, v) },
  dew_point_2m: { unit: '°C', decimals: 1, at: (p, { h }, v) => temperature(p, h, v) - 3 },
  precipitation: { unit: 'mm', decimals: 1, at: (p, { h }, v) => rainMm(p, h, v) },
  rain: { unit: 'mm', decimals: 1, at: (p, { h }, v) => rainMm(p, h, v) },
  showers: { unit: 'mm', decimals: 1, at: () => 0 },
  cloud_cover_low: { unit: '%', decimals: 0, at: (p, { h }, v) => cloud(p, h, v, 'low') },
  cloud_cover_mid: { unit: '%', decimals: 0, at: (p, { h }, v) => cloud(p, h, v, 'mid') },
  cloud_cover_high: { unit: '%', decimals: 0, at: (p, { h }, v) => cloud(p, h, v, 'high') },
  pressure_msl: { unit: 'hPa', decimals: 1, at: (p, { h }, v) => seaPressure(p, h, v) },
  surface_pressure: { unit: 'hPa', decimals: 1, at: (p, { h }, v) => seaPressure(p, h, v) - ground(p) / 8.3 },
  is_day: { unit: '', decimals: 0, at: (p, { t }) => (sunHeight(p, t) > -0.83 ? 1 : 0) },
  cape: { unit: 'J/kg', decimals: 0, at: (_, { h }) => Math.max(0, 180 * sin((h - 9) / 24)) },
  wind_speed_10m: { unit: '', decimals: 2, speed: true, at: (p, { h }, v) => windKn(p, h, v) },
  wind_gusts_10m: { unit: '', decimals: 2, speed: true, at: (p, { h }, v) => gustKn(p, h, v) },
  wind_direction_10m: { unit: '°', decimals: 0, at: (p, { h }, v) => windFrom(p, h, v) }
};

/** Metres above the sea of a pressure level in the standard atmosphere. */
const levelHeight = (hPa: number, sea: number) => (hPa >= 226 ? 44331 * (1 - (hPa / sea) ** 0.1903) : 11000 + 6342 * Math.log(226.3 / hPa));

/** `temperature_850hPa` and the like. */
function levelVariable(name: string): Variable | undefined {
  const m = /^(temperature|dew_point|wind_speed|wind_direction|geopotential_height)_(\d+)hPa$/.exec(name);
  if (!m) return undefined;
  const hPa = Number(m[2]);
  const z = (p: Place, h: number, v: Voice) => levelHeight(hPa, seaPressure(p, h, v));
  const above = (p: Place, h: number, v: Voice) => Math.max(0, z(p, h, v));
  const temp = (p: Place, h: number, v: Voice) => Math.max(-58, temperature(p, h, v) - 0.0063 * z(p, h, v));
  const values: Record<string, Variable> = {
    temperature: { unit: '°C', decimals: 1, at: (p, { h }, v) => temp(p, h, v) },
    dew_point: { unit: '°C', decimals: 1, at: (p, { h }, v) => temp(p, h, v) - 3 - above(p, h, v) / 900 },
    wind_speed: { unit: '', decimals: 2, speed: true, at: (p, { h }, v) => windKn(p, h, v) + 14 * Math.log1p(above(p, h, v) / 1500) },
    wind_direction: { unit: '°', decimals: 0, at: (p, { h }, v) => (windFrom(p, h, v) + Math.min(45, above(p, h, v) / 100)) % 360 },
    geopotential_height: { unit: 'm', decimals: 0, at: (p, { h }, v) => z(p, h, v) }
  };
  const variable = values[m[1]];
  return { ...variable, at: (p, x, v) => (v.name === 'ecmwf_ifs025' && ECMWF_GAPS.has(hPa) ? null : variable.at(p, x, v)) };
}

const SEA_VOICE: Voice = { name: 'sea', member: 0 };
const swell = (p: Place, h: number) => (p.lon > 0 ? 0.3 : 1) * (0.9 + 0.35 * sin(h / 90 + p.lat / 40));
const windSea = (p: Place, h: number) => 0.035 * windKn(p, h, SEA_VOICE);
const SEA: Record<string, Variable> = {
  wave_height: { unit: 'm', decimals: 2, at: (p, { h }) => Math.hypot(swell(p, h), windSea(p, h)) },
  wave_direction: { unit: '°', decimals: 0, at: (_, { h }) => 275 + 15 * sin(h / 100) },
  wave_period: { unit: 's', decimals: 2, at: (_, { h }) => 7.5 + 1.5 * sin(h / 85) },
  swell_wave_height: { unit: 'm', decimals: 2, at: (p, { h }) => swell(p, h) },
  swell_wave_period: { unit: 's', decimals: 2, at: (_, { h }) => 9.5 + 1.5 * sin(h / 85) },
  swell_wave_direction: { unit: '°', decimals: 0, at: (_, { h }) => 280 + 10 * sin(h / 100) },
  wind_wave_height: { unit: 'm', decimals: 2, at: (p, { h }) => windSea(p, h) },
  sea_surface_temperature: { unit: '°C', decimals: 1, at: (p, { h }) => 12.5 + (48 - p.lat) * 0.4 + 0.2 * sin(h / 24) },
  ocean_current_velocity: { unit: '', decimals: 2, speed: true, at: (p, { t }) => Math.abs(tide(p, t).stream) + 0.05 },
  ocean_current_direction: { unit: '°', decimals: 0, at: (p, { t }) => (tide(p, t).stream >= 0 ? 50 : 230) },
  sea_level_height_msl: { unit: 'm', decimals: 2, at: (p, { t }) => tide(p, t).level }
};
/** The ocean model stops days before the waves. */
const seaReach = (variable: string) => (/^(ocean_|sea_)/.test(variable) ? 240 : 384);

const EUROPE: BBox = [-25, 30, 45, 72];
const pollen = (grains: (h: number) => number): Variable => ({ unit: 'grains/m³', decimals: 1, at: (p, { h }) => (bboxContains(EUROPE, p.lon, p.lat) ? grains(h) : null) });
const AIR: Record<string, Variable> = {
  european_aqi: { unit: 'EAQI', decimals: 0, at: (_, { h }) => 34 + 9 * sin(h / 30) },
  pm2_5: { unit: 'μg/m³', decimals: 1, at: (_, { h }) => 9 + 4 * sin(h / 30) },
  pm10: { unit: 'μg/m³', decimals: 1, at: (_, { h }) => 16 + 6 * sin(h / 30) },
  ozone: { unit: 'μg/m³', decimals: 0, at: (_, { h }) => 62 + 14 * sin((h - 9) / 24) },
  nitrogen_dioxide: { unit: 'μg/m³', decimals: 1, at: (_, { h }) => 11 - 5 * sin((h - 9) / 24) },
  dust: { unit: 'μg/m³', decimals: 0, at: (_, { h }) => 3 + 2 * sin(h / 50) },
  uv_index: { unit: '', decimals: 2, at: (p, { t }) => Math.max(0, Math.sin(rad(sunHeight(p, t)))) * 7 },
  alder_pollen: pollen((h) => 6 + 5 * sin((h - 9) / 24)),
  birch_pollen: pollen(() => 0),
  grass_pollen: pollen(() => 0),
  olive_pollen: pollen(() => 0),
  ragweed_pollen: pollen(() => 0),
  mugwort_pollen: pollen(() => 0)
};
const AIR_REACH = 96;

/* ------------------------------------------------------------------ questions */

const SPEED_UNITS: Record<string, { label: string; perKn: number }> = {
  kmh: { label: 'km/h', perKn: 1.852 },
  ms: { label: 'm/s', perKn: 1852 / 3600 },
  kn: { label: 'kn', perKn: 1 },
  mph: { label: 'mp/h', perKn: 1.150779 }
};
const KNOWN = new Set(['latitude', 'longitude', 'hourly', 'models', 'forecast_days', 'past_days', 'forecast_hours', 'past_hours', 'start_date', 'end_date', 'timezone', 'timeformat', 'wind_speed_unit', 'cell_selection']);

/** The zone of a place, good enough for the coasts the tests go to. */
function zoneOf({ lat, lon }: Place): string {
  const within = (b: BBox) => bboxContains(b, lon, lat);
  if (within([-11, 51.4, -5.5, 55.4])) return 'Europe/Dublin';
  if (within([-11, 49.9, 1.8, 61])) return 'Europe/London';
  if (within([-10, 36.9, -7.4, 42])) return 'Europe/Lisbon';
  if (within([-10, 35.5, 0.2, 43.4])) return 'Europe/Madrid';
  if (within([-7, 41, 8.3, 51.5])) return 'Europe/Paris';
  if (within([8.3, 36, 18.6, 46.5])) return 'Europe/Rome';
  if (within([5.8, 46.5, 15.1, 55.1])) return 'Europe/Berlin';
  const n = Math.round(lon / 15);
  return n ? `Etc/GMT${n > 0 ? '-' : '+'}${Math.abs(n)}` : 'GMT';
}

/** Seconds a zone is ahead of UTC. */
function offsetOf(zone: string, t: number): number {
  const format = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const part = Object.fromEntries(format.formatToParts(t * 1000).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute) / 1000 - Math.floor(t / 60) * 60;
}

function whole(q: URLSearchParams, name: string): number | undefined {
  const raw = q.get(name);
  if (raw === null) return undefined;
  if (!/^\d+$/.test(raw)) throw new Unanswerable(`${name}=${raw} is not a whole number`);
  return Number(raw);
}

/** First and last hour asked, UTC seconds. */
function span(q: URLSearchParams, now: number, offset: number): [number, number] {
  const from = q.get('start_date');
  const to = q.get('end_date');
  if (from || to) {
    const [a, b] = [from, to].map((d) => Date.parse(`${d}T00:00:00Z`) / 1000);
    if (!(a <= b)) throw new Unanswerable(`dates ${from} to ${to}`);
    return [a - offset, b - offset + 23 * HOUR];
  }
  const days = whole(q, 'forecast_days') ?? 7;
  if (days > 16) throw new Unanswerable(`forecast_days=${days}: the service stops at 16`);
  const midnight = Math.floor((now + offset) / DAY) * DAY - offset;
  const hour = Math.floor(now / HOUR) * HOUR;
  const past = whole(q, 'past_hours');
  const next = whole(q, 'forecast_hours');
  const first = past === undefined ? midnight - (whole(q, 'past_days') ?? 0) * DAY : hour - past * HOUR;
  const last = next === undefined ? midnight + days * DAY - HOUR : hour + (next - 1) * HOUR;
  return [first, last];
}

function places(q: URLSearchParams): Place[] {
  const [lats, lons] = ['latitude', 'longitude'].map((n) => (q.get(n) ?? '').split(',').map((v) => (v === '' ? NaN : Number(v))));
  if (lats.length !== lons.length || [...lats, ...lons].some((v) => !Number.isFinite(v))) throw new Unanswerable('latitude and longitude do not make places');
  return lats.map((lat, i) => ({ lat, lon: lons[i] }));
}

const names = (q: URLSearchParams, name: string) => (q.get(name) ?? '').split(',').filter(Boolean);
const ok = (body: unknown, cost = 0): Answer => ({ status: 200, headers: cost ? { 'x-ratelimit-cost': String(cost) } : {}, body });
const NO_DATA: Answer = { status: 400, headers: {}, body: { error: true, reason: 'No data is available for this location' } };

/** One series of an answer: its name and its value at an hour, null when nobody can tell. */
interface Column {
  key: string;
  variable: Variable;
  at: (p: Place, x: Hour) => number | null;
}

function table(q: URLSearchParams, now: number, columns: Column[]): Answer {
  const speed = SPEED_UNITS[q.get('wind_speed_unit') ?? 'kmh'];
  if (!speed) throw new Unanswerable(`wind_speed_unit=${q.get('wind_speed_unit')}`);
  const format = q.get('timeformat') ?? 'iso8601';
  if (format !== 'unixtime' && format !== 'iso8601') throw new Unanswerable(`timeformat=${format}`);
  const asked = q.get('timezone') ?? 'GMT';
  const today = Math.floor(now / DAY) * DAY;
  let days = 0;
  const answers = places(q).map((p) => {
    const zone = asked === 'auto' ? zoneOf(p) : asked;
    const offset = offsetOf(zone, now);
    const [first, last] = span(q, now, offset);
    days = Math.max(days, (last - first + HOUR) / DAY);
    const time = Array.from({ length: Math.max(0, Math.round((last - first) / HOUR) + 1) }, (_, i) => first + i * HOUR);
    const hourly: Record<string, unknown[]> = { time: format === 'unixtime' ? time : time.map((t) => new Date((t + offset) * 1000).toISOString().slice(0, 16)) };
    for (const { key, variable, at } of columns) {
      hourly[key] = time.map((t) => {
        const v = at(p, { t, h: (t - today) / HOUR });
        return v === null ? null : round(variable.speed ? v * speed.perKn : v, variable.decimals);
      });
    }
    return {
      latitude: p.lat,
      longitude: p.lon,
      utc_offset_seconds: offset,
      timezone: zone,
      timezone_abbreviation: offset ? `GMT${offset > 0 ? '+' : '-'}${Math.abs(offset / HOUR)}` : 'GMT',
      elevation: ground(p),
      hourly_units: Object.fromEntries([['time', format], ...columns.map((c) => [c.key, c.variable.speed ? speed.label : c.variable.unit])]),
      hourly
    };
  });
  // The rule of the free service, members included since each is a column here
  const cost = answers.length * Math.max(1, columns.length / 10) * Math.max(1, days / 14);
  return ok(answers.length > 1 ? answers : answers[0], cost);
}

function variables(q: URLSearchParams, known: (name: string) => Variable | undefined): [string, Variable][] {
  const asked = names(q, 'hourly');
  if (!asked.length) throw new Unanswerable('no hourly variable asked');
  return asked.map((name) => {
    const v = known(name);
    if (!v) throw new Unanswerable(`hourly variable « ${name} »`);
    return [name, v];
  });
}

function forecast(q: URLSearchParams, now: number): Answer {
  const asked = names(q, 'models');
  const models = asked.length ? asked : ['best_match'];
  for (const m of models) if (!Object.hasOwn(BLENDS, m) && !Object.hasOwn(REACH, m)) throw new Unanswerable(`forecast model « ${m} »`);
  const vars = variables(q, (n) => WEATHER[n] ?? levelVariable(n));
  const at = places(q);
  if (at.length === 1 && !models.some((m) => (BLENDS[m] ?? [m]).some((x) => covers(x, at[0])))) return NO_DATA;
  return table(q, now, vars.flatMap(([name, variable]) => models.map((m): Column => ({
    key: models.length > 1 ? `${name}_${m}` : name,
    variable,
    at: (p, x) => {
      const who = speaker(m, p, x.t, now);
      return who === null || (name === 'wind_gusts_10m' && WITHOUT_GUSTS.has(who)) ? null : variable.at(p, x, { name: who, member: 0 });
    }
  }))));
}

/** The archive of forecasts: documented as the forecast on another host, for dates from 2022 on. */
function pastForecast(q: URLSearchParams, now: number): Answer {
  const from = q.get('start_date');
  if (!from || !q.get('end_date')) throw new Unanswerable('the archive of forecasts is asked by dates');
  if (from < '2022-01-01') return { status: 400, headers: {}, body: { error: true, reason: "Parameter 'start_date' is out of allowed range" } };
  return forecast(q, now);
}

const ENSEMBLE_VARIABLES = new Set(['temperature_2m', 'precipitation', 'wind_speed_10m', 'wind_gusts_10m', 'wind_direction_10m']);

function ensemble(q: URLSearchParams, now: number): Answer {
  const [model, ...more] = names(q, 'models');
  const e = ENSEMBLES[model];
  if (more.length || !e) throw new Unanswerable(`ensemble « ${q.get('models')} »`);
  const vars = variables(q, (n) => (ENSEMBLE_VARIABLES.has(n) ? WEATHER[n] : undefined));
  const area = e.region ?? WORLD;
  if (!places(q).every((p) => bboxContains(area, p.lon, p.lat))) return NO_DATA;
  const end = lastRun(now) + e.reach * HOUR;
  return table(q, now, vars.flatMap(([name, variable]) => Array.from({ length: e.members }, (_, member): Column => ({
    key: member ? `${name}_member${String(member).padStart(2, '0')}` : name,
    variable,
    at: (p, x) => (x.t > end || (name === 'wind_gusts_10m' && e.gusts === false) ? null : variable.at(p, x, { name: model, member }))
  }))));
}

function marine(q: URLSearchParams, now: number): Answer {
  if (q.has('models')) throw new Unanswerable('models of the marine service');
  const vars = variables(q, (n) => SEA[n]);
  const at = places(q);
  if (at.length === 1 && inland(at[0])) return NO_DATA;
  return table(q, now, vars.map(([key, variable]): Column => {
    const end = lastRun(now) + seaReach(key) * HOUR;
    return { key, variable, at: (p, x) => (inland(p) || x.t > end ? null : variable.at(p, x, SEA_VOICE)) };
  }));
}

function air(q: URLSearchParams, now: number): Answer {
  const end = lastRun(now) + AIR_REACH * HOUR;
  return table(q, now, variables(q, (n) => AIR[n]).map(([key, variable]): Column => ({ key, variable, at: (p, x) => (x.t > end ? null : variable.at(p, x, SEA_VOICE)) })));
}

/* ------------------------------------------------------------------ place names */

const saved = (file: string) => Object.entries(JSON.parse(readFileSync(resolve('tests/fixtures', file), 'utf8')) as Record<string, object[]>);
const FOUND = new Map([...saved('geocoding-harbours.json').map(([name, found]) => [`fr:${name.toLowerCase()}`, found] as const), ...saved('geocoding-e2e.json')]);

/** Real answers of the search service, saved once. */
function search(q: URLSearchParams): Answer {
  const key = `${q.get('language')}:${(q.get('name') ?? '').toLowerCase()}`;
  const found = FOUND.get(key);
  if (!found) throw new Unanswerable(`no saved search for « ${key} »: add the real answer to tests/fixtures/geocoding-e2e.json`);
  return ok(found.length ? { results: found.map((r, i) => ({ id: i + 1, ...r })) } : {});
}

/* ------------------------------------------------------------------ the service */

const SERVICES = new Map([
  ['api.open-meteo.com/v1/forecast', forecast],
  ['historical-forecast-api.open-meteo.com/v1/forecast', pastForecast],
  ['ensemble-api.open-meteo.com/v1/ensemble', ensemble],
  ['marine-api.open-meteo.com/v1/marine', marine],
  ['air-quality-api.open-meteo.com/v1/air-quality', air]
]);

/** The answer to a request, as of `nowMs`. Throws `Unanswerable` for what the service does not know. */
export function answer(address: string, nowMs: number): Answer {
  const url = new URL(address);
  const q = url.searchParams;
  const now = Math.floor(nowMs / 1000);
  const where = `${url.hostname}${url.pathname}`;
  if (where === 'geocoding-api.open-meteo.com/v1/search') return search(q);
  if (where === 'api.open-meteo.com/v1/elevation') return ok({ elevation: places(q).map(ground) });
  const domain = /^api\.open-meteo\.com\/data\/([^/]+)\/static\/meta\.json$/.exec(where)?.[1];
  if (domain && DOMAINS.has(domain)) return ok({ last_run_initialisation_time: lastRun(now), last_run_availability_time: lastRun(now) + 3.5 * HOUR });
  const service = SERVICES.get(where);
  if (!service) throw new Unanswerable(`no such service: ${where}`);
  for (const name of q.keys()) if (!KNOWN.has(name)) throw new Unanswerable(`parameter « ${name} »`);
  return service(q, now);
}
