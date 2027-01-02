/**
 * The race in progress. Takes GPS fixes and the clock, keeps the state, and works out everything
 * the screens show in one snapshot. No DOM here: a scripted boat can sail a whole race in a test.
 */
import type { KeyValueStorage } from '../state/storage';
import type { LatLon } from '../tools/geo';
import { angleDiff, smoothAngle } from '../tools/nav-math';
import type { Polar, SailSettings } from '../tools/polars';
import type { Fix, Motion } from '../tools/position';
import { courseOptions, hasTwoEnds, lastLeg, newMark, patchMark, markTarget, midpoint, otherSide, requiredSide, sideLeft, template, trackRounding, type Course, type CourseMark, type Rounding, type Side, type TemplateId, type TemplateInput } from './course';
import { timeToLayline, solveLaylines, type LaylineInput, type LaylineSolution, type ToLayline } from './laylines';
import { behindM, crossingFraction, lineBias, lineGeometry, startStatus, toLine, type LineBias, type LineEndId, type LineGeometry, type StartLine, type StartStatus, type ToLine } from './line';
import { OwnSailing, type Steady } from './own-sailing';
import { bowAt, driftM, FLAG_X_MS, timeable, tooFar, type BowFix, type GunDoubt } from './gun';
import type { SharedCourse } from './link';
import { bearingTo, distanceM, MS_PER_KN, norm360, offset } from './plane';
import { loadRace, RACE_KEY, RaceTrack, writeJson, type LaidCourse, type RaceData, type RaceSettings, type RaceWind } from './store';
import { TackWatch } from './tack-watch';
import { legTargets, performance, targetsFor, throughWater, type Motion2, type Performance, type Targets } from './targets';
import { addMinutes, dueSignals, remainingMs, sequenceMinutes, startTimer, syncTimer, type SequenceId, type Signal } from './timer';
import { liftDeg, sameOuting, shiftStats, tackOf, twdFromHeading, twdFromTacks, type ShiftStats, type Tack, type TackWind } from './wind';

/** Without a fix for this long, positions are not shown any more. */
export const STALE_MS = 5000;
/** A phone gives its position about this late: what the boat covers meanwhile is part of the error. */
const GPS_LATENCY_S = 0.5;
/** Fixes normally come every second: only what is carried forward beyond that adds to the error. */
const FIX_EVERY_MS = 1000;
/** Fixes later than this one after the other, as they come: the GPS clock is off, not the positions old. */
const SKEW_MS = 3000;
const SKEW_FIXES = 5;
/** Passing this close to a mark counts as rounding it. */
const ROUNDING_M = 60;
/** From further than this, leaving the mark may only be a tack under it. */
const CLOSE_M = 25;
/** Nearer than the GPS error and this, a track cannot tell the side the mark was left on. */
const SIDE_M = 4;
const SMOOTHING = 0.35;
const MAX_LOG = 500;
/** Close-hauled for sure: within this of the angle she is known or supposed to sail. */
const CLOSE_HAULED_DEG = 15;
/** Off that angle by more than this she is reaching or shooting something, not following a shift. */
const SHIFTED_DEG = 40;
/** Up to this, a lower course on the wind is a header; beyond, bearing away looks just the same. */
const DOUBT_DEG = 12;
/** Higher than usual at less than this share of her speed: she may only be pinching. */
const PINCHED = 0.8;
/** A course held this long can be read; held twice as long, it is how she sails this tack. */
const READ_MS = 10_000;
const SETTLED_MS = 20_000;
/** Her own speed is still worth more than the polar's this long after: the time of a tack. */
const RECENT_MS = 60_000;
/** Running, she may sail this far from the polar's best angle. */
const RUN_DEG = 20;
/** How far a boat not yet measured may be from the target speed. */
const TARGET_SPREAD = 0.15;
const MIN_SPREAD = 0.03;
/** The other tack is known to this at best when it is not measured. */
const MAX_OTHER_DEG = 20;
/** A mark passed no closer than this, or than this share of the leg, may have been rounded: worth a question. */
const WIDE_M = 200;
const WIDE_SHARE = 0.2;
/** How much she must have left the mark, and gained on the next one, before asking. */
const LEFT_M = { seen: 50, blind: 15 };
const GAINED_M = { seen: 30, blind: 8 };
/** Nobody sails much faster than just before or after a silence. */
const FASTER = 1.3;
export const SIGMA_MANUAL = 5;
export const SIGMA_TACKS = 4;
const MIN_KN = 0.8;
const ABANDONED_MS = 6 * 3_600_000;
/** A wind measured longer ago than this is worth less than the forecast. */
export const OLD_WIND_MS = 3 * 3_600_000;
/** Before a start announced long ahead, the track begins this long before the gun. */
export const WARM_UP_MS = 10 * 60_000;
/** The moment of the start is not guessed between two fixes further apart than this. */
const START_GAP_MS = 5000;
/** A fix older than this at the gun only gives a guess: the next one, on the other side, corrects it. */
const GUESS_MS = 2000;
/** The next fix usually settles where she was at the gun: « unknown » waits this long for it. */
const UNKNOWN_AFTER_MS = 3000;

export type Phase = 'idle' | 'countdown' | 'racing' | 'finished';

export interface LegView {
  index: number;
  count: number;
  mark: CourseMark;
  target: LatLon;
  distM: number;
  bearing: number;
  /** Signed wind angle of the straight course to the mark; null without wind. */
  twaToMark: number | null;
  tack: Tack | null;
  targets: Targets | null;
  perf: Performance | null;
  solution: LaylineSolution | null;
  layline: ToLayline | null;
  /** The laylines use the speed and angle she sails, not the polar's. */
  sailed: boolean;
  /** Speed toward the mark over the ground, knots. */
  vmcKn: number | null;
  /** Seconds to the mark: both tacks when beating or running, never the straight line. Null when unknown. */
  markTimeS: number | null;
}

export interface Lift {
  /** Positive when the wind lifts this tack. */
  deg: number;
  /** Against the mean wind, once the tacking angle is measured; until then against the course she settled on. */
  base: 'mean' | 'tack';
  /** False when the helm explains it as well as the wind: bearing away, or pinching. */
  sure: boolean;
}

/** The boat's own close-hauled or running course, and the wind it shows. */
interface Sailed {
  at: number;
  mode: Targets['mode'];
  tack: Tack;
  dir: number;
  kn: number;
  spread: number;
  half: number;
  twd: number;
  /** The helm explains this course as well as the wind. */
  doubtful: boolean;
}

/** The passage by the active mark, for the question asked when it was not seen from close by. */
interface Approach {
  minM: number;
  /** Time of the closest point. */
  t: number;
  /** Furthest from the mark on this leg. */
  maxM: number;
  /** Distance to the next mark at the closest point; null without one. */
  nextM: number | null;
  /** The GPS was silent long enough to go to the mark and back. */
  blind: boolean;
  /** Furthest since the closest point. */
  awayM: number;
  /** End of a gate she passed nearest to; 0 for a single mark. */
  end: number;
  /** Side she left the mark on, when it is not the one the course asks for. */
  wrong: Side | null;
  state: 'open' | 'ask' | 'no';
}
const newApproach = (maxM = 0): Approach => ({ minM: Infinity, t: 0, maxM, nextM: null, blind: false, awayM: 0, end: 0, wrong: null, state: 'open' });

