/**
 * Start countdown. The only state is the time of the gun: everything else is read from the clock,
 * so a page that slept, or a timer the browser slowed down, is right again at the next look.
 */
export type SequenceId = '5410' | '3210' | 'free';

export interface RaceTimer {
  sequence: SequenceId;
  /** Length of the free sequence, minutes. */
  freeMin: number;
  /** Time of the starting signal, ms since epoch; null when not started. */
  gunAt: number | null;
}

export type SignalKind = 'signal' | 'long' | 'gun' | 'tick';
export interface Signal {
  /** Seconds before the gun. */
  atS: number;
  kind: SignalKind;
}

/** Older than this, an official signal is not sounded any more: late, it would mislead. */
const LATE_SIGNAL_MS = 2000;
const LATE_TICK_MS = 400;
/** Helper beeps between the official signals. */
const TICKS = [30, 20, 10, 5, 4, 3, 2, 1];

export const sequenceMinutes = (id: SequenceId, freeMin: number): number => (id === '5410' ? 5 : id === '3210' ? 3 : freeMin);

/** Official signals, seconds before the gun: 5-4-1-0 is rule 26 (long sound at one minute). */
export function officialSignals(t: Pick<RaceTimer, 'sequence' | 'freeMin'>): Signal[] {
  if (t.sequence === '5410')
    return [
      { atS: 300, kind: 'signal' },
      { atS: 240, kind: 'signal' },
      { atS: 60, kind: 'long' },
      { atS: 0, kind: 'gun' }
    ];
  const n = sequenceMinutes(t.sequence, t.freeMin);
  return Array.from({ length: n + 1 }, (_, i): Signal => ({ atS: (n - i) * 60, kind: i === n ? 'gun' : 'signal' }));
}

export const idleTimer = (sequence: SequenceId, freeMin: number): RaceTimer => ({ sequence, freeMin, gunAt: null });

/** Started at the warning signal (the first of the sequence). */
export const startTimer = (sequence: SequenceId, freeMin: number, now: number): RaceTimer => ({ sequence, freeMin, gunAt: now + sequenceMinutes(sequence, freeMin) * 60_000 });

/** ms to the gun, negative after it; null when not started. */
export const remainingMs = (t: RaceTimer, now: number): number | null => (t.gunAt === null ? null : t.gunAt - now);
/** ms since the gun; null before it. */
export const elapsedMs = (t: RaceTimer, now: number): number | null => (t.gunAt === null || now < t.gunAt ? null : now - t.gunAt);

/** The whole minute a sync would set now; null when there is no countdown to sync. */
export function syncTarget(t: RaceTimer, now: number): number | null {
  const r = remainingMs(t, now);
  return r === null || r <= 0 ? null : Math.round(r / 60_000);
}

export function syncTimer(t: RaceTimer, now: number): RaceTimer {
  const m = syncTarget(t, now);
  return m === null ? t : { ...t, gunAt: now + m * 60_000 };
}

/** One minute more or less; unchanged when that would put the gun in the past. */
export function addMinutes(t: RaceTimer, minutes: number, now: number): RaceTimer {
  const r = remainingMs(t, now);
  if (r === null || r <= 0 || r + minutes * 60_000 <= 0) return t;
  return { ...t, gunAt: t.gunAt! + minutes * 60_000 };
}

/** Signals whose time falls in (prev, now], leaving out those too old to be of use. */
export function dueSignals(t: RaceTimer, prev: number, now: number): Signal[] {
  if (t.gunAt === null) return [];
  const gun = t.gunAt;
  const official = officialSignals(t);
  const ticks = TICKS.filter((s) => !official.some((o) => o.atS === s)).map((atS): Signal => ({ atS, kind: 'tick' }));
  return [...official, ...ticks]
    .filter((s) => {
      const at = gun - s.atS * 1000;
      return at > prev && at <= now && now - at <= (s.kind === 'tick' ? LATE_TICK_MS : LATE_SIGNAL_MS);
    })
    .sort((a, b) => b.atS - a.atS);
}

export function nextOfficial(t: RaceTimer, now: number): (Signal & { inS: number }) | null {
  const r = remainingMs(t, now);
  if (r === null || r <= 0) return null;
  const next = officialSignals(t).find((s) => s.atS * 1000 < r);
  return next ? { ...next, inS: Math.ceil((r - next.atS * 1000) / 1000) } : null;
}

/** « 4:59 » before the gun (rounded up, so 0:00 is the gun itself), « +0:12 » after it. */
export function formatClock(ms: number): string {
  const after = ms < 0;
  const s = after ? Math.floor(-ms / 1000) : Math.ceil(ms / 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  return `${after ? '+' : ''}${hh ? `${hh}:${p(mm)}` : mm}:${p(s % 60)}`;
}
