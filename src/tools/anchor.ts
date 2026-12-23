/**
 * Anchor watch: the boat's GPS fixes against a swinging circle around the anchor. Pure logic (no
 * DOM, no timers): the UI feeds it fixes and clock ticks and turns its state into sound and words.
 * A single fix outside the circle can be GPS jitter, so dragging is confirmed by two in a row;
 * losing the GPS for a minute is an alarm too, since the watch is then blind.
 */
import { L } from '../i18n';
import type { KeyValueStorage } from '../state/storage';
import { haversine } from './geo';
import type { Fix } from './position';

/** What is out, noted when the watch starts. */
export interface AnchorLine {
  /** Chain or line veered, metres. */
  outM: number;
  /** Depth of the water, metres, and when it was read, ms. */
  depthM: number;
  readAt: number;
}

export interface Anchor {
  lat: number;
  lon: number;
  /** Swinging radius, metres. */
  radiusM: number;
  /** When it was set, ms. */
  setAt: number;
  /** Last time a position was judged, ms: after a reload, tells since when nothing was watched. */
  seenAt?: number;
  line?: AnchorLine;
}

/** A spell without any position: page frozen in the background, screen off, GPS lost, app closed. */
export interface Interruption {
  fromMs: number;
  toMs: number;
}

export type AnchorStatus = 'holding' | 'outside' | 'dragging' | 'no-signal';

export interface AnchorState {
  status: AnchorStatus;
  /** Distance from the anchor at the last fix, metres; null before the first fix. */
  distM: number | null;
  /** Accuracy of the last fix, metres. */
  accuracyM: number | null;
  /** True while the alarm should sound (dragging or no signal, not silenced). */
  alarm: boolean;
  /** Set when the last fix is too imprecise to judge a circle of this size. */
  imprecise: boolean;
}

export const RADII_M = [30, 50, 80, 120, 200] as const;
export const DEFAULT_RADIUS_M = 50;
/** No fix for this long: the watch is blind. */
export const STALE_MS = 60_000;
/** Fixes in a row outside the circle before the alarm. */
export const CONFIRM_FIXES = 2;
/** A silenced alarm sounds again after this long if the cause is still there. */
export const SILENCE_MS = 5 * 60_000;
const KEY = 'kornog.anchor';

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function loadAnchor(storage: KeyValueStorage | undefined): Anchor | null {
  try {
    const v = JSON.parse(storage?.getItem(KEY) ?? 'null') as Partial<Anchor> | null;
    if (v && finite(v.lat) && finite(v.lon) && finite(v.radiusM) && finite(v.setAt) && Math.abs(v.lat) <= 90 && Math.abs(v.lon) <= 180 && v.radiusM > 0) return { lat: v.lat, lon: v.lon, radiusM: v.radiusM, setAt: v.setAt, ...(finite(v.seenAt) ? { seenAt: v.seenAt } : {}), ...(v.line && finite(v.line.outM) && finite(v.line.depthM) && finite(v.line.readAt) ? { line: { outM: v.line.outM, depthM: v.line.depthM, readAt: v.line.readAt } } : {}) };
  } catch {
    // unreadable: no anchor
  }
  return null;
}

export function saveAnchor(storage: KeyValueStorage | undefined, a: Anchor | null): void {
  try {
    storage?.setItem(KEY, a ? JSON.stringify(a) : 'null');
  } catch {
    // storage full or blocked: the watch still works for this visit
  }
}

export interface WatchInputs {
  /** The GPS watch is open (not stopped, not refused). */
  gps: boolean;
  /** Age of the last position since the watch started; null before the first one. */
  fixAgeMs: number | null;
  /** The alarm can be heard right now. */
  sound: boolean;
  /** The screen is held on. */
  screenKept: boolean;
  imprecise: boolean;
  /** The boat is confirmed outside the circle. */
  outside: boolean;
}

export interface WatchHealth {
  /** blind: a dragging boat would go unnoticed. limited: watched, with a weakness. */
  level: 'watching' | 'limited' | 'blind' | 'dragging';
  text: string;
}

/** What the watch is worth right now, worst news first: it never claims to watch when it cannot. */
export function anchorHealth(i: WatchInputs): WatchHealth {
  if (!i.gps) return { level: 'blind', text: L('Mouillage NON surveillé : pas de position GPS.', 'Anchor NOT watched: no GPS position.') };
  if (i.fixAgeMs === null) return { level: 'blind', text: L('Mouillage pas encore surveillé : attente de la position GPS.', 'Anchor not watched yet: waiting for the GPS position.') };
  if (i.fixAgeMs > STALE_MS) return { level: 'blind', text: L(`Mouillage NON surveillé : GPS perdu depuis ${Math.floor(i.fixAgeMs / 60_000)} min.`, `Anchor NOT watched: GPS lost for ${Math.floor(i.fixAgeMs / 60_000)} min.`) };
  if (i.outside) return { level: 'dragging', text: L('Chasse : le bateau est hors du cercle.', 'Dragging: the boat is outside the circle.') };
  if (!i.sound) return { level: 'limited', text: L('Surveillé, mais SANS SON : le son de l’alarme est coupé.', 'Watched, but WITHOUT SOUND: the alarm sound is off.') };
  if (!i.screenKept) return { level: 'limited', text: L('Surveillé tant que l’écran reste allumé : réglez le verrouillage automatique sur « Jamais ».', 'Watched only while the screen stays on: set the phone’s auto-lock to “Never”.') };
  if (i.imprecise) return { level: 'limited', text: L('Surveillé, mais position imprécise : agrandissez le cercle.', 'Watched, but the position is not accurate: make the circle larger.') };
  return { level: 'watching', text: L('Mouillage surveillé', 'Anchor watched') };
}