export interface Snapshot {
  now: number;
  phase: Phase;
  /** ms to the gun, negative after it. */
  remainingMs: number | null;
  fixAgeMs: number | null;
  stale: boolean;
  accuracyM: number | null;
  sogKn: number | null;
  cog: number | null;
  geometry: LineGeometry | null;
  bias: LineBias | null;
  toLine: ToLine | null;
  status: StartStatus | null;
  /** Over at the gun by more than the GPS error, and not wholly back since. */
  ocs: boolean;
  /** On the line at the gun within the GPS error, or not seen then: told while flag X may still fly. */
  gun: GunDoubt | null;
  /** Where the bow crosses the line on this course, for the drawing. */
  boat: LatLon | null;
  leg: LegView | null;
  /** Without a mark to sail to: the boat against the wind alone. Null with a mark, without a wind, or hardly moving. */
  free: { targets: Targets | null; twa: number; vmgKn: number; percent: number | null } | null;
  shifts: ShiftStats | null;
  lift: Lift | null;
  /** Degrees she sails below the polar's best angle on the wind (negative: above); null when not on a steady beat. */
  low: number | null;
  /** The mark she seems to have passed without being seen to round it. */
  ask: CourseMark | null;
  /** Side she left that mark on, when the course asks for the other. */
  wrongSide: Side | null;
  /** She passed the start line outside its ends and can still go back. */
  missedLine: boolean;
}

export interface SessionDeps {
  storage: KeyValueStorage | undefined;
  now: () => number;
  /** The boat's polar and settings, as chosen in the route tool. */
  boat: () => { polar: Polar; sail: SailSettings };
}

export class RaceSession {
  data: RaceData;
  readonly track: RaceTrack;
  private listeners = new Set<() => void>();
  /** False when the last write was refused: the race is only in memory. */
  saved = true;
  private fix: Fix | null = null;
  /** Time of that fix as the GPS gave it. */
  private rawT = -Infinity;
  private motion: Motion | null = null;
  private receivedAt = 0;
  /** How late the last fixes were against the phone's clock. */
  private delays: { at: number; late: number }[] = [];
  private smooth: { cog: number; kn: number } | null = null;
  private lastTick: number;
  private rounding: Rounding = { minM: Infinity, rounded: false };
  private tacks = new TackWatch();
  private own = new OwnSailing();
  /** The first steady close-hauled course of each tack on this leg. */
  private settled: Partial<Record<Tack, { dir: number; kn: number; twa: number }>> = {};
  private sailed: Sailed | null = null;
  private approach = newApproach();
  /** How far she has turned around each end of the active mark on this leg, clockwise; null once out of sight close to it. */
  private around: ({ bearing: number; turned: number } | null)[] = [];
  /** The last position known, even across a silence or a reload. */
  private seen: { t: number; at: LatLon; kn: number } | null = null;
  /** The bow at the last fix. */
  private bow: LatLon | null = null;
  private lastCog: number | null = null;
  private gunSeen: number;
  /** The position at the gun is missing or a guess: the first fix after it may settle it. */
  private gunOpen = false;
  private mode: { mark: string; mode: Targets['mode'] } | null = null;

  constructor(private deps: SessionDeps) {
    this.data = loadRace(deps.storage);
    this.track = new RaceTrack(deps.storage);
    const { gunAt, sequence, freeMin } = this.data.timer;
    if (gunAt !== null) this.track.since = gunAt - sequenceMinutes(sequence, freeMin) * 60_000;
    this.lastTick = this.gunSeen = deps.now();
    const last = this.track.points[this.track.points.length - 1];
    if (last && last.t >= this.track.since) this.seen = { t: last.t, at: last, kn: 0 };
    // The gun went while the page was closed
    const { atGun, blindGun, startedAt, leg } = this.data;
    if (gunAt !== null && this.flagX(this.lastTick) && this.phase === 'racing' && !atGun && !blindGun && startedAt === null && leg === 0 && this.lineAt(gunAt)) this.data = { ...this.data, blindGun: { over: false, back: false, seen: false } };
  }

  /** Another leg, or another race: what was learnt on this one no longer holds. */
  private newLeg(): void {
    this.rounding = { minM: Infinity, rounded: false };
    this.approach = newApproach();
    this.around = [];
    this.settled = {};
    this.sailed = null;
  }

