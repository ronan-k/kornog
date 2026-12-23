/** What the race module keeps in this browser, read back field by field so one bad value never costs the rest. */
import { L } from '../i18n';
import { parseStoredObject, type KeyValueStorage } from '../state/storage';
import { MAX_ACCURACY_M, type TrackPoint } from '../tools/logbook';
import type { Fix } from '../tools/position';
import { MARK_KINDS, parseCourse, TEMPLATES, type Course, type MarkKind, type TemplateId } from './course';
import type { Current } from './laylines';
import type { LineEnd, LineEndId } from './line';
import type { RaceTimer, SequenceId } from './timer';

export const RACE_KEY = 'kornog.race.v1';
export const COURSES_KEY = 'kornog.race.courses.v1';
export const TRACK_KEY = 'kornog.race.track.v1';

export type WindSource = 'forecast' | 'manual' | 'tacks';

export interface RaceWind {
  twd: number;
  /** Knots; null while no strength is known. */
  twsKn: number | null;
  sigma: number;
  source: WindSource;
  at: number;
  /** Time a forecast is for: the start planned when it was read. */
  for?: number;
}

export interface WindEntry {
  t: number;
  twd: number;
  twsKn: number | null;
  source: WindSource;
}

export interface RaceEvent {
  t: number;
  kind: 'start' | 'mark' | 'finish';
  /** What was passed: a kind of mark, or « start ». Races kept by older versions hold a French text. */
  label: string;
}

/** An event in the language of the moment, whatever the one it was kept in. */
export function eventName(e: RaceEvent): string {
  if (Object.hasOwn(MARK_KINDS, e.label)) return MARK_KINDS[e.label as MarkKind];
  if (e.kind === 'start') return L('Départ', 'Start');
  const plain = MARK_KINDS[e.kind === 'finish' ? 'finish' : 'waypoint'];
  return L(e.label || plain, plain);
}

export interface RaceSettings {
  /** From the phone to the bow, metres. */
  bowM: number;
  /** Added to a compass heading to get true, degrees (east positive). */
  declination: number;
  sound: boolean;
  vibrate: boolean;
  night: boolean;
}

/** How a standard course was laid, to lay it again: on the line, on the wind of now, or with other settings. */
export interface LaidCourse {
  id: TemplateId;
  beatM: number;
  laps: number;
  /** Wind it was laid on; null when an older version did not say. */
  twd: number | null;
  /** False while it stands where the boat was, not on the line. */
  onLine: boolean;
  /** The wind for which the sailor chose to keep it as it is. */
  kept?: number;
  /** Length or laps changed during the race: the course waits for a tap. */
  pending?: boolean;
}

export interface AtGun {
  distM: number;
  sigmaM: number;
  back: boolean;
  /** Past an end of the line: only its extension was near. */
  outside?: boolean;
  /** Worked out between a fix before the gun and one after it. */
  between?: boolean;
  /** The sailor saw no recall. */
  seen?: boolean;
}

export interface RaceData {
  timer: RaceTimer;
  /** Start announced by the committee, ms; null when none is. */
  plannedAt: number | null;
  line: Record<LineEndId, LineEnd | null>;
  course: Course;
  /** Set while the course is a standard one, its marks as laid. */
  laid: LaidCourse | null;
  /** What goes with the course: VHF channel, instructions. */
  notes: string;
  /** The version of the course last sent or received; `key` is what it held. */
  shared: { rev: number; at: number; key: string } | null;
  /** Index of the mark being sailed to. */
  leg: number;
  wind: RaceWind | null;
  log: WindEntry[];
  /** Angle between the tacks last measured, degrees. */
  tackAngle: number | null;
  current: (Current & { source: 'forecast' | 'manual'; for?: number }) | null;
  /** The boat against the line at the gun; `back` once she has been wholly behind it since. */
  atGun: AtGun | null;
  /** The gun went without a position: `over` once seen on the course side since, `back` once wholly behind the line. */
  blindGun: { over: boolean; back: boolean; seen: boolean } | null;
  /** She passed the start line outside its ends; « dismissed » once the sailor knows. */
  missedLine: 'seen' | 'dismissed' | null;
  startedAt: number | null;
  finishedAt: number | null;
  events: RaceEvent[];
  settings: RaceSettings;
}

