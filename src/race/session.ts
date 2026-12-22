/**
 * The race in progress. Takes GPS fixes and the clock, keeps the state, and works out everything
 * the screens show in one snapshot. No DOM here: a scripted boat can sail a whole race in a test.
 */
import type { KeyValueStorage } from '../state/storage';
import type { LatLon } from '../tools/geo';
import { angleDiff, smoothAngle } from '../tools/nav-math';
import type { Polar, SailSettings } from '../tools/polars';
import type { Fix, Motion } from '../tools/position';
import { courseOptions, hasTwoEnds, MARK_KINDS, markTarget, midpoint, trackRounding, type Course, type CourseMark, type Rounding } from './course';
import { timeToLayline, solveLaylines, type LaylineInput, type LaylineSolution, type ToLayline } from './laylines';
import { crossingFraction, lineBias, lineGeometry, startStatus, toLine, type LineBias, type LineEndId, type LineGeometry, type StartLine, type StartStatus, type ToLine } from './line';
import { bearingTo, distanceM, MS_PER_KN, norm360, offset } from './plane';
import { loadRace, RACE_KEY, RaceTrack, writeJson, type RaceData, type RaceSettings, type RaceWind } from './store';
import { TackWatch } from './tack-watch';
import { performance, targetsFor, throughWater, type Motion2, type Performance, type Targets } from './targets';
import { addMinutes, dueSignals, remainingMs, startTimer, syncTimer, type SequenceId, type Signal } from './timer';
import { liftDeg, shiftStats, tackOf, twdFromHeading, twdFromTacks, type ShiftStats, type Tack, type TackWind } from './wind';

/** Without a fix for this long, positions are not shown any more. */
export const STALE_MS = 5000;
/** A phone gives its position about this late: what the boat covers meanwhile is part of the error. */
const GPS_LATENCY_S = 0.5;
/** Passing this close to a mark counts as rounding it. */
const ROUNDING_M = 60;
const SMOOTHING = 0.35;
const MAX_LOG = 500;
/** Close-hauled: within this of the best angle. */
const CLOSE_HAULED_DEG = 15;
export const SIGMA_MANUAL = 5;
export const SIGMA_TACKS = 4;
const MIN_KN = 0.8;
const ABANDONED_MS = 6 * 3_600_000;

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
  /** Speed toward the mark over the ground, knots. */
  vmcKn: number | null;
}

