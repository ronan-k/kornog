/**
 * The wind of a place from the weather files of the map, for when the point forecast is refused or
 * down: these files have no quota. One file per hour, so only a few hours are read: one every three
 * hours for a day, about 60 to 110 KB each, against 1.3 MB for one whole field of the map.
 */
import type { PointValue } from '../layers/point-read';
import { provides } from './availability';
import { getModel, modelCovers, REFERENCE_MODEL_BY_KIND, type ModelInfo } from './catalogue';
import { omFileUrl, type DomainRuns, type RunResolver, type Step } from './runs';

const HOUR = 3_600_000;
const EVERY = 3 * HOUR;
const SPAN = 24 * HOUR;
/** Files read at once: the map, which may be loading too, keeps the other connections. */
const AT_ONCE = 3;

export interface MapWindRow {
  /** Valid time and run, UTC ms. */
  time: number;
  run: number;
  state: 'waiting' | 'read' | 'missing';
  /** m/s; null when unknown. */
  speed: number | null;
  gust: number | null;
  /** Where the wind comes from, degrees. */
  direction: number | null;
}

export interface MapWind {
  model: ModelInfo;
  /** Whether the files of this model hold gusts. */
  gusts: boolean;
  rows: MapWindRow[];
}

export type ReadPoint = (domain: string, file: string, variables: readonly string[], lat: number, lon: number) => Promise<PointValue[]>;

export interface MapWindDeps {
  runs: Pick<RunResolver, 'resolve'>;
  read: ReadPoint;
  now?: () => number;
}

/** The hour in progress, then one every three hours for a day, as far as the run goes. */
export function pickSteps(steps: readonly Step[], now: number): Step[] {
  if (!steps.length || steps[steps.length - 1].time.getTime() < now) return [];
  const next = steps.findIndex((s) => s.time.getTime() > now);
  const first = next < 0 ? steps.length - 1 : Math.max(0, next - 1);
  const start = steps[first].time.getTime();
  const out: Step[] = [];
  for (const s of steps.slice(first)) {
    const t = s.time.getTime();
    if (t > start + SPAN) break;
    if (!out.length || t - out[out.length - 1].time.getTime() >= EVERY) out.push(s);
  }
  return out;
}

/** The model of the map where it reaches the place, then the reference one. */
export function candidates(chosen: string | undefined, place: { lat: number; lon: number }): ModelInfo[] {
  const ids = new Set([chosen, REFERENCE_MODEL_BY_KIND.atmosphere]);
  return [...ids].map((id) => (id ? getModel(id) : undefined)).filter((m): m is ModelInfo => m?.kind === 'atmosphere' && modelCovers(m, place.lon, place.lat));
}

/** The files of a model with both wind and gusts, else those with the wind alone. */
async function sourceOf(runs: MapWindDeps['runs'], model: ModelInfo): Promise<{ runs: DomainRuns; gusts: boolean } | null> {
  let windOnly: DomainRuns | null = null;
  for (const domain of model.domains) {
    const found = await runs.resolve(domain);
    if (!found || !provides(found.variables, 'wind_speed_10m')) continue;
    if (provides(found.variables, 'wind_gusts_10m')) return { runs: found, gusts: true };
    windOnly ??= found;
  }
  return windOnly && { runs: windOnly, gusts: false };
}

/**
 * Reads the wind of a place. `onChange` hears of the first hour, then of each one after it. Null
 * when no model gives anything here, or when `signal` ended the reading.
 */
export async function readMapWind({ runs, read, now = Date.now }: MapWindDeps, place: { lat: number; lon: number }, chosen: string | undefined, onChange: (wind: MapWind) => void, signal: AbortSignal): Promise<MapWind | null> {
  for (const model of candidates(chosen, place)) {
    const source = await sourceOf(runs, model);
    if (signal.aborted) return null;
    const steps = source ? pickSteps(source.runs.steps, now()) : [];
    if (!source || !steps.length) continue;
    const variables = source.gusts ? ['wind_speed_10m', 'wind_gusts_10m'] : ['wind_speed_10m'];
    const rows = steps.map((s): MapWindRow => ({ time: s.time.getTime(), run: s.run.getTime(), state: 'waiting', speed: null, gust: null, direction: null }));
    const wind: MapWind = { model, gusts: source.gusts, rows };
    const readRow = async (i: number): Promise<void> => {
      try {
        const [speed, gust] = await read(source.runs.domain, omFileUrl(source.runs.domain, steps[i].run, steps[i].time), variables, place.lat, place.lon);
        rows[i] = { ...rows[i], state: speed.value === null ? 'missing' : 'read', speed: speed.value, gust: gust?.value ?? null, direction: speed.value === null ? null : speed.direction };
      } catch {
        rows[i] = { ...rows[i], state: 'missing' };
      }
    };
    // The first hour tells whether this model has anything here
    await readRow(0);
    if (signal.aborted) return null;
    if (rows[0].state === 'missing') continue;
    onChange(wind);
    let next = 1;
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        while (next < rows.length && !signal.aborted) {
          await readRow(next++);
          if (!signal.aborted) onChange(wind);
        }
      })
    );
    return signal.aborted ? null : wind;
  }
  return null;
}