export const emptyRace = (): RaceData => ({
  timer: { sequence: '5410', freeMin: 5, gunAt: null },
  plannedAt: null,
  line: { pin: null, committee: null },
  course: { name: '', marks: [] },
  laid: null,
  notes: '',
  shared: null,
  leg: 0,
  wind: null,
  log: [],
  tackAngle: null,
  current: null,
  atGun: null,
  blindGun: null,
  missedLine: null,
  startedAt: null,
  finishedAt: null,
  events: [],
  settings: { bowM: 5, declination: 0, sound: true, vibrate: true, night: false }
});

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: unknown, lo: number, hi: number, d: number): number => (finite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const orNull = (v: unknown): number | null => (finite(v) ? v : null);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const SOURCES: WindSource[] = ['forecast', 'manual', 'tacks'];
const isSource = (v: unknown): v is WindSource => SOURCES.includes(v as WindSource);

function lineEnd(v: unknown): LineEnd | null {
  const e = obj(v);
  if (!finite(e.lat) || !finite(e.lon) || Math.abs(e.lat) > 90 || Math.abs(e.lon) > 180) return null;
  return { lat: e.lat, lon: e.lon, acc: clamp(e.acc, 0, 1000, 0), at: orNull(e.at) ?? 0, by: e.by === 'gps' ? 'gps' : 'map' };
}

export function loadRace(storage: KeyValueStorage | undefined): RaceData {
  const base = emptyRace();
  let raw: string | null | undefined;
  try {
    raw = storage?.getItem(RACE_KEY);
  } catch {
    raw = null;
  }
  const o = parseStoredObject(raw);
  const t = obj(o.timer);
  const w = obj(o.wind);
  const s = obj(o.settings);
  const l = obj(o.line);
  const c = obj(o.current);
  const g = obj(o.atGun);
  const b = obj(o.blindGun);
  const d = obj(o.laid);
  const sh = obj(o.shared);
  const course = parseCourse(o.course) ?? base.course;
  return {
    timer: { sequence: (['5410', '3210', 'free'] as SequenceId[]).includes(t.sequence as SequenceId) ? (t.sequence as SequenceId) : '5410', freeMin: Math.round(clamp(t.freeMin, 1, 60, 5)), gunAt: orNull(t.gunAt) },
    plannedAt: orNull(o.plannedAt),
    line: { pin: lineEnd(l.pin), committee: lineEnd(l.committee) },
    course,
    laid: Object.hasOwn(TEMPLATES, String(d.id)) && finite(d.beatM) && finite(d.laps) ? { id: d.id as TemplateId, beatM: clamp(d.beatM, 50, 50_000, 1500), laps: Math.round(clamp(d.laps, 1, 20, 1)), twd: orNull(d.twd), onLine: d.onLine === true, ...(finite(d.kept) ? { kept: d.kept } : {}), ...(d.pending === true ? { pending: true } : {}) } : null,
    notes: typeof o.notes === 'string' ? o.notes.slice(0, 280) : '',
    shared: finite(sh.rev) && finite(sh.at) && typeof sh.key === 'string' ? { rev: sh.rev, at: sh.at, key: sh.key } : null,
    leg: Math.round(clamp(o.leg, 0, Math.max(0, course.marks.length - 1), 0)),
    wind: finite(w.twd) && isSource(w.source) ? { twd: w.twd, twsKn: orNull(w.twsKn), sigma: clamp(w.sigma, 1, 90, 10), source: w.source, at: orNull(w.at) ?? 0, ...(finite(w.for) ? { for: w.for } : {}) } : null,
    log: list(o.log).flatMap((e) => (finite(e.t) && finite(e.twd) && isSource(e.source) ? [{ t: e.t, twd: e.twd, twsKn: orNull(e.twsKn), source: e.source }] : [])),
    tackAngle: orNull(o.tackAngle),
    current: finite(c.kn) && finite(c.to) ? { kn: clamp(c.kn, 0, 15, 0), to: c.to, source: c.source === 'forecast' ? 'forecast' : 'manual', ...(finite(c.for) ? { for: c.for } : {}) } : null,
    atGun: finite(g.distM) && finite(g.sigmaM) ? { distM: g.distM, sigmaM: g.sigmaM, back: g.back === true, ...(g.outside === true ? { outside: true } : {}), ...(g.between === true ? { between: true } : {}), ...(g.seen === true ? { seen: true } : {}) } : null,
    blindGun: typeof b.back === 'boolean' ? { over: b.over === true, back: b.back, seen: b.seen === true } : null,
    missedLine: o.missedLine === 'seen' || o.missedLine === 'dismissed' ? o.missedLine : null,
    startedAt: orNull(o.startedAt),
    finishedAt: orNull(o.finishedAt),
    events: list(o.events).flatMap((e): RaceEvent[] => (finite(e.t) && (e.kind === 'start' || e.kind === 'mark' || e.kind === 'finish') ? [{ t: e.t, kind: e.kind, label: String(e.label ?? '') }] : [])),
    settings: { bowM: clamp(s.bowM, 0, 30, base.settings.bowM), declination: clamp(s.declination, -40, 40, 0), sound: bool(s.sound, true), vibrate: bool(s.vibrate, true), night: bool(s.night, false) }
  };
}

/** Writes JSON; false when the browser refuses (storage full or blocked). */
export function writeJson(storage: KeyValueStorage | undefined, key: string, value: unknown): boolean {
  try {
    if (!storage) return false;
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ saved courses */

export const MAX_COURSES = 20;

export function loadCourses(storage: KeyValueStorage | undefined): Course[] {
  try {
    const v: unknown = JSON.parse(storage?.getItem(COURSES_KEY) ?? '[]');
    return Array.isArray(v) ? v.map(parseCourse).filter((c): c is Course => c !== null) : [];
  } catch {
    return [];
  }
}

/** Saves under its name (replacing the one that had it), most recent first. */
export function saveCourse(storage: KeyValueStorage | undefined, c: Course): boolean {
  return writeJson(storage, COURSES_KEY, [c, ...loadCourses(storage).filter((x) => x.name !== c.name)].slice(0, MAX_COURSES));
}

export function deleteCourse(storage: KeyValueStorage | undefined, name: string): boolean {
  return writeJson(storage, COURSES_KEY, loadCourses(storage).filter((x) => x.name !== name));
}

/* ------------------------------------------------------------------ race track */

const MAX_TRACK_POINTS = 30_000;
const SAVE_EVERY = 15;

/**
 * The race's own track, one point a second. The logbook keeps a point every 15 m, right for a
 * passage but too coarse to time a tack, so the race records apart from it.
 */
export class RaceTrack {
  points: TrackPoint[] = [];
  /** False when the last write was refused: the track is only in memory. */
  saved = true;
  /** One race has filled it: what follows is not recorded. */
  full = false;
  /** Start of the race being sailed: older points go first when room is needed. */
  since = -Infinity;
  private unsaved = 0;

  constructor(private storage: KeyValueStorage | undefined) {
    try {
      const v: unknown = JSON.parse(storage?.getItem(TRACK_KEY) ?? '[]');
      if (Array.isArray(v)) this.points = v.filter((p): p is [number, number, number] => Array.isArray(p) && p.length === 3 && p.every(finite)).map(([lat, lon, t]) => ({ lat, lon, t }));
    } catch {
      // unreadable: start empty
    }
  }

  add(f: Fix): void {
    const last = this.points[this.points.length - 1];
    if (f.accuracy > MAX_ACCURACY_M || (last && f.t - last.t < 900)) return;
    if (this.points.length >= MAX_TRACK_POINTS) {
      this.points = this.points.filter((p) => p.t >= this.since);
      this.full = this.points.length >= MAX_TRACK_POINTS;
      if (this.full) return;
    }
    this.points.push({ lat: Math.round(f.lat * 1e6) / 1e6, lon: Math.round(f.lon * 1e6) / 1e6, t: f.t });
    if (++this.unsaved >= SAVE_EVERY) this.save();
  }

  clear(): void {
    this.points = [];
    this.full = false;
    this.save();
  }

  save(): void {
    this.unsaved = 0;
    this.saved = writeJson(this.storage, TRACK_KEY, this.points.map((p) => [p.lat, p.lon, p.t])) || !this.storage;
  }
}