export class AnchorWatch {
  anchor: Anchor | null = null;
  private lastFix: Fix | null = null;
  private outsideCount = 0;
  /** The cause that was silenced and when; a new cause, or the delay, brings the sound back. */
  private silenced: { status: AnchorStatus; at: number } | null = null;
  /** When the watch (re)started: the no-signal delay counts from here until the first fix. */
  private since = 0;
  /** Kept until the user has read it. */
  interruption: Interruption | null = null;
  state: AnchorState = { status: 'holding', distM: null, accuracyM: null, alarm: false, imprecise: false };

  set(anchor: Anchor): void {
    this.anchor = anchor;
    this.outsideCount = 0;
    this.silenced = null;
    this.lastFix = null;
    this.since = anchor.setAt;
    this.interruption = null;
    this.state = { status: 'holding', distM: null, accuracyM: null, alarm: false, imprecise: false };
  }

  /** « Ma position » started again (reload, restart): wait for fresh fixes before judging. */
  resume(nowMs: number): void {
    if (!this.anchor) return;
    this.noteGap(nowMs);
    this.lastFix = null;
    this.outsideCount = 0;
    this.silenced = null;
    this.since = nowMs;
    this.state = { status: 'holding', distM: null, accuracyM: null, alarm: false, imprecise: false };
  }

  /** Time since the last position judged, null when none came since the watch (re)started. */
  fixAgeMs(nowMs: number): number | null {
    return this.lastFix ? nowMs - this.lastFix.t : null;
  }

  acknowledge(): void {
    this.interruption = null;
  }

  private noteGap(nowMs: number): void {
    const seen = this.anchor?.seenAt ?? this.anchor?.setAt ?? nowMs;
    if (nowMs - seen > STALE_MS) this.interruption = { fromMs: this.interruption?.fromMs ?? seen, toMs: nowMs };
  }

  clear(): void {
    this.interruption = null;
    this.anchor = null;
    this.lastFix = null;
    this.outsideCount = 0;
    this.silenced = null;
    this.state = { status: 'holding', distM: null, accuracyM: null, alarm: false, imprecise: false };
  }

  setRadius(radiusM: number): void {
    if (this.anchor) this.anchor = { ...this.anchor, radiusM };
  }

  /**
   * Stops the sound for the current cause only: it comes back if the cause changes (GPS lost, then
   * back outside the circle) or after SILENCE_MS if it is still there.
   */
  silence(nowMs: number): void {
    this.silenced = { status: this.state.status, at: nowMs };
    this.state = { ...this.state, alarm: false };
  }

  update(fix: Fix, nowMs: number): AnchorState {
    if (!this.anchor) return this.state;
    this.noteGap(nowMs);
    this.anchor = { ...this.anchor, seenAt: nowMs };
    this.lastFix = fix;
    const distM = haversine(this.anchor, fix) * 1000;
    const outside = distM > this.anchor.radiusM;
    this.outsideCount = outside ? this.outsideCount + 1 : 0;
    return this.evaluate(nowMs, distM, fix.accuracy);
  }

  /** Clock tick: notices a GPS that has gone quiet. */
  tick(nowMs: number): AnchorState {
    if (!this.anchor) return this.state;
    return this.evaluate(nowMs, this.state.distM, this.state.accuracyM);
  }

  private evaluate(nowMs: number, distM: number | null, accuracyM: number | null): AnchorState {
    const a = this.anchor!;
    const lastT = this.lastFix?.t ?? this.since;
    let status: AnchorStatus;
    if (nowMs - lastT > STALE_MS) status = 'no-signal';
    else if (this.outsideCount >= CONFIRM_FIXES) status = 'dragging';
    else if (this.outsideCount > 0) status = 'outside';
    else status = 'holding';
    if (this.silenced && (this.silenced.status !== status || nowMs - this.silenced.at >= SILENCE_MS)) this.silenced = null;
    const alarm = (status === 'dragging' || status === 'no-signal') && !this.silenced;
    this.state = { status, distM, accuracyM, alarm, imprecise: accuracyM !== null && accuracyM > a.radiusM / 2 };
    return this.state;
  }
}
