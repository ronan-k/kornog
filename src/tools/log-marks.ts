/** Events kept with the logbook (a man overboard: where, when, until when), and their GPX waypoints. */
import { L, LOCALE } from '../i18n';
import { safeStorage, type KeyValueStorage } from '../state/storage';
import { ageText, formatDm, lateBy, sinceText } from './mob';

export const MARKS_KEY = 'kornog.logbook.marks.v1';
const MAX_MARKS = 50;

export interface LogMark {
  kind: 'mob';
  /** When it happened, ms: also what tells two marks apart. */
  atMs: number;
  endedAt: number | null;
  lat: number | null;
  lon: number | null;
  /** The position was not read at that moment. */
  stale: boolean;
  /** When the position was read, ms. */
  fixMs?: number | null;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function readMarks(storage: KeyValueStorage | undefined = safeStorage()): LogMark[] {
  try {
    const v: unknown = JSON.parse(storage?.getItem(MARKS_KEY) || '[]');
    if (!Array.isArray(v)) return [];
    return (v as LogMark[]).filter((m) => m && num(m.atMs)).map((m) => ({ kind: 'mob', atMs: m.atMs, endedAt: num(m.endedAt) ? m.endedAt : null, lat: num(m.lat) ? m.lat : null, lon: num(m.lon) ? m.lon : null, stale: m.stale === true, fixMs: num(m.fixMs) ? m.fixMs : null }));
  } catch {
    return [];
  }
}

function write(marks: LogMark[], storage: KeyValueStorage | undefined): void {
  try {
    storage?.setItem(MARKS_KEY, JSON.stringify(marks.slice(-MAX_MARKS)));
  } catch {
    // storage full or blocked: the event is on screen, the logbook does not keep it
  }
}

/** Adds the event, or replaces the one of the same moment. */
export function putMark(m: LogMark, storage: KeyValueStorage | undefined = safeStorage()): void {
  write([...readMarks(storage).filter((x) => x.atMs !== m.atMs), m].sort((a, b) => a.atMs - b.atMs), storage);
}

export const clearMarks = (storage: KeyValueStorage | undefined = safeStorage()): void => write([], storage);

const when = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** « position du bateau 12 min après », when it was read long after the fall. */
const boatAfter = (m: LogMark) => {
  const late = lateBy(m.atMs, m.fixMs);
  return late ? L(`position du bateau ${ageText(late)} après`, `position of the boat ${ageText(late)} later`) : '';
};

/** « 23 déc., 15:00 : homme à la mer, 48° 21,60′ N 004° 36,00′ O, terminé après 12:40 » */
export function markLine(m: LogMark): string {
  const p = m.lat !== null && m.lon !== null ? formatDm(m.lat, m.lon) : null;
  const where = p ? `${boatAfter(m) ? `${boatAfter(m)} ` : m.stale ? L('position approchée ', 'approximate position ') : ''}${p.lat} ${p.lon}` : L('position inconnue', 'position unknown');
  const end = m.endedAt === null ? L('en cours', 'under way') : L(`terminé après ${sinceText(m.endedAt - m.atMs)}`, `ended after ${sinceText(m.endedAt - m.atMs)}`);
  return L(`${when.format(m.atMs)} : homme à la mer, ${where}, ${end}`, `${when.format(m.atMs)}: man overboard, ${where}, ${end}`);
}

/** GPX waypoints; an event without a position has none. */
export function markWaypoints(marks: LogMark[]): string {
  return marks
    .filter((m) => m.lat !== null && m.lon !== null)
    .map((m) => `\n  <wpt lat="${m.lat!.toFixed(6)}" lon="${m.lon!.toFixed(6)}"><time>${new Date(m.atMs).toISOString()}</time><name>${L('Homme à la mer', 'Man overboard')}${boatAfter(m) ? `${L(' : ', ': ')}${boatAfter(m)}` : ''}</name></wpt>`)
    .join('');
}
