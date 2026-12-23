/**
 * What is kept of the recorded sails for the measured speeds: steady stretches, without the track.
 * The wind and the stream of their hours are read once from Open-Meteo, for a place rounded to the
 * tenth of a degree, which is then forgotten. The logbook may be emptied: what was measured stays.
 */
import { API, buildUrl, estimateCost, type PointClient } from '../data/point-client';
import { narrowsNear, streamAt } from '../data/streams';
import { KN_PER_MS } from '../data/units';
import { bySail, type LivedSample } from './lived';
import { steadyStretches, type Stretch } from './lived-track';
import { haversine } from './geo';
import { Logbook } from './logbook';
import { defaultPrefs, loadPolarPrefs } from './polars';
import { currentSeriesFromBlock } from './routing/current';
import { seriesFromBlock, windFromSeries, type HourlyBlockLike, type HourlySeries } from './routing/wind';
import { parseStoredObject, type KeyValueStorage } from '../state/storage';

export const LIVED_KEY = 'kornog.lived.v1';
/** About 250 hours of steady sailing. */
const MAX_SAMPLES = 3000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Open-Meteo answers for 92 past days; a margin for the change of day. */
const REMEMBERED_MS = 90 * DAY;
/** Sails read at one opening: the others wait for the next one. */
const MAX_SAILS = 10;
/** The atlas gives the strongest place of a narrows: it holds this close to it. */
const CHANNEL_KM = 2;
/** Around it, up to half the reach of the narrows, the ocean model sees a fraction of the stream… */
const EDGE = 0.5;
/** …which only matters while it runs. */
const SLACK_KN = 1;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const pair = (v: unknown, b: 'from' | 'to') => v === undefined || v === null || (finite((v as { kn: unknown }).kn) && finite((v as Record<string, unknown>)[b]));

function isSample(v: unknown): v is LivedSample {
  const s = v as LivedSample | null;
  return !!s && [s.t, s.s, s.kn, s.cog].every(finite) && (s.boat === null || typeof s.boat === 'string') && pair(s.wind, 'from') && pair(s.current, 'to') && (s.near === undefined || (Array.isArray(s.near) && s.near.length === 2 && s.near.every(finite)));
}

function load(storage: KeyValueStorage | undefined): { since: number; samples: LivedSample[] } {
  let raw: string | null | undefined;
  try {
    raw = storage?.getItem(LIVED_KEY);
  } catch {
    raw = null;
  }
  const o = parseStoredObject(raw);
  return { since: finite(o.since) ? o.since : 0, samples: Array.isArray(o.samples) ? o.samples.filter(isSample) : [] };
}

function save(storage: KeyValueStorage | undefined, since: number, samples: LivedSample[]): void {
  try {
    storage?.setItem(LIVED_KEY, JSON.stringify({ since, samples: samples.slice(-MAX_SAMPLES) }));
  } catch {
    // storage full or blocked: measured again next time from the logbook
  }
}

export const storedSamples = (storage: KeyValueStorage | undefined): LivedSample[] => load(storage).samples;