export interface Lift {
  /** Positive when the wind lifts this tack against the mean. */
  deg: number;
  /** The tacking angle was measured, not taken from the polar. */
  measured: boolean;
}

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
  /** Over at the gun by more than the GPS error, and not back since. */
  ocs: boolean;
  /** Where the bow crosses the line on this course, for the drawing. */
  boat: LatLon | null;
  leg: LegView | null;
  shifts: ShiftStats | null;
  lift: Lift | null;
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
  private fix: Fix | null = null;
  private motion: Motion | null = null;
  private receivedAt = 0;
  private smooth: { cog: number; kn: number } | null = null;
  private lastTick: number;
  private rounding: Rounding = { minM: Infinity, rounded: false };
  private tacks = new TackWatch();
  private backBehind = false;

  constructor(private deps: SessionDeps) {
    this.data = loadRace(deps.storage);
    this.track = new RaceTrack(deps.storage);
    this.lastTick = deps.now();
  }

  subscribe(l: () => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private set(patch: Partial<RaceData>): void {
    this.data = { ...this.data, ...patch };
    writeJson(this.deps.storage, RACE_KEY, this.data);
    for (const l of this.listeners) l();
  }

  /** Everything to storage now (page hidden or closed). */
  save(): void {
    writeJson(this.deps.storage, RACE_KEY, this.data);
    this.track.save();
  }

  get phase(): Phase {
    const r = remainingMs(this.data.timer, this.deps.now());
    return r === null ? 'idle' : this.data.finishedAt !== null ? 'finished' : r > 0 ? 'countdown' : 'racing';
  }

  /* ---------------------------------------------------------------- sailor's actions */

  /** Starts (or starts again, after a recall) the sequence at its first signal. */
  start(sequence: SequenceId = this.data.timer.sequence, freeMin = this.data.timer.freeMin): void {
    const now = this.deps.now();
    // The first signal is this very moment: let the next tick give it
    this.lastTick = now - 1;
    this.backBehind = false;
    this.tacks = new TackWatch();
    this.rounding = { minM: Infinity, rounded: false };
    this.set({ timer: startTimer(sequence, freeMin, now), atGun: null, startedAt: null, finishedAt: null, events: [], leg: 0 });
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
    this.set({ timer: { ...this.data.timer, gunAt: null }, atGun: null, startedAt: null, finishedAt: null, events: [], leg: 0 });
  }

  /** Puts a line end where the boat is now; false without a recent position. */
  ping(end: LineEndId): boolean {
    const p = this.position();
    if (!p) return false;
    this.set({ line: { ...this.data.line, [end]: { ...p.at, acc: this.fix!.accuracy, at: this.deps.now(), by: 'gps' } } });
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

  setCourse(course: Course): void {
    this.rounding = { minM: Infinity, rounded: false };
    this.set({ course, leg: Math.min(this.data.leg, Math.max(0, course.marks.length - 1)) });
  }

  /** Next or previous mark by hand. */
  moveLeg(delta: 1 | -1): void {
    const leg = Math.min(this.data.course.marks.length - 1, Math.max(0, this.data.leg + delta));
    this.rounding = { minM: Infinity, rounded: false };
    if (leg >= 0 && leg !== this.data.leg) this.set({ leg, finishedAt: null });
  }

  finish(): void {
    const t = this.deps.now();
    if (this.phase === 'racing') this.set({ finishedAt: t, events: [...this.data.events, { t, kind: 'finish', label: 'Arrivée' }] });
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
    const wind: RaceWind = { ...w, twd: norm360(w.twd), at };
    const last = this.data.log[this.data.log.length - 1];
    // Steppers fire several times for one reading: keep the last of a minute
    const same = last && last.source === w.source && w.source === 'manual' && at - last.t < 60_000;
    const log = [...(same ? this.data.log.slice(0, -1) : this.data.log), { t: at, twd: wind.twd, twsKn: wind.twsKn, source: w.source }];
    this.set({ wind, log: w.source === 'forecast' ? this.data.log : log.slice(-MAX_LOG) });
  }

  /** The forecast only fills in what the sailor has not measured. */
  setForecast(f: { twd: number; twsKn: number; sigma: number }): void {
    const w = this.data.wind;
    if (!w || w.source === 'forecast') this.setWind({ ...f, source: 'forecast' });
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

  clearLog(): void {
    this.set({ log: [] });
  }

  setCurrent(current: RaceData['current']): void {
    this.set({ current });
  }

  /** Clears the track, the wind log and the start; line, course and settings stay. */
  newRace(): void {
    this.track.clear();
    this.set({ log: [] });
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
    const gun = this.data.timer.gunAt;
    if (gun !== null && this.lastTick < gun && now >= gun && now - gun < 3000) this.noteGun();
    this.lastTick = now;
    return due;
  }

  private noteGun(): void {
    const l = this.toLine();
    this.set({ atGun: l ? { distM: l.distM, sigmaM: l.sigmaM } : null });
  }

  /* ---------------------------------------------------------------- GPS */

  onFix(fix: Fix, motion: Motion): void {
    const now = this.deps.now();
    const prev = this.fix;
    this.fix = fix;
    this.motion = motion;
    this.receivedAt = now;
    if (motion.cogDeg !== null && motion.sogKt !== null) this.smooth = { cog: smoothAngle(this.smooth?.cog ?? null, motion.cogDeg, SMOOTHING), kn: this.smooth ? this.smooth.kn + (motion.sogKt - this.smooth.kn) * SMOOTHING : motion.sogKt };
    else this.smooth = null;
    const phase = this.phase;
    if (phase === 'countdown' || phase === 'racing') this.track.add(fix);
    // Before the gun boats luff, wait and reach along the line: only the race is sailed close-hauled
    const wind = phase !== 'racing' ? null : this.tacks.add(fix.t, motion.cogDeg, motion.sogKt, this.data.wind?.twd ?? null, this.tackingAngle());
    if (wind) this.applyTacks(wind);
    if (phase === 'racing') this.follow(prev, fix);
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
    this.motion = null;
    this.smooth = null;
  }

  /** Start crossing, marks and finish, as the boat passes them. */
  private follow(prev: Fix | null, fix: Fix): void {
    const line = this.line;
    const gun = this.data.timer.gunAt!;
    if (this.data.startedAt === null && line) {
      const l = this.toLine();
      if (l && l.distM > 0) this.backBehind = true;
      const f = prev && prev.t >= gun - 2000 ? crossingFraction(prev, fix, line.pin, line.committee) : null;
      if (f !== null && prev && l && l.distM <= 0) {
        const t = Math.max(gun, prev.t + (fix.t - prev.t) * f);
        this.set({ startedAt: t, events: [...this.data.events, { t, kind: 'start', label: 'Départ' }] });
        return;
      }
    }
    const mark = this.data.course.marks[this.data.leg];
    if (!mark) return;
    const places = courseOptions(mark);
    if (!places.length) return;
    const last = this.data.leg === this.data.course.marks.length - 1;
    if (hasTwoEnds(mark.kind) && mark.kind === 'finish' && places.length === 2) {
      const f = prev ? crossingFraction(prev, fix, places[0], places[1]) : null;
      // The finish can be the start line: a course of a finish alone needs the start behind it
      if (f !== null && (this.data.leg > 0 || (this.data.startedAt !== null && fix.t - this.data.startedAt > 60_000))) this.passed(mark, prev!.t + (fix.t - prev!.t) * f, true);
      return;
    }
    this.rounding = trackRounding(this.rounding, Math.min(...places.map((p) => distanceM(fix, p))), ROUNDING_M);
    if (this.rounding.rounded) this.passed(mark, fix.t, last);
  }

  private passed(mark: CourseMark, t: number, last: boolean): void {
    this.rounding = { minM: Infinity, rounded: false };
    const kind = mark.kind === 'finish' || last ? 'finish' : 'mark';
    const events = [...this.data.events, { t, kind, label: MARK_KINDS[mark.kind] } as const];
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

  /** Position now: the last fix carried forward on its course; null when too old. */
  private position(): { at: LatLon; acc: number } | null {
    const f = this.fix;
    if (!f) return null;
    const age = this.deps.now() - this.receivedAt;
    if (age > STALE_MS) return null;
    const cog = this.motion?.cogDeg ?? null;
    const ms = (this.motion?.sogKt ?? 0) * MS_PER_KN;
    const at = cog === null ? { lat: f.lat, lon: f.lon } : offset(f, cog, (ms * Math.max(0, age)) / 1000);
    return { at, acc: Math.hypot(f.accuracy, ms * GPS_LATENCY_S) };
  }

  private toLine(): ToLine | null {
    const line = this.line;
    const p = this.position();
    if (!line || !p) return null;
    return toLine(line, { ...p.at, acc: p.acc, cog: this.motion?.cogDeg ?? null, sogKt: this.motion?.sogKt ?? null }, this.data.settings.bowM, this.courseDir(line));
  }

  /** Inputs of the laylines to the active mark, shared by the readouts and the map. */
  laylineInput(boat: LatLon): LaylineInput | null {
    const w = this.data.wind;
    const mark = this.activeMark();
    if (!w || !mark) return null;
    const t = this.targets(boat, mark.target);
    if (!t || t.mode === 'reach' || t.speedKn < 0.3) return null;
    // Beating, the tacking angle measured on the water beats the polar's
    const angle = t.mode === 'beat' && this.data.tackAngle ? this.data.tackAngle / 2 : t.twa;
    return { boat, mark: mark.target, twd: w.twd, angle, speedKn: t.speedKn, current: this.data.current };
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
    return targetsFor(polar, sail, w.twsKn, angleDiff(bearingTo(from, to), w.twd));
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
    return {
      index: this.data.leg,
      count: this.data.course.marks.length,
      ...active,
      distM: distanceM(boat, active.target),
      bearing,
      twaToMark: w ? angleDiff(bearing, w.twd) : null,
      tack,
      targets,
      perf: targets && water && w?.twsKn != null ? performance(polar, sail, w.twsKn, targets, water, w.twd) : null,
      solution: input ? solveLaylines(input) : null,
      layline: input && tack && w ? timeToLayline(input, tack, w.sigma) : null,
      vmcKn: moving ? moving.kn * Math.cos((angleDiff(moving.cog, bearing) * Math.PI) / 180) : null
    };
  }

  /** This tack against the mean wind, read from the heading when close-hauled. */
  private liftNow(leg: LegView | null, shifts: ShiftStats | null): Lift | null {
    const moving = this.smooth;
    if (!shifts || !moving || moving.kn < MIN_KN || !leg?.tack || leg.targets?.mode !== 'beat' || !leg.perf) return null;
    const measured = this.data.tackAngle !== null;
    const half = measured ? this.data.tackAngle! / 2 : leg.targets.twa;
    if (Math.abs(leg.perf.twa - half) > CLOSE_HAULED_DEG) return null;
    const water = throughWater(moving.cog, moving.kn, this.data.current);
    return { deg: liftDeg(leg.tack, twdFromHeading(water.dir, leg.tack, half), shifts.mean), measured };
  }

  snapshot(): Snapshot {
    const now = this.deps.now();
    const line = this.line;
    const p = this.position();
    const r = remainingMs(this.data.timer, now);
    const l = this.toLine();
    const leg = p ? this.legView(p.at) : null;
    const shifts = shiftStats(this.data.log);
    const g = this.data.atGun;
    return {
      now,
      phase: this.phase,
      remainingMs: r,
      fixAgeMs: this.fix ? now - this.receivedAt : null,
      stale: this.fix !== null && p === null,
      accuracyM: p && this.fix ? this.fix.accuracy : null,
      sogKn: p ? (this.motion?.sogKt ?? null) : null,
      cog: p ? (this.motion?.cogDeg ?? null) : null,
      geometry: line ? lineGeometry(line) : null,
      bias: line && this.data.wind ? lineBias(line, this.data.wind) : null,
      toLine: l,
      // Before the countdown there is no time to compare with: only the side of the line matters
      status: l && r !== null ? startStatus(l, r / 1000) : null,
      ocs: this.phase === 'racing' && this.data.startedAt === null && g !== null && g.distM < -g.sigmaM && !this.backBehind,
      boat: p?.at ?? null,
      leg,
      shifts,
      lift: this.liftNow(leg, shifts)
    };
  }
}