  subscribe(l: () => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private set(patch: Partial<RaceData>): void {
    this.data = { ...this.data, ...patch };
    this.write();
    for (const l of this.listeners) l();
  }

  private write(): void {
    this.saved = writeJson(this.deps.storage, RACE_KEY, this.data) || !this.deps.storage;
  }

  /** Everything to storage now (page hidden or closed). */
  save(): void {
    this.write();
    this.track.save();
  }

  get phase(): Phase {
    const r = remainingMs(this.data.timer, this.deps.now());
    return r === null ? 'idle' : this.data.finishedAt !== null ? 'finished' : r > 0 ? 'countdown' : 'racing';
  }

  /* ---------------------------------------------------------------- sailor's actions */

  /** Starts (or starts again, after a recall) the sequence at its first signal. */
  start(sequence: SequenceId = this.data.timer.sequence, freeMin = this.data.timer.freeMin): void {
    this.countTo(startTimer(sequence, freeMin, this.deps.now()));
  }

  /** Counts down to the start announced; to be synced on the flags. False when that hour is past. */
  startPlanned(): boolean {
    const { plannedAt, timer } = this.data;
    if (plannedAt === null || plannedAt <= this.deps.now()) return false;
    this.countTo({ ...timer, gunAt: plannedAt });
    return true;
  }

  plan(ms: number | null): void {
    this.set({ plannedAt: ms });
  }

  private countTo(timer: RaceData['timer']): void {
    const now = this.deps.now();
    // The first signal is this very moment: let the next tick give it
    this.lastTick = now - 1;
    this.track.since = now;
    this.track.full = false;
    this.tacks = new TackWatch();
    this.newLeg();
    this.gunOpen = false;
    this.set({ timer, atGun: null, blindGun: null, missedLine: null, startedAt: null, finishedAt: null, events: [], leg: 0 });
  }

  choose(sequence: SequenceId, freeMin = this.data.timer.freeMin): void {
    if (this.data.timer.gunAt === null) this.set({ timer: { sequence, freeMin, gunAt: null } });
  }

  sync(): void {
    this.set({ timer: syncTimer(this.data.timer, this.deps.now()) });
  }

  shiftMinutes(n: number): void {
    this.set({ timer: addMinutes(this.data.timer, n, this.deps.now()) });
  }

  /** Stops the clock and forgets this start; line, course and wind stay. */
  cancel(): void {
    this.set({ timer: { ...this.data.timer, gunAt: null }, atGun: null, blindGun: null, missedLine: null, startedAt: null, finishedAt: null, events: [], leg: 0 });
  }

  /** Puts a line end where the boat is now; false without a recent position. */
  ping(end: LineEndId): boolean {
    const p = this.position();
    if (!p) return false;
    this.set({ line: { ...this.data.line, [end]: { ...p.at, acc: p.acc, at: this.deps.now(), by: 'gps' } } });
    return true;
  }

  placeEnd(end: LineEndId, at: LatLon): void {
    this.set({ line: { ...this.data.line, [end]: { ...at, acc: 0, at: this.deps.now(), by: 'map' } } });
  }

  swapEnds(): void {
    const { pin, committee } = this.data.line;
    this.set({ line: { pin: committee, committee: pin } });
  }

  clearLine(): void {
    this.set({ line: { pin: null, committee: null } });
  }

  /** `laid` when it is a standard course, as laid. */
  setCourse(course: Course, laid: LaidCourse | null = null): void {
    this.newLeg();
    this.set({ course, laid, leg: Math.min(this.data.leg, lastLeg(course.marks)) });
  }

  /** The course as it was before the next mark was last given, to take that back. */
  private before: Pick<RaceData, 'course' | 'laid' | 'leg'> | null = null;

  /**
   * The mark she is sailing to, said when it is known: a position, or a bearing alone, and its side.
   * With no mark there yet, one is added that does not end the course.
   */
  setNextMark(patch: Pick<Partial<CourseMark>, 'at' | 'brg' | 'side'>): void {
    const { course, laid, leg } = this.data;
    this.before ??= { course, laid, leg };
    const old = course.marks[leg];
    const mark = old ?? { ...newMark('waypoint'), open: true };
    const marks = old ? course.marks : [...course.marks.slice(0, leg), mark];
    const change = patch.brg !== undefined ? { ...patch, at: null } : patch;
    // A side alone leaves the marks where they are
    this.setCourse({ name: course.name, marks: patchMark(marks, mark.id, change) }, change.at === undefined ? laid : null);
  }

  /** The next mark is agreed: nothing left to take back. */
  keepNextMark(): void {
    this.before = null;
  }

  undoNextMark(): void {
    const b = this.before;
    if (!b) return;
    this.before = null;
    this.newLeg();
    this.set(b);
  }

  setNotes(notes: string): void {
    this.set({ notes });
  }

  /** What a version of the course is made of, whatever its date and the ids of its marks. */
  private static keyOf(c: Omit<SharedCourse, 'rev' | 'writtenAt'>): string {
    const p = (x: LatLon | null | undefined) => (x ? [Math.round(x.lat * 1e5), Math.round(x.lon * 1e5)] : 0);
    return JSON.stringify([c.name, c.notes, c.sequence, c.startAt, c.line && [p(c.line.pin), p(c.line.committee)], c.marks.map((m) => [m.kind, m.side, p(m.at), p(m.at2)])]);
  }

  private get content(): Omit<SharedCourse, 'rev' | 'writtenAt'> {
    const { course, notes, timer, plannedAt } = this.data;
    const { line } = this;
    const minute = (t: number) => Math.round(t / 60_000) * 60_000;
    return { name: course.name, notes, sequence: timer.sequence, startAt: plannedAt !== null && plannedAt > this.deps.now() ? minute(plannedAt) : null, line, marks: course.marks };
  }

  /** The course to send: the same version while nothing changed, the next one after a change. */
  share(): SharedCourse {
    const { content } = this;
    const key = RaceSession.keyOf(content);
    const old = this.data.shared;
    if (old?.key !== key) this.set({ shared: { rev: (old?.rev ?? 0) + 1, at: Math.floor(this.deps.now() / 60_000) * 60_000, key } });
    const { rev, at } = this.data.shared!;
    return { ...content, rev, writtenAt: at };
  }

  sameCourse(c: SharedCourse): boolean {
    const only = (x: Pick<SharedCourse, 'marks'>) => RaceSession.keyOf({ name: '', notes: '', sequence: '5410', startAt: null, line: null, marks: x.marks });
    return only(c) === only(this.data.course);
  }

  /** A course sent by another crew takes the place of this one, ready to start; the wind and the settings stay. */
  receive(c: SharedCourse): void {
    const now = this.deps.now();
    const end = (p: LatLon) => ({ ...p, acc: 0, at: now, by: 'map' as const });
    this.newLeg();
    this.cancel();
    this.set({
      course: { name: c.name, marks: c.marks },
      laid: null,
      notes: c.notes,
      line: c.line ? { pin: end(c.line.pin), committee: end(c.line.committee) } : { pin: null, committee: null },
      plannedAt: c.startAt !== null && c.startAt > now ? c.startAt : null,
      timer: { ...this.data.timer, sequence: c.sequence, gunAt: null }
    });
    this.set({ shared: { rev: c.rev, at: c.writtenAt, key: RaceSession.keyOf(this.content) } });
  }

  /** Lays a standard course on the line, or on `standIn` until it is taken, across the wind of now. */
  lay(id: TemplateId, beatM: number, laps: number, standIn: TemplateInput['line'] | null = null, name: string = id): boolean {
    const { wind } = this.data;
    const line = this.line ?? standIn;
    if (!line || !wind) return false;
    this.setCourse({ ...template(id, { line, twd: wind.twd, beatM, laps }), name }, { id, beatM, laps, twd: wind.twd, onLine: this.line !== null });
    return true;
  }

  /** The standard course laid again, on the line and the wind of now, under the name it has. */
  layAgain(standIn: TemplateInput['line'] | null = null): boolean {
    const { laid, course } = this.data;
    return laid !== null && this.lay(laid.id, laid.beatM, laid.laps, standIn, course.name);
  }

  /** Length and laps changed: the course laid follows, except under way, where it waits for a tap. */
  resize(beatM: number, laps: number, standIn: TemplateInput['line'] | null = null): void {
    const { laid } = this.data;
    if (!laid || laid.id === 'cotier') return;
    const under = this.phase === 'racing' || this.phase === 'finished';
    this.set({ laid: { ...laid, beatM, laps, ...(under ? { pending: true } : {}) } });
    if (!under) this.layAgain(standIn);
  }

  /** The sailor wants the course where it is, whatever the wind did since. */
  keepCourse(): void {
    const { laid, wind } = this.data;
    if (laid && wind) this.set({ laid: { ...laid, kept: wind.twd, pending: false } });
  }

  /** Next or previous mark by hand. */
  moveLeg(delta: 1 | -1): void {
    const leg = Math.max(0, Math.min(lastLeg(this.data.course.marks), this.data.leg + delta));
    this.before = null;
    const reopen = this.data.finishedAt !== null && delta === -1;
    this.newLeg();
    // A finish taken back is no longer one, even when there is no mark before it
    if (leg !== this.data.leg || reopen) this.set({ leg, finishedAt: null, ...(reopen ? { events: this.data.events.filter((e) => e.kind !== 'finish') } : {}) });
  }

  /** The sailor's answer about the mark she seems to have passed. */
  answerPassed(yes: boolean): void {
    const mark = this.data.course.marks[this.data.leg];
    if (!mark || this.approach.state !== 'ask') return;
    if (yes) this.passed(mark, this.approach.t, this.data.leg === this.data.course.marks.length - 1);
    else {
      this.approach.state = 'no';
      for (const l of this.listeners) l();
    }
  }

  /** The sailor saw no recall. Over for the GPS, she started with the gun; in doubt, what is known stays as it is. */
  notRecalled(): void {
    const { atGun, blindGun } = this.data;
    if (blindGun) return this.set({ blindGun: { ...blindGun, seen: true } });
    if (atGun && this.gunDoubt) return this.set({ atGun: { ...atGun, seen: true } });
    if (!this.over) return;
    const t = this.data.timer.gunAt!;
    this.set({ atGun: { ...this.data.atGun!, back: true }, startedAt: t, events: [...this.data.events, { t, kind: 'start', label: 'start' }] });
  }

  dismissMissedLine(): void {
    this.set({ missedLine: 'dismissed' });
  }

  finish(): void {
    const t = this.deps.now();
    if (this.phase === 'racing') this.set({ finishedAt: t, events: [...this.data.events, { t, kind: 'finish', label: 'finish' }] });
    this.track.save();
  }

  /** A race nobody finished, hours without a position: closed where the track stops. */
  closeAbandoned(): void {
    const gun = this.data.timer.gunAt;
    if (this.phase !== 'racing' || gun === null) return;
    const last = Math.max(gun, this.track.points[this.track.points.length - 1]?.t ?? gun);
    if (this.deps.now() - last > ABANDONED_MS) this.set({ finishedAt: last });
  }

  setSetting<K extends keyof RaceSettings>(k: K, v: RaceSettings[K]): void {
    this.set({ settings: { ...this.data.settings, [k]: v } });
  }

  setWind(w: Omit<RaceWind, 'at'>): void {
    const at = this.deps.now();
    // The angles she was seen to sail were read against the wind now corrected
    if (w.source === 'manual') this.settled = {};
    const wind: RaceWind = { ...w, twd: norm360(w.twd), at };
    const last = this.data.log[this.data.log.length - 1];
    // Steppers fire several times for one reading: keep the last of a minute
    const same = last && last.source === w.source && w.source === 'manual' && at - last.t < 60_000;
    const log = [...(same ? this.data.log.slice(0, -1) : this.data.log), { t: at, twd: wind.twd, twsKn: wind.twsKn, source: w.source }];
    this.set({ wind, log: w.source === 'forecast' ? this.data.log : log.slice(-MAX_LOG) });
  }

  /** Strength alone, for a direction already known: that direction keeps its age. False without one. */
  setStrength(twsKn: number): boolean {
    const w = this.data.wind;
    if (!w) return false;
    const t = this.deps.now();
    const last = this.data.log[this.data.log.length - 1];
    const same = last && last.source === w.source && last.twd === w.twd && t - last.t < 60_000;
    const log = [...(same ? this.data.log.slice(0, -1) : this.data.log), { t, twd: w.twd, twsKn, source: w.source }];
    this.set({ wind: { ...w, twsKn }, log: w.source === 'forecast' ? this.data.log : log.slice(-MAX_LOG) });
    return true;
  }

  /** The forecast only fills in what the sailor has not measured, or measured hours ago. */
  setForecast(f: { twd: number; twsKn: number; sigma: number; for?: number }): void {
    const w = this.data.wind;
    const old = w !== null && w.source !== 'forecast' && this.deps.now() - w.at > OLD_WIND_MS;
    // Every measured tacking angle came with a wind: it is at least as old
    if (old) this.set({ tackAngle: null });
    if (!w || old || w.source === 'forecast') this.setWind({ ...f, source: 'forecast' });
    else if (w.twsKn === null) this.set({ wind: { ...w, twsKn: f.twsKn } });
  }

  /** Wind from two compass headings, close-hauled; null when they cannot be two tacks. */
  setTackHeadings(a: number, b: number): TackWind | null {
    const w = twdFromTacks(norm360(a + this.data.settings.declination), norm360(b + this.data.settings.declination));
    if (w) this.applyTacks(w);
    return w;
  }

  private applyTacks(w: TackWind): void {
    this.set({ tackAngle: w.angle });
    this.setWind({ twd: w.twd, twsKn: this.data.wind?.twsKn ?? null, sigma: SIGMA_TACKS, source: 'tacks' });
  }

  /** Back to the polar's tacking angle. */
  clearTackAngle(): void {
    this.set({ tackAngle: null });
  }

  clearLog(): void {
    this.set({ log: [] });
  }

  setCurrent(current: RaceData['current']): void {
    this.set({ current });
  }

  /** Clears the track, the wind and what was measured of it, and the start; line, course and settings stay. */
  newRace(): void {
    this.track.clear();
    // A current typed by hand belonged to the tide of the last race
    const { current } = this.data;
    this.set({ log: [], wind: null, tackAngle: null, plannedAt: null, current: current?.source === 'manual' ? null : current });
    this.cancel();
  }

  /** Wind at a time, from the log: the last entry before it, else the current wind. */
  windAt(t: number): { twd: number; twsKn: number | null } {
    const log = this.data.log;
    let e = log[0];
    for (const x of log) if (x.t <= t) e = x;
    const w = e ?? this.data.wind;
    return { twd: w?.twd ?? 0, twsKn: w?.twsKn ?? this.data.wind?.twsKn ?? null };
  }

  /* ---------------------------------------------------------------- clock */

  /** Signals due since the last tick. Call it often; missing some only delays, never shifts the time. */
  tick(): Signal[] {
    const now = this.deps.now();
    const due = dueSignals(this.data.timer, this.lastTick, now);
    this.passGun(now);
    this.lastTick = now;
    return due;
  }

  /** Notes where the boat is when the gun goes, from the fix she had then; without one, that it is not known. */
  private passGun(now: number): void {
    const gun = this.data.timer.gunAt;
    if (gun !== null && this.gunSeen < gun && now >= gun) {
      const old = this.fix ? this.age(this.fix, gun) : Infinity;
      this.gunOpen = old > GUESS_MS;
      const kn = this.motion?.sogKt ?? 0;
      const l = tooFar(kn, old / 1000) ? null : this.toLine(gun);
      this.noteGun(l && this.gunOpen ? { ...l, sigmaM: Math.hypot(l.sigmaM, driftM(kn, old / 1000, old / 1000)) } : l);
    }
    this.gunSeen = now;
  }

  private noteGun(l: ToLine | null, between = false): void {
    const atGun = l && { distM: l.distM, sigmaM: l.sigmaM, back: false, ...(l.beyond ? { outside: true } : {}), ...(between ? { between } : {}) };
    this.set({ atGun, blindGun: !l && this.line ? { over: false, back: false, seen: false } : null });
  }

  /** The first fix after the gun: with the one before it, it tells where she was. Gives the bow at the gun when it does. */
  private settleGun(a: BowFix | null, b: BowFix): BowFix | null {
    const gun = this.data.timer.gunAt;
    const line = this.line;
    if (!this.gunOpen || gun === null || b.t < gun) return null;
    this.gunOpen = false;
    const p = a && line && bowAt(a, b, gun);
    if (!p || !line) return null;
    const acc = Math.hypot(p.acc, p.kn * MS_PER_KN * GPS_LATENCY_S, p.driftM);
    this.noteGun(toLine(line, { ...p.bow, acc, cog: null, sogKt: null }, 0, this.courseDir(line)), true);
    return timeable(a, b) ? { t: gun, bow: p.bow, kn: p.kn, acc } : null;
  }

  /** Both ends were there at that time: a line laid later says nothing of it. */
  private lineAt(t: number): boolean {
    const { line } = this;
    return line !== null && line.pin.at <= t && line.committee.at <= t;
  }

  /** Flag X, the individual recall, may still be displayed. */
  private flagX(now: number): boolean {
    const gun = this.data.timer.gunAt;
    return gun !== null && now - gun < FLAG_X_MS;
  }

  /** What is not certain about this start: kept for the review of the race. */
  get gunDoubt(): GunDoubt | null {
    const { atGun: g, blindGun: b } = this.data;
    if (b) return b.back ? null : { kind: 'unknown', over: b.over };
    return g && !g.back && !g.outside && Math.abs(g.distM) <= g.sigmaM ? { kind: 'line', sigmaM: g.sigmaM } : null;
  }

  /** The same while going back is still worth deciding; null once the sailor answered. */
  private openDoubt(now: number): GunDoubt | null {
    const { atGun, blindGun, leg } = this.data;
    return this.phase === 'racing' && leg === 0 && this.flagX(now) && !(blindGun ?? atGun)?.seen ? this.gunDoubt : null;
  }

  /* ---------------------------------------------------------------- GPS */

  /** How far the GPS clock is behind the phone's, ms: known when fixes keep coming on time but dated wrong. */
  private skew(t: number, now: number): number {
    this.delays = [...this.delays, { at: now, late: now - t }].slice(-SKEW_FIXES);
    const least = Math.min(...this.delays.map((d) => d.late));
    // Old positions handed over together on waking are late as well, but not one every second
    const steady = this.delays.length === SKEW_FIXES && now - this.delays[0].at >= SKEW_MS;
    return least < -SKEW_MS || (steady && least > SKEW_MS) ? least : 0;
  }

  onFix(raw: Fix, motion: Motion): void {
    const now = this.deps.now();
    // Late, it tells where she was: before the gun for instance. Unless the phone's clock was set back
    if (this.fix && raw.t < this.rawT && this.rawT <= now) return;
    this.rawT = raw.t;
    const fix = { ...raw, t: raw.t + this.skew(raw.t, now) };
    // A fix can come before the first tick after the gun
    this.passGun(now);
    const prev = this.fix;
    const prevBow = this.bow;
    const prevKn = this.motion?.sogKt ?? 0;
    this.fix = fix;
    this.motion = motion;
    // She may have tacked while the GPS was silent
    if (prev && fix.t - prev.t > STALE_MS) this.smooth = null;
    this.receivedAt = now;
    // Stopped, she still points about where she did
    this.lastCog = motion.cogDeg ?? this.lastCog;
    this.bow = this.lastCog === null ? fix : offset(fix, this.lastCog, this.data.settings.bowM);
    if (motion.cogDeg !== null && motion.sogKt !== null) this.smooth = { cog: smoothAngle(this.smooth?.cog ?? null, motion.cogDeg, SMOOTHING), kn: this.smooth ? this.smooth.kn + (motion.sogKt - this.smooth.kn) * SMOOTHING : motion.sogKt };
    else this.smooth = null;
    const phase = this.phase;
    if (phase === 'racing' || (phase === 'countdown' && this.data.timer.gunAt! - now <= WARM_UP_MS)) this.track.add(fix);
    // Before the gun boats luff, wait and reach along the line: only the race is sailed close-hauled
    // A known current is taken off: the laylines add it back
    const water = motion.cogDeg === null || motion.sogKt === null ? null : throughWater(motion.cogDeg, motion.sogKt, this.data.current);
    const wind = phase !== 'racing' ? null : this.tacks.add(fix.t, water?.dir ?? null, water?.kn ?? null, this.data.wind?.twd ?? null, this.tackingAngle());
    if (wind) this.applyTacks(wind);
    this.own.add(fix.t, water?.dir ?? null, water?.kn ?? null);
    this.learn(fix, phase);
    // After a reload the last point of the track stands for the fix before: the finish may lie between
    const settled = this.settleGun(prev && prevBow && { t: prev.t, bow: prevBow, kn: prevKn, acc: prev.accuracy }, { t: fix.t, bow: this.bow, kn: motion.sogKt ?? 0, acc: fix.accuracy });
    const before = settled ? settled : prev && prevBow ? { t: prev.t, bow: prevBow } : this.seen && { t: this.seen.t, bow: this.seen.at };
    if (phase === 'racing') this.follow(before, fix, this.bow, settled !== null);
    this.seen = { t: fix.t, at: fix, kn: motion.sogKt ?? 0 };
  }

  /** Angle and speed she really sails, from a course held long enough. */
  private learn(fix: Fix, phase: Phase): void {
    const wind = this.data.wind;
    const now = this.own.steady(READ_MS);
    const active = this.activeMark();
    if (!wind || !now || now.kn < MIN_KN || !active) return;
    const t = this.targets(fix, active.target);
    if (!t || t.mode === 'reach' || t.blocked) return;
    const tack = tackOf(now.dir, wind.twd);
    const twa = Math.abs(angleDiff(now.dir, wind.twd));
    const long = this.own.steady(SETTLED_MS);
    if (phase === 'racing' && t.mode === 'beat' && !this.settled[tack] && long) {
      const held = Math.abs(angleDiff(long.dir, wind.twd));
      if (Math.abs(held - t.twa) <= CLOSE_HAULED_DEG) this.settled[tack] = { dir: long.dir, kn: long.kn, twa: held };
    }
    const half = t.mode === 'run' ? (Math.abs(twa - t.twa) <= RUN_DEG ? twa : null) : this.beatAngle(tack, twa, t);
    if (half === null || Math.abs(twa - half) > SHIFTED_DEG) return;
    this.sailed = { at: fix.t, mode: t.mode, tack, ...now, half, twd: twdFromHeading(now.dir, tack, half), doubtful: !this.clear(now, tack, twa, half, t) };
  }

  /** Her angle to the wind close-hauled: measured by two tacks, settled on this one, or sailed now when it looks right. */
  private beatAngle(tack: Tack, twa: number, t: Targets): number | null {
    if (this.data.tackAngle) return this.data.tackAngle / 2;
    return this.settled[tack]?.twa ?? (Math.abs(twa - t.twa) <= CLOSE_HAULED_DEG ? twa : null);
  }

  /** The wind alone explains this course: neither bearing away nor pinching would look the same. */
  private clear(now: Steady, tack: Tack, twa: number, half: number, t: Targets): boolean {
    if (twa - half > DOUBT_DEG) return false;
    return half - twa <= DOUBT_DEG || now.kn >= PINCHED * (this.settled[tack]?.kn ?? t.speedKn);
  }

  /** Angle this boat tacks through: measured, else twice the polar's best angle. */
  private tackingAngle(): number | undefined {
    if (this.data.tackAngle) return this.data.tackAngle;
    const tws = this.data.wind?.twsKn;
    const { polar, sail } = this.deps.boat();
    return tws ? 2 * targetsFor(polar, sail, tws, 0).twa : undefined;
  }

  forgetFix(): void {
    this.fix = null;
    this.bow = this.lastCog = null;
    this.delays = [];
    this.motion = null;
    this.smooth = null;
  }

  /** Over at the gun, and she has not been back. */
  private get over(): boolean {
    const g = this.data.atGun;
    return g !== null && g.distM < -g.sigmaM && !g.back;
  }

  /** Metres from the line to the part of the hull nearest to it; the heading unknown, the bow is taken toward the line. */
  private hullBehindM(line: StartLine, fix: Fix, bow: LatLon): number {
    const dir = this.courseDir(line);
    return this.lastCog === null ? behindM(line, fix, dir) - this.data.settings.bowM : Math.min(behindM(line, bow, dir), behindM(line, fix, dir));
  }

  /** Wholly behind the line since the gun: whatever she did then, her start is the next crossing. */
  private cameBack(): void {
    const { atGun, blindGun, events } = this.data;
    this.set({ ...(blindGun ? { blindGun: { ...blindGun, back: true } } : { atGun: { ...atGun!, back: true } }), startedAt: null, events: events.filter((e) => e.kind !== 'start') });
  }

  /** Not seen at the gun: on the course side since, by more than the error, or no longer. */
  private watchBlind(bowM: number): void {
    const b = this.data.blindGun;
    if (!b || b.back) return;
    const l = this.toLine();
    const over = l !== null && !l.beyond && l.distM < -l.sigmaM ? true : bowM > 0 ? false : b.over;
    if (over !== b.over) this.set({ blindGun: { ...b, over } });
  }

  /** Start crossing, marks and finish, as the boat passes them. Lines are crossed by the bow. */
  private follow(prev: { t: number; bow: LatLon } | null, fix: Fix, bow: LatLon, timed: boolean): void {
    const line = this.line;
    const gun = this.data.timer.gunAt!;
    // The hull has to come back whole (RRS 29.1), and pointing down the phone is the last to cross.
    // By more than the GPS error: told she is back while still over, she would not go back
    if (line && fix.t >= gun && (this.over || this.openDoubt(fix.t)) && this.hullBehindM(line, fix, bow) > fix.accuracy) this.cameBack();
    // A late fix from before the gun does not start her while the gun is not settled
    if (this.data.startedAt === null && line && !this.gunOpen) {
      const dir = this.courseDir(line);
      const bowM = behindM(line, bow, dir);
      this.watchBlind(bowM);
      const step = !this.over && prev && prev.t >= gun - 2000 && (timed || fix.t - prev.t <= START_GAP_MS) ? prev : null;
      const f = step ? crossingFraction(step.bow, bow, line.pin, line.committee) : null;
      if (bowM > 0) {
        if (this.data.missedLine) this.set({ missedLine: null });
      } else if (step && f === null && behindM(line, step.bow, dir) > 0 && this.toLine()?.beyond) this.set({ missedLine: 'seen' });
      // On the line at the gun, within the GPS error: she never crosses it after
      const g = this.data.atGun;
      if (f === null && g && !this.over && !g.back && g.distM <= 0 && bowM < -fix.accuracy && !this.toLine()?.beyond) {
        this.set({ startedAt: gun, missedLine: null, events: [...this.data.events, { t: gun, kind: 'start', label: 'start' }] });
        return;
      }
      if (f !== null && prev && bowM <= 0) {
        const t = Math.max(gun, prev.t + (fix.t - prev.t) * f);
        this.set({ startedAt: t, missedLine: null, events: [...this.data.events, { t, kind: 'start', label: 'start' }] });
        return;
      }
    }
    const mark = this.data.course.marks[this.data.leg];
    if (!mark) return;
    const places = courseOptions(mark);
    if (!places.length) return;
    const last = this.data.leg === this.data.course.marks.length - 1;
    this.watchPassage(fix, places);
    if (hasTwoEnds(mark.kind) && mark.kind === 'finish' && places.length === 2) {
      const f = prev ? crossingFraction(prev.bow, bow, places[0], places[1]) : null;
      // The finish can be the start line: a course of a finish alone needs the start behind it
      if (f !== null && (this.data.leg > 0 || (this.data.startedAt !== null && fix.t - this.data.startedAt > 60_000))) this.passed(mark, prev!.t + (fix.t - prev!.t) * f, true);
      return;
    }
    this.rounding = trackRounding(this.rounding, Math.min(...places.map((p) => distanceM(fix, p))), ROUNDING_M);
    if (!this.rounding.rounded) return;
    const next = this.data.course.marks[this.data.leg + 1];
    const target = next ? markTarget(next) : null;
    const { nextM } = this.approach;
    // Left on the other side: never counted; the sailor is told once she makes for the next one
    if (this.wrongSide(mark)) this.rounding = { minM: Infinity, rounded: false };
    else if (this.rounding.minM <= CLOSE_M || !target || nextM === null || distanceM(fix, target) < nextM) this.passed(mark, fix.t, last);
    else this.rounding = { minM: Infinity, rounded: false };
  }

  /** Adds this step to the turn around each end of the mark. */
  private turnAround(fix: Fix, places: LatLon[], blind: boolean): void {
    this.around = places.map((p, i) => {
      const before = this.around[i];
      if (before === null || (blind && before)) return null;
      const bearing = bearingTo(p, fix);
      return { bearing, turned: before ? before.turned + angleDiff(before.bearing, bearing) : 0 };
    });
  }

  /** Side the mark was left on when it is not the one the course asks for: how a string along the track would lie. */
  private wrongSide(mark: CourseMark): Side | null {
    const { end, minM } = this.approach;
    if (minM < (this.fix?.accuracy ?? 0) + SIDE_M) return null;
    const turn = this.around[end];
    const before = this.data.course.marks[this.data.leg - 1];
    const line = this.line;
    const from = before ? markTarget(before) : line ? midpoint(line.pin, line.committee) : null;
    const wanted = requiredSide(mark, end, from);
    const left = turn ? sideLeft(turn.turned) : null;
    return wanted && left === otherSide(wanted) ? left : null;
  }

  /**
   * A mark rounded wide, or while the GPS was silent, is never counted alone: once she leaves it for
   * the next one, the sailor is asked.
   */
  private watchPassage(fix: Fix, places: LatLon[]): void {
    const near = (p: LatLon) => Math.min(...places.map((m) => distanceM(p, m)));
    const d = near(fix);
    const end = places.length > 1 && distanceM(fix, places[1]) < distanceM(fix, places[0]) ? 1 : 0;
    let blind = false;
    const next = this.data.course.marks[this.data.leg + 1];
    const target = next ? markTarget(next) : null;
    const nextM = target ? distanceM(fix, target) : null;
    let a = this.approach;
    a.maxM = Math.max(a.maxM, d);
    const before = this.seen;
    const silence = before ? (fix.t - before.t) / 1000 : 0;
    if (before && silence * 1000 > STALE_MS) {
      const was = near(before.at);
      const fastest = Math.max(before.kn, this.motion?.sogKt ?? 0) * MS_PER_KN * FASTER;
      blind = was + d <= fastest * silence;
      if (blind) a = this.approach = { ...newApproach(), minM: d, t: before.t + (fix.t - before.t) * (was / Math.max(was + d, 1)), maxM: a.maxM, nextM, blind: true, awayM: d, end };
    }
    this.turnAround(fix, places, blind);
    // Coming back to the mark: this will be another passage
    if (a.state !== 'open' && d < a.awayM - LEFT_M.seen) a = this.approach = newApproach(a.maxM);
    if (a.blind && d < a.minM - LEFT_M.blind) a.blind = false;
    if (d < a.minM && !a.blind) Object.assign(a, { minM: d, t: fix.t, nextM, awayM: d, end });
    a.awayM = Math.max(a.awayM, d);
    if (a.state !== 'open' || (!a.blind && a.minM > Math.max(WIDE_M, WIDE_SHARE * a.maxM))) return;
    const how = a.blind ? 'blind' : 'seen';
    // Without a next mark nothing tells a rounding from a tack nearby, unless she was out of sight
    const wrong = this.wrongSide(this.data.course.marks[this.data.leg]);
    const gained = nextM === null || a.nextM === null ? a.blind || wrong !== null : a.nextM - nextM >= GAINED_M[how];
    if (gained && d - a.minM >= LEFT_M[how]) Object.assign(a, { state: 'ask', wrong });
  }

  private passed(mark: CourseMark, t: number, last: boolean): void {
    this.newLeg();
    this.before = null;
    const kind = mark.kind === 'finish' || (last && !mark.open) ? 'finish' : 'mark';
    const events = [...this.data.events, { t, kind, label: mark.kind } as const];
    if (kind === 'finish') {
      this.set({ events, finishedAt: t });
      this.track.save();
    } else this.set({ events, leg: this.data.leg + 1 });
  }

  /* ---------------------------------------------------------------- readings */

  get line(): StartLine | null {
    const { pin, committee } = this.data.line;
    return pin && committee ? { pin, committee } : null;
  }

  /** Direction of the course side: the first mark when placed, else the wind. */
  private courseDir(line: StartLine): number {
    const first = this.data.course.marks[0];
    const target = first && first.kind !== 'finish' ? markTarget(first) : null;
    if (target) return bearingTo(midpoint(line.pin, line.committee), target);
    if (this.data.wind) return this.data.wind.twd;
    // Nothing known: the usual layout, committee boat to starboard
    return norm360(lineGeometry(line).bearingDeg - 90);
  }

  /** Age of a fix: since it was measured, or since it came when its date is ahead. */
  private age(f: Fix, now: number): number {
    return Math.max(0, now - f.t, now - this.receivedAt);
  }

  /** Position now: the last fix carried forward on its course; null when too old. */
  private position(now = this.deps.now()): { at: LatLon; acc: number } | null {
    const f = this.fix;
    if (!f) return null;
    const age = this.age(f, now);
    if (age > STALE_MS) return null;
    const cog = this.motion?.cogDeg ?? null;
    const ms = (this.motion?.sogKt ?? 0) * MS_PER_KN;
    const at = cog === null ? { lat: f.lat, lon: f.lon } : offset(f, cog, (ms * age) / 1000);
    const blindM = (ms * Math.max(0, age - FIX_EVERY_MS)) / 1000;
    return { at, acc: Math.hypot(f.accuracy, ms * GPS_LATENCY_S, blindM) };
  }

  private toLine(now?: number): ToLine | null {
    const line = this.line;
    const p = this.position(now);
    if (!line || !p) return null;
    return toLine(line, { ...p.at, acc: p.acc, cog: this.motion?.cogDeg ?? null, sogKt: this.motion?.sogKt ?? null }, this.data.settings.bowM, this.courseDir(line));
  }

  /** Inputs of the laylines to the active mark, shared by the readouts and the map. */
  laylineInput(boat: LatLon): LaylineInput | null {
    const w = this.data.wind;
    const mark = this.activeMark();
    if (!w || !mark) return null;
    const t = this.targets(boat, mark.target);
    if (!t || t.mode === 'reach' || t.blocked || t.speedKn < 0.3) return null;
    const base = { boat, mark: mark.target, current: this.data.current };
    const own = this.recent(t);
    // Steady, her course shows the wind; while she turns only her speed and angle are kept
    if (own) return { ...base, twd: this.reading(own) ? own.twd : w.twd, angle: own.half, speedKn: own.kn };
    // Beating, the tacking angle measured on the water beats the polar's
    const angle = t.mode === 'beat' && this.data.tackAngle ? this.data.tackAngle / 2 : t.twa;
    return { ...base, twd: w.twd, angle, speedKn: t.speedKn };
  }

  private recent(t: Targets): Sailed | null {
    const s = this.sailed;
    return s && this.fix && s.mode === t.mode && this.fix.t - s.at <= RECENT_MS ? s : null;
  }

  /** The course that was read is the one of this very moment. */
  private reading(s: Sailed): boolean {
    return s.at === this.fix?.t;
  }

  /** The other cases the readings cannot tell from `i`: wind, other tack and speed each as far off as they may be. */
  private laylineDoubts(i: LaylineInput, t: Targets): LaylineInput[] {
    const w = this.data.wind!;
    const own = this.recent(t);
    const spread = own ? Math.max(MIN_SPREAD, own.spread) : TARGET_SPREAD;
    const speeds = [i.speedKn * (1 - spread), i.speedKn * (1 + spread)];
    let winds: { twd: number; angle: number }[];
    if (own && this.reading(own)) {
      // Her course is what it is: only the other tack is in doubt, and it turns twice as much as the wind
      const other = t.mode === 'beat' && this.data.tackAngle ? SIGMA_TACKS : Math.min(MAX_OTHER_DEG, 2 * w.sigma);
      const off = [-other, other, ...(own.doubtful ? [angleDiff(own.twd, w.twd)] : [])];
      winds = off.map((d) => ({ twd: norm360(i.twd + d / 2), angle: i.angle + (own.tack === 'starboard' ? d / 2 : -d / 2) }));
    } else winds = [-w.sigma, w.sigma].map((d) => ({ twd: norm360(i.twd + d), angle: i.angle }));
    return winds.flatMap((x) => speeds.map((speedKn) => ({ ...i, ...x, speedKn })));
  }

  private activeMark(): { mark: CourseMark; target: LatLon } | null {
    const mark = this.data.course.marks[this.data.leg];
    if (!mark) return null;
    const p = this.position()?.at;
    // A gate is rounded at either end: aim at the nearer one
    const ends = courseOptions(mark);
    const target = mark.kind === 'gate' && p && ends.length === 2 ? (distanceM(p, ends[0]) <= distanceM(p, ends[1]) ? ends[0] : ends[1]) : markTarget(mark);
    return target ? { mark, target } : null;
  }

  private targets(from: LatLon, to: LatLon): Targets | null {
    const w = this.data.wind;
    if (!w || w.twsKn === null) return null;
    const { polar, sail } = this.deps.boat();
    const mark = this.data.course.marks[this.data.leg].id;
    const t = legTargets({ polar, sail, twsKn: w.twsKn, twd: w.twd, boat: from, mark: to, tackAngle: this.data.tackAngle ?? this.settledAngle(), current: this.data.current }, this.mode?.mark === mark ? this.mode.mode : null);
    this.mode = { mark, mode: t.mode };
    return t;
  }

  /** Angle between the tacks as far as this leg has shown it; null before any steady course. */
  private settledAngle(): number | null {
    const seen = [this.settled.starboard, this.settled.port].flatMap((x) => (x ? [x.twa] : []));
    return seen.length ? (2 * seen.reduce((a, b) => a + b, 0)) / seen.length : null;
  }

  private legView(boat: LatLon): LegView | null {
    const active = this.activeMark();
    if (!active) return null;
    const w = this.data.wind;
    const bearing = bearingTo(boat, active.target);
    const moving = this.smooth && this.smooth.kn >= MIN_KN ? this.smooth : null;
    const water: Motion2 | null = moving ? throughWater(moving.cog, moving.kn, this.data.current) : null;
    const targets = this.targets(boat, active.target);
    const tack = w && water ? tackOf(water.dir, w.twd) : null;
    const input = this.laylineInput(boat);
    const { polar, sail } = this.deps.boat();
    const distM = distanceM(boat, active.target);
    const solution = input ? solveLaylines(input) : null;
    const vmcKn = moving ? moving.kn * Math.cos((angleDiff(moving.cog, bearing) * Math.PI) / 180) : null;
    const toward = vmcKn ?? targets?.speedKn ?? 0;
    return {
      index: this.data.leg,
      count: this.data.course.marks.length,
      ...active,
      distM,
      bearing,
      twaToMark: w ? angleDiff(bearing, w.twd) : null,
      tack,
      targets,
      perf: targets && water && w?.twsKn != null ? performance(polar, sail, w.twsKn, targets, water, w.twd) : null,
      solution,
      layline: input && tack && targets ? timeToLayline(input, tack, this.laylineDoubts(input, targets)) : null,
      sailed: input !== null && targets !== null && this.recent(targets) !== null,
      vmcKn,
      markTimeS: solution ? Math.max(0, solution.starboard.timeS) + Math.max(0, solution.port.timeS) : targets?.mode === 'reach' && !targets.blocked && toward > MIN_KN ? distM / (toward * MS_PER_KN) : null
    };
  }

  /** No mark: her angle to the wind, and the target of the polar for that angle. */
  private freeView(): Snapshot['free'] {
    const w = this.data.wind;
    const moving = this.smooth && this.smooth.kn >= MIN_KN ? this.smooth : null;
    if (!w || !moving || this.activeMark()) return null;
    const water = throughWater(moving.cog, moving.kn, this.data.current);
    const { polar, sail } = this.deps.boat();
    const twa = Math.abs(angleDiff(water.dir, w.twd));
    const targets = w.twsKn === null ? null : targetsFor(polar, sail, w.twsKn, twa);
    const percent = targets && w.twsKn !== null ? performance(polar, sail, w.twsKn, targets, water, w.twd).percent : null;
    return { targets, twa, percent, vmgKn: Math.abs(water.kn * Math.cos((twa * Math.PI) / 180)) };
  }

  /** Readings of this outing: last week's wind would turn a header into a lift. */
  get shiftLog(): RaceData['log'] {
    return sameOuting(this.data.log, OLD_WIND_MS);
  }

  /** This tack against the mean wind or against her own first course, read from a steady course close-hauled. */
  private liftNow(leg: LegView | null): Lift | null {
    const own = this.sailed;
    if (!own || !this.reading(own) || own.mode !== 'beat' || leg?.targets?.mode !== 'beat') return null;
    const sure = !own.doubtful;
    // The mean of what was measured: a wind typed before the first tacks is only a guess
    const log = this.shiftLog;
    const first = log.findIndex((e) => e.source === 'tacks');
    const fresh = log.length > 0 && this.deps.now() - log[log.length - 1].t <= OLD_WIND_MS;
    const shifts = fresh ? shiftStats(log.slice(Math.max(0, first))) : null;
    if (this.data.tackAngle !== null && shifts) return { deg: liftDeg(own.tack, own.twd, shifts.mean), base: 'mean', sure };
    const settled = this.settled[own.tack];
    return settled ? { deg: liftDeg(own.tack, own.dir, settled.dir), base: 'tack', sure } : null;
  }

  private lowNow(leg: LegView | null): number | null {
    if (leg?.targets?.mode !== 'beat' || !leg.perf || !this.own.steady(READ_MS)) return null;
    const low = leg.perf.twa - leg.targets.twa;
    return Math.abs(low) <= SHIFTED_DEG ? low : null;
  }

  snapshot(): Snapshot {
    const now = this.deps.now();
    const line = this.line;
    const p = this.position();
    const r = remainingMs(this.data.timer, now);
    const l = this.toLine();
    const leg = p ? this.legView(p.at) : null;
    const shifts = shiftStats(this.shiftLog);
    const doubt = this.openDoubt(now);
    return {
      now,
      phase: this.phase,
      remainingMs: r,
      fixAgeMs: this.fix ? this.age(this.fix, now) : null,
      stale: this.fix !== null && p === null,
      accuracyM: p && this.fix ? this.fix.accuracy : null,
      sogKn: p ? (this.motion?.sogKt ?? null) : null,
      cog: p ? (this.motion?.cogDeg ?? null) : null,
      geometry: line ? lineGeometry(line) : null,
      bias: line && this.data.wind ? lineBias(line, this.data.wind, this.courseDir(line)) : null,
      toLine: l,
      // Before the countdown there is no time to compare with: only the side of the line matters
      status: l && r !== null ? startStatus(l, r / 1000) : null,
      ocs: this.phase === 'racing' && this.over,
      gun: this.gunOpen && this.data.blindGun && now - this.data.timer.gunAt! < UNKNOWN_AFTER_MS ? null : !p && doubt?.kind === 'unknown' ? { ...doubt, over: false } : doubt,
      boat: p?.at ?? null,
      leg,
      free: p ? this.freeView() : null,
      shifts,
      lift: this.liftNow(leg),
      low: this.lowNow(leg),
      ask: this.phase === 'racing' && this.approach.state === 'ask' ? (this.data.course.marks[this.data.leg] ?? null) : null,
      wrongSide: this.phase === 'racing' && this.approach.state === 'ask' ? this.approach.wrong : null,
      missedLine: this.phase === 'racing' && this.data.missedLine === 'seen' && this.data.startedAt === null && this.data.leg === 0
    };
  }
}