/** The stream of a narrows at this place; undefined where the ocean model is to be asked; 'unsure' where nothing tells it well enough. */
function narrowsStream(s: Stretch): LivedSample['current'] | 'unsure' {
  const n = narrowsNear(s.lat, s.lon);
  const km = n ? haversine(s, n) : Infinity;
  if (!n || km > n.reachKm * EDGE) return undefined;
  const a = streamAt(n, s.t / 1000);
  if (!a) return 'unsure';
  const kn = a.speed * KN_PER_MS;
  if (km <= CHANNEL_KM) return { kn, to: a.to };
  return kn < SLACK_KN ? undefined : 'unsure';
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/** Reads the logbook again and keeps its steady stretches; those already known keep their boat, wind and stream. */
export function harvest(storage: KeyValueStorage | undefined): void {
  const { since, samples } = load(storage);
  const points = new Logbook(storage).points.filter((p) => p.t > since);
  if (points.length < 2) return;
  const known = new Map(samples.map((s) => [s.t, s]));
  const { profile } = loadPolarPrefs(storage);
  // The boat of the first opening is nobody's choice: such a sail counts for whichever boat is chosen
  const boat = profile === defaultPrefs().profile ? null : profile;
  const fresh = steadyStretches(points).flatMap((s): LivedSample[] => {
    const old = known.get(s.t);
    if (old) return [old];
    const current = narrowsStream(s);
    if (current === 'unsure') return [];
    return [{ t: s.t, s: s.s, kn: round(s.kn, 2), cog: round(s.cog, 1), boat, ...(current ? { current } : {}), near: [round(s.lat, 1), round(s.lon, 1)] }];
  });
  const [from, to] = [points[0].t, points[points.length - 1].t];
  save(storage, since, [...samples.filter((s) => s.t < from || s.t > to), ...fresh].sort((a, b) => a.t - b.t));
}

/** Forgets every sail up to now; the track of the logbook is not touched. */
export function resetLived(storage: KeyValueStorage | undefined, now: number): void {
  save(storage, now, []);
}

const waiting = (s: LivedSample) => s.wind === undefined || s.current === undefined;

/** Sails whose wind or stream is still to be read. */
export const toRead = (storage: KeyValueStorage | undefined, now: number): number => bySail(storedSamples(storage).filter((s) => waiting(s) && now - s.t < REMEMBERED_MS)).length;

type Answer = { hourly?: HourlyBlockLike & Parameters<typeof currentSeriesFromBlock>[0] };
type Found = Pick<LivedSample, 'wind' | 'current'>;

/** The wind and the stream of one sail; what could not be had is left out. */
async function readSail(client: PointClient, sail: LivedSample[]): Promise<{ found: Map<number, Found>; whole: boolean }> {
  const places = [...new Map(sail.filter((s) => s.near).map((s) => [s.near!.join(), s.near!])).values()];
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const span = { latitude: places.map((p) => p[0].toFixed(1)), longitude: places.map((p) => p[1].toFixed(1)), wind_speed_unit: 'kn', timeformat: 'unixtime', start_date: day(sail[0].t), end_date: day(sail[sail.length - 1].t + HOUR) };
  const days = Math.round((Date.parse(span.end_date) - Date.parse(span.start_date)) / DAY) + 1;
  const ask = async (base: string, hourly: string[], more = {}): Promise<Answer[] | null> => {
    try {
      const { data } = await client.get<Answer | Answer[]>(buildUrl(base, { ...span, hourly, ...more }), { cost: estimateCost({ locations: places.length, variables: hourly.length, days }) });
      const list = Array.isArray(data) ? data : [data];
      return list.length === places.length ? list : null;
    } catch {
      return null;
    }
  };
  // On the coast the nearest cell is often on land, where the wind is weaker
  const [winds, streams] = await Promise.all([ask(API.forecast, ['wind_speed_10m', 'wind_direction_10m'], { cell_selection: 'sea' }), sail.some((s) => s.current === undefined) ? ask(API.marine, ['ocean_current_velocity', 'ocean_current_direction']) : null]);
  const windSeries = winds?.map((a) => seriesFromBlock(a.hourly, 1));
  const streamSeries = streams?.map((a): HourlySeries | undefined => {
    const c = currentSeriesFromBlock(a.hourly);
    return c && { timesMs: c.timesMs, speedKn: c.speedKn, dir: c.to };
  });
  const found = new Map<number, Found>();
  for (const s of sail) {
    const i = places.findIndex((p) => p.join() === s.near?.join());
    const f: Found = { wind: s.wind, current: s.current };
    if (s.wind === undefined && windSeries) {
      const w = windSeries[i] && windFromSeries(windSeries[i]!, s.t);
      f.wind = w ? { kn: round(w.twsKn, 1), from: Math.round(w.twd) } : null;
    }
    if (s.current === undefined && streamSeries) {
      // A vector with its direction, like the wind: interpolated the same way
      const c = streamSeries[i] && windFromSeries(streamSeries[i]!, s.t);
      f.current = c ? { kn: round(c.twsKn, 2), to: Math.round(c.twd) } : null;
    }
    found.set(s.t, f);
  }
  return { found, whole: !!winds && (!!streams || sail.every((s) => s.current !== undefined)) };
}

function settle(s: LivedSample, f: Found): LivedSample {
  const { near, wind: _w, current: _c, ...rest } = s;
  const next = { ...rest, ...(f.wind !== undefined ? { wind: f.wind } : {}), ...(f.current !== undefined ? { current: f.current } : {}) };
  return waiting(next) && near ? { ...next, near } : next;
}

/** Reads the past wind and stream still missing; false when some could not be read this time. */
export async function readPast(client: PointClient, storage: KeyValueStorage | undefined, now: number): Promise<boolean> {
  const put = (change: (s: LivedSample) => LivedSample) => {
    const { since, samples } = load(storage);
    save(storage, since, samples.map(change));
  };
  if (storedSamples(storage).some((s) => waiting(s) && now - s.t >= REMEMBERED_MS)) put((s) => (waiting(s) && now - s.t >= REMEMBERED_MS ? settle(s, { wind: s.wind ?? null, current: s.current ?? null }) : s));
  for (const sail of bySail(storedSamples(storage).filter(waiting)).slice(-MAX_SAILS).reverse()) {
    const { found, whole } = await readSail(client, sail);
    put((s) => (found.has(s.t) ? settle(s, found.get(s.t)!) : s));
    if (!whole) return false;
  }
  return true;
}
