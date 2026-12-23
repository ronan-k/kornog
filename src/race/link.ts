/**
 * A course in a link. All of it is in the part after « # », which browsers never send to a server.
 * Packed in bytes and checked, so that it stays short enough for a QR code and a link cut by a
 * message app is refused instead of read wrong. What comes in is not trusted: every length and
 * every value has its limits, and nothing here throws.
 */
import { L } from '../i18n';
import type { LatLon } from '../tools/geo';
import { hasTwoEnds, newMark, type CourseMark, type MarkKind } from './course';
import type { SequenceId } from './timer';

export interface SharedCourse {
  name: string;
  notes: string;
  sequence: SequenceId;
  /** Start announced, ms (to the minute); null when none is. */
  startAt: number | null;
  line: { pin: LatLon; committee: LatLon } | null;
  marks: CourseMark[];
  /** When its author made this version, ms (to the minute). */
  writtenAt: number;
  /** 1 for the first version sent, one more after each change. */
  rev: number;
}

export type DecodedCourse = { ok: true; course: SharedCourse } | { ok: false; error: string };

/** Characters: a course with thirty marks and full notes takes about a thousand. */
export const MAX_CODE = 2000;
export const MAX_NAME = 40;
export const MAX_NOTES = 280;
const MAX_MARKS = 30;
const FORMAT = 1;
const KEY = 'regate';
/** Times are minutes from here: three bytes instead of six. */
const EPOCH = Date.UTC(2026, 0, 1);
const MINUTE = 60_000;
/** Nobody announces a start later than this after the epoch. */
const MAX_MINUTES = 60 * 24 * 366 * 40;
/** Places to the hundred-thousandth of a degree, about a metre. */
const SCALE = 1e5;
const TURN = 360 * SCALE;

const KINDS: MarkKind[] = ['windward', 'leeward', 'gate', 'reach', 'waypoint', 'finish'];
const SEQUENCES: SequenceId[] = ['5410', '3210', 'free'];

/** Control characters, and those that turn the direction of writing around: they could disguise a text. */
const clean = (s: string, max: number): string =>
  Array.from(s.replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, ''))
    .slice(0, max)
    .join('')
    .slice(0, max)
    .trim();

