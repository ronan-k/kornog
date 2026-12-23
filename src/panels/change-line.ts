/**
 * « Depuis hier 21 h : rafales 18 → 26 nd »: the one line that says what moved in the forecast of
 * the home port or of a favourite since it was last looked at. Its room is held from the first
 * drawing, so that nothing moves when the answer comes; where nothing true can be said it is empty.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { baseFor, GUST_STEP, WAVE_STEP, WIND_STEP, changeLine, compareForecasts, comparisonSentence, loadSnapshots, saveDue, saveSnapshot, sinceLabel, snapshotFrom, type ForecastComparison, type ForecastSnapshot } from '../data/forecast-changes';
import { formatValue } from '../data/units';
import { safeStorage, type KeyValueStorage } from '../state/storage';
import { h } from '../ui/dom';
import { segmentAt, WAVE_MODEL, type Sources } from './sources';

interface Place {
  lat: number;
  lon: number;
}
type Response = Parameters<typeof snapshotFrom>[1];

/** Out of sight this long, coming back is a new visit. */
const AWAY_MS = 30 * 60_000;
/** An app left on screen: the next day is a new visit too. */
const LONGEST_VISIT_S = 12 * 3600;
const NO_MODEL = '?';

/** What is on screen, with the model and the run of each hour; null when the models are not known. */
export function seenSnapshot(place: Place, forecast: Response, sea: Response | null, sources: Sources | null, fetchedAt: number): ForecastSnapshot | null {
  if (!sources?.segments.length) return null;
  const s = snapshotFrom(place, forecast, sea, { seenAt: Math.floor(fetchedAt / 1000), model: NO_MODEL, run: null, waveModel: WAVE_MODEL.label, waveRun: sources.runs[WAVE_MODEL.label] ?? null });
  const hours = s.hours.map((x) => {
    const label = segmentAt(sources.segments, x.t)?.label;
    return label ? { ...x, model: label, run: sources.runs[label] ?? null } : { ...x, wind: null, gust: null, dir: null };
  });
  return { ...s, hours };
}

/** The forecasts kept on the device, and the one this visit is compared with. */
export class ChangeMemory {
  private visit = new Map<string, { base: ForecastSnapshot; at: number }>();
  private hiddenAt: number | null = null;

  constructor(private storage: KeyValueStorage | undefined = safeStorage()) {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.hiddenAt = Date.now();
      else if (this.hiddenAt !== null && Date.now() - this.hiddenAt > AWAY_MS) this.newVisit();
    });
  }

  newVisit(): void {
    this.visit.clear();
  }

  /** What a forecast fetched at `at` (unix seconds) would be compared with. */
  base(place: Place, at = Date.now() / 1000): ForecastSnapshot | null {
    const held = this.visit.get(this.key(place));
    if (held && Date.now() / 1000 - held.at < LONGEST_VISIT_S) return held.base;
    const base = baseFor(this.kept(place), at);
    return base?.hours.some((x) => x.t > at) ? base : null;
  }

  /** The models cost a request: only with something to compare, or a forecast to keep. */
  wanted(place: Place): boolean {
    const last = this.kept(place)[0];
    return !last || !!this.base(place);
  }

  /** The comparison, null when there is nothing to compare with; then `next` is kept if it is due. */
  compare(next: ForecastSnapshot): ForecastComparison | null {
    const base = this.base(next, next.seenAt);
    if (base) this.visit.set(this.key(next), { base, at: this.visit.get(this.key(next))?.base === base ? this.visit.get(this.key(next))!.at : Date.now() / 1000 });
    const out = base && compareForecasts(base, next, { now: Date.now() / 1000 });
    this.keep(next);
    return out;
  }

  keep(next: ForecastSnapshot): void {
    if (saveDue(this.kept(next), next)) saveSnapshot(next, this.storage);
  }

  private kept(place: Place): ForecastSnapshot[] {
    return loadSnapshots(place.lat, place.lon, this.storage);
  }
  private key(p: Place): string {
    return `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;
  }
}

let shared: ChangeMemory | null = null;
/** One memory for the home card and the place panel. */
export const changeMemory = (): ChangeMemory => (shared ??= new ChangeMemory());

export interface ChangeLine {
  el: HTMLElement;
  /** A forecast is being loaded: holds the room if there is something to compare it with. */
  begin(zone: string): void;
  /** The forecast is there; null when it cannot be compared (copy, unknown models, failure). */
  settle(next: ForecastSnapshot | null, zone: string): void;
  /** Units changed, or the line has just been put in the page. */
  refresh(): void;
  /** Every change in full, with what is not told; null when nothing was compared. */
  detail(): string | null;
}

export function createChangeLine(ctx: Pick<AppContext, 'settings'>, place: Place, memory: ChangeMemory = changeMemory()): ChangeLine {
  // Two layers in one cell: a sentence of the usual length, unseen, keeps the height of the other
  const room = h('span.changes__room', { 'aria-hidden': 'true' });
  const text = h('span.changes__text');
  const el = h('p.changes', { hidden: true }, room, text);
  let zone = 'UTC';
  let comparison: ForecastComparison | null = null;
  const units = () => ctx.settings.get().units;
  const now = () => Date.now() / 1000;

  const refresh = () => {
    if (el.hidden || !comparison) return;
    for (const max of [2, 1]) {
      text.textContent = changeLine(comparison, { units: units(), zone, now: now() }, max) ?? '';
      if (text.offsetHeight <= room.offsetHeight) break;
    }
  };
  return {
    el,
    begin: (tz) => {
      zone = tz;
      const base = memory.base(place);
      if (!base) return;
      // Loaded again under the reader's eyes: the line there stays until the new one
      if (!el.hidden && text.textContent) return;
      const since = sinceLabel(base.seenAt, now(), tz);
      el.hidden = false;
      room.textContent = L(`Depuis ${since} : rafales 18\u00a0→\u00a026\u00a0nd samedi vers 15\u00a0h, vent 12\u00a0→\u00a018\u00a0nd samedi vers 15\u00a0h.`, `Since ${since}: gusts 18\u00a0→\u00a026\u00a0kn Saturday around 15:00, wind 12\u00a0→\u00a018\u00a0kn Saturday around 15:00.`);
      text.textContent = L(`Comparaison avec la prévision vue ${since}…`, `Comparing with the forecast seen ${since}…`);
      text.classList.add('is-waiting');
    },
    settle: (next, tz) => {
      zone = tz;
      comparison = next && memory.compare(next);
      text.classList.remove('is-waiting');
      if (el.hidden) return;
      if (comparison) refresh();
      else text.textContent = '';
    },
    refresh,
    detail: () => {
      if (el.hidden || !comparison || !changeLine(comparison, { units: units(), zone, now: now() })) return null;
      const u = units();
      const step = (v: number) => formatValue(v, 'speed', u);
      return `${comparisonSentence(comparison, { units: u, zone })} ${L(`Kornog ne signale pas un écart de moins de ${step(WIND_STEP)} de vent, ${step(GUST_STEP)} de rafales ou ${formatValue(WAVE_STEP, 'waveHeight', u)} de mer.`, `Kornog does not report a difference of less than ${step(WIND_STEP)} of wind, ${step(GUST_STEP)} of gusts or ${formatValue(WAVE_STEP, 'waveHeight', u)} of sea.`)}`;
    }
  };
}