/** CRC-16/CCITT. */
function checksum(bytes: ArrayLike<number>, length: number): number {
  let c = 0xffff;
  for (let i = 0; i < length; i++) {
    c ^= bytes[i] << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

/** Shortest way around the globe between two longitudes, in units of the scale. */
const turn = (d: number): number => ((((d + TURN / 2) % TURN) + TURN) % TURN) - TURN / 2;

export function encodeCourse(c: SharedCourse): string {
  const out: number[] = [];
  const uint = (v: number) => {
    let x = Math.max(0, Math.round(v));
    while (x >= 128) {
      out.push((x % 128) + 128);
      x = Math.floor(x / 128);
    }
    out.push(x);
  };
  const int = (v: number) => uint(v < 0 ? -2 * v - 1 : 2 * v);
  const text = (s: string) => {
    const b = new TextEncoder().encode(s);
    uint(b.length);
    out.push(...b);
  };
  let last = { lat: 0, lon: 0 };
  // Marks are close to each other: each place is written from the one before
  const place = (p: LatLon) => {
    const now = { lat: Math.round(p.lat * SCALE), lon: Math.round(p.lon * SCALE) };
    int(now.lat - last.lat);
    int(turn(now.lon - last.lon));
    last = now;
  };
  out.push(FORMAT, SEQUENCES.indexOf(c.sequence) + (c.startAt === null ? 0 : 4) + (c.line ? 8 : 0));
  uint(c.rev);
  uint((c.writtenAt - EPOCH) / MINUTE);
  if (c.startAt !== null) uint((c.startAt - EPOCH) / MINUTE);
  if (c.line) {
    place(c.line.pin);
    place(c.line.committee);
  }
  uint(c.marks.length);
  for (const m of c.marks) {
    out.push(KINDS.indexOf(m.kind) + (m.side === 'starboard' ? 8 : 0) + (m.at ? 16 : 0) + (m.at2 ? 32 : 0));
    if (m.at) place(m.at);
    if (m.at2) place(m.at2);
  }
  text(clean(c.name, MAX_NAME));
  text(clean(c.notes, MAX_NOTES));
  const sum = checksum(out, out.length);
  out.push(sum >> 8, sum & 255);
  return btoa(String.fromCharCode(...out)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

class Refused extends Error {}

function read(bytes: Uint8Array): SharedCourse {
  let i = 0;
  const end = bytes.length - 2;
  const byte = (): number => {
    if (i >= end) throw new Refused();
    return bytes[i++];
  };
  const uint = (max: number): number => {
    let v = 0;
    let unit = 1;
    for (let k = 0; k < 5; k++) {
      const b = byte();
      v += (b % 128) * unit;
      if (b < 128) {
        if (v > max) throw new Refused();
        return v;
      }
      unit *= 128;
    }
    throw new Refused();
  };
  const int = (max: number): number => {
    const v = uint(2 * max + 1);
    return v % 2 ? -(v + 1) / 2 : v / 2;
  };
  const text = (max: number): string => {
    // Four bytes at most for a character
    const length = uint(max * 4);
    if (i + length > end) throw new Refused();
    const s = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(i, i + length));
    i += length;
    return clean(s, max);
  };
  const last = { lat: 0, lon: 0 };
  const place = (): LatLon => {
    last.lat += int(180 * SCALE);
    last.lon = turn(last.lon + int(180 * SCALE));
    if (Math.abs(last.lat) > 90 * SCALE) throw new Refused();
    return { lat: last.lat / SCALE, lon: last.lon / SCALE };
  };
  byte();
  const head = byte();
  const sequence = SEQUENCES[head & 3];
  if (!sequence || head > 15) throw new Refused();
  const rev = uint(10_000);
  const writtenAt = EPOCH + uint(MAX_MINUTES) * MINUTE;
  const startAt = head & 4 ? EPOCH + uint(MAX_MINUTES) * MINUTE : null;
  const line = head & 8 ? { pin: place(), committee: place() } : null;
  const count = uint(MAX_MARKS);
  if (count === 0) throw new Refused();
  const marks = Array.from({ length: count }, (): CourseMark => {
    const b = byte();
    const kind = KINDS[b & 7];
    if (!kind || b > 63) throw new Refused();
    const at = b & 16 ? place() : null;
    const at2 = b & 32 ? place() : null;
    if (at2 && !hasTwoEnds(kind)) throw new Refused();
    return { ...newMark(kind, at, hasTwoEnds(kind) ? at2 : undefined), side: b & 8 ? 'starboard' : 'port' };
  });
  const name = text(MAX_NAME);
  const notes = text(MAX_NOTES);
  if (i !== end) throw new Refused();
  return { name, notes, sequence, startAt, line, marks, writtenAt, rev };
}

export function decodeCourse(code: string): DecodedCourse {
  const damaged: DecodedCourse = { ok: false, error: L('Ce lien de parcours est incomplet ou abîmé. Demandez qu’on vous le renvoie, ou lisez le QR code.', 'This course link is incomplete or damaged. Ask for it again, or scan the QR code.') };
  if (code.length > MAX_CODE || !/^[\w-]+$/.test(code)) return damaged;
  try {
    const bytes = Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    if (bytes.length < 4) return damaged;
    if (bytes[0] > FORMAT && bytes[0] < 16) return { ok: false, error: L('Ce lien vient d’une version plus récente de Kornog : rechargez la page, puis rouvrez-le.', 'This link comes from a newer version of Kornog: reload the page, then open it again.') };
    const n = bytes.length - 2;
    if (bytes[0] !== FORMAT || checksum(bytes, n) !== bytes[n] * 256 + bytes[n + 1]) return damaged;
    return { ok: true, course: read(bytes) };
  } catch {
    return damaged;
  }
}

/** The page's own address with the course and nothing else: no place looked at, no setting. */
export function courseUrl(code: string, page: string): string {
  const u = new URL(page);
  u.search = '';
  u.hash = `${KEY}=${code}`;
  return u.href;
}

/** The course in the part after « # », not yet read; null when there is none. */
export const courseCodeOf = (hash: string): string | null => (hash.startsWith(`#${KEY}=`) ? hash.slice(KEY.length + 2) : null);
