/**
 * Live position ("Ma position"): the device's GPS through navigator.geolocation, drawn as a boat
 * on the map with its accuracy circle, course arrow, speed and course over ground, and an optional
 * follow mode. Everything stays in the browser: the position is never sent anywhere and never put
 * in the shared link.
 */
import { L, LOCALE } from '../i18n';
import * as maplibregl from 'maplibre-gl';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { LOCATION_HELP } from './location-help';
import type { AppContext } from '../app';
import { compass, KN_PER_MS } from '../data/units';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { Framing } from '../map/frame-points';
import { bearing, haversine, rad } from './geo';
import { TurnBackControl } from '../ui/turn-back-ui';

/** iOS asks twice, for Safari then for the site: one refusal blocks everything, silently, from then on. */
/** Below this speed (about 1 kn) a course is GPS jitter, not a heading. */
export const MOVING_MS = 0.5;

/** A phone at rest may send nothing more: past this age the position is asked for again. */
const QUIET_MS = 8000;
const ASK_TIMEOUT_MS = 4000;
/** Close enough to know the place around the boat. */
const FOLLOW_ZOOM = 10;
/** After this long, the zoom is the sailor's own. */
const CLOSE_IN_MS = 5000;
/** A watch opened again for nothing is left alone longer than its own timeout, or it could never say the GPS is lost. */
const REOPEN_MS = 30_000;

export interface Fix {
  lat: number;
  lon: number;
  /** Timestamp, ms. */
  t: number;
  /** Radius of the 68 % confidence circle, metres. */
  accuracy: number;
  /** Device-reported ground speed, m/s. */
  speed: number | null;
  /** Device-reported heading, degrees true. */
  heading: number | null;
}

export interface Motion {
  /** Speed over ground in knots. */
  sogKt: number | null;
  /** Course over ground in degrees true, null when stopped or unknown. */
  cogDeg: number | null;
  moving: boolean;
  source: 'device' | 'computed' | 'none';
}

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** SOG and COG of a fix: the device's own values when it gives them, else computed from the previous fix. */
export function motionFromFix(fix: Fix, prev: Fix | null): Motion {
  let ms: number | null = null;
  let source: Motion['source'] = 'none';
  if (finite(fix.speed) && fix.speed >= 0) {
    ms = fix.speed;
    source = 'device';
  } else if (prev && fix.t > prev.t) {
    ms = (haversine(prev, fix) * 1000) / ((fix.t - prev.t) / 1000);
    source = 'computed';
  }
  if (ms === null) return { sogKt: null, cogDeg: null, moving: false, source: 'none' };
  const moving = ms >= MOVING_MS;
  let cog: number | null = null;
  if (moving) {
    if (finite(fix.heading) && fix.heading >= 0 && fix.heading <= 360) cog = fix.heading % 360;
    else if (prev && fix.t > prev.t && haversine(prev, fix) > 0) cog = bearing(prev, fix);
  }
  return { sogKt: ms * KN_PER_MS, cogDeg: cog, moving, source };
}

/** French wording of a GeolocationPositionError code, with what to do about it. */
export function errorMessage(code: number): string {
  switch (code) {
    case 1:
      return L(`Position refusée. ${LOCATION_HELP}`, `Position refused. ${LOCATION_HELP}`);
    case 2:
      return L('Position indisponible : pas de signal GPS ni de réseau pour le moment. Kornog réessaie tout seul.', 'Position unavailable: no GPS or network signal at the moment. Kornog keeps trying by itself.');
    case 3:
      return L('La position met trop de temps à arriver (délai dépassé). Kornog continue d’essayer ; sortez à l’air libre si vous êtes à l’intérieur.', 'The position is taking too long to arrive (timed out). Kornog keeps trying; go out into the open if you are indoors.');
    default:
      return L('La position n’a pas pu être lue. Relancez « Ma position ».', 'The position could not be read. Start “My position” again.');
  }
}

export type LiveStatus = 'off' | 'locating' | 'active' | 'error';

export interface LiveState {
  status: LiveStatus;
  fix: Fix | null;
  motion: Motion | null;
  error: string | null;
  following: boolean;
  wakeLock: boolean;
}

const nf = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const formatSog = (m: Motion | null) => (m?.sogKt == null ? '—' : L(`${nf.format(m.sogKt)} nd`, `${nf.format(m.sogKt)} kn`));
export const formatCog = (m: Motion | null) => (m?.cogDeg == null ? '—' : `${String(Math.round(m.cogDeg) % 360).padStart(3, '0')}°`);

/** Metres covered by one CSS pixel at a latitude and zoom (512 px tiles). */
export function metersPerPixel(lat: number, zoom: number): number {
  return (78_271.517 * Math.cos(rad(lat))) / 2 ** zoom;
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Vertical shift (px, down positive) that puts the boat in the middle of what the panels leave free. */
export function freeOffset(view: Box, panels: Box[]): number {
  const cx = (view.left + view.right) / 2;
  const cy = (view.top + view.bottom) / 2;
  let top = view.top;
  let bottom = view.bottom;
  for (const p of panels) {
    if (p.bottom - p.top < 1 || p.left > cx || p.right < cx) continue;
    if ((p.top + p.bottom) / 2 < cy) top = Math.max(top, p.bottom);
    else bottom = Math.min(bottom, p.top);
  }
  return bottom - top > 40 ? (top + bottom) / 2 - cy : 0;
}

/**
 * The GPS watch and its map marker. `state` is what the readout and the cockpit view show; it is
 * never persisted or transmitted.
 */
export class LivePosition {
  state: LiveState = { status: 'off', fix: null, motion: null, error: null, following: false, wakeLock: false };
  private listeners = new Set<(s: LiveState) => void>();
  private watchId: number | null = null;
  private marker: maplibregl.Marker | null = null;
  private boat: HTMLElement | null = null;
  private accuracyEl: HTMLElement | null = null;
  private arrow: SVGElement | null = null;
  private lock: WakeLockSentinel | null = null;
  private prev: Fix | null = null;
  /** The open watch asks for a network position, not the GPS. */
  private coarse = false;
  /** The GPS has answered since start: later gaps are waited out, not replaced by a rough position. */
  private gpsSeen = false;
  private preciseTimer: ReturnType<typeof setTimeout> | undefined;
  private quietTimer: ReturnType<typeof setInterval> | undefined;
  /** When the position was last asked for, while the answer is awaited. */
  private askedAt = 0;
  /** This phone lets questions go unanswered while the watch is open. */
  private deaf = false;
  private reopenedAt = 0;
  /** The watch open now has given a position. */
  private heard = false;
  /** An anchor is down: ending a navigation or a race must not stop its watch. */
  anchored = false;
  /** « Rentrer avant », set by the live controls: one goal, shown by each screen used under way. */
  turnBack: TurnBackControl | null = null;
  /**
   * Opens the anchor tool: how much chain (for the place given, else the one chosen or the boat's),
   * or the watch when an anchor is down. Set by the anchor controls.
   */
  openAnchor: ((at?: { lat: number; lon: number }) => void) | null = null;
  /** Panels drawn over the map, so that the boat followed stays in sight. */
  readonly covers = new Set<HTMLElement>();
  /** Map bearing to apply when following (set by the navigation mode for "cap en haut"); null keeps the map's own. */
  mapBearing: number | null = null;
  private framing_: Framing | null = null;
  /** Holds the map on a few places, the boat among them, in place of following it; null without a map. */
  get framing(): Framing | null {
    return this.map && (this.framing_ ??= new Framing(this.map, () => this.ctx.settings.reducedMotion()));
  }
  private cog: number | null = null;
  /** The zoom the map is on its way to since the first position: a move that names no zoom would stop it there. */
  private closeIn: { zoom: number; until: number } | null = null;
  private onRotate = () => this.rotateArrow();
  private onMoveStart = (e: { originalEvent?: unknown }) => {
    // A move the user made (drag, wheel, keys) ends follow mode; our own easeTo has no original event
    if (e.originalEvent && this.state.following) this.setFollowing(false);
  };
  private onZoom = () => this.sizeAccuracy();
  private onVisible = () => {
    if (document.visibilityState === 'visible' && this.state.wakeLock && !this.lock) void this.acquire();
  };

  constructor(private ctx: AppContext, private map: MapLibreMap | null) {}

  get supported(): boolean {
    return typeof navigator !== 'undefined' && 'geolocation' in navigator;
  }

  get wakeLockSupported(): boolean {
    return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  }

  subscribe(l: (s: LiveState) => void): () => void {
    this.listeners.add(l);
    l(this.state);
    return () => this.listeners.delete(l);
  }

  private set(patch: Partial<LiveState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l(this.state);
  }

  setAnchored(on: boolean): void {
    if (this.anchored === on) return;
    this.anchored = on;
    this.set({});
  }

  get offset(): [number, number] {
    if (!this.map) return [0, 0];
    return [0, freeOffset(this.map.getContainer().getBoundingClientRect(), [...this.covers, ...document.querySelectorAll<HTMLElement>('.notices')].map((el) => el.getBoundingClientRect()))];
  }

  start(): void {
    if (!this.supported) return;
    // A watch that only ever failed is still open: asking again must really ask again
    if (this.watchId !== null) {
      if (this.state.status !== 'error') return;
      this.teardown();
    }
    this.set({ status: 'locating', error: null });
    this.gpsSeen = false;
    this.watch(true);
    this.quietTimer = setInterval(() => this.askIfQuiet(), 2000);
    this.map?.on('movestart', this.onMoveStart);
    this.map?.on('zoom', this.onZoom);
    this.map?.on('rotate', this.onRotate);
    document.addEventListener('visibilitychange', this.onVisible);
    this.ctx.announce(L('Position en cours de recherche.', 'Looking for your position.'));
  }

  /**
   * Open the watch. Without the GPS chip (`precise` false) the position comes from Wi-Fi and mobile
   * networks: hundreds of metres off, but it exists indoors and on computers, where a precise
   * request often ends in "unavailable".
   */
  private watch(precise: boolean): void {
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    clearTimeout(this.preciseTimer);
    this.preciseTimer = undefined;
    this.coarse = !precise;
    this.heard = false;
    this.watchId = navigator.geolocation.watchPosition(
      (p) => {
        this.heard = true;
        if (precise) this.gpsSeen = true;
        // A network position is a stopgap: give the GPS another chance soon
        else this.preciseTimer ??= setTimeout(() => this.watch(true), 45_000);
        this.onFix(p);
      },
      (e) => this.onError(e),
      precise ? { enableHighAccuracy: true, maximumAge: 1000, timeout: 20_000 } : { enableHighAccuracy: false, maximumAge: 60_000, timeout: 20_000 }
    );
  }

  /** At anchor or in port the watch can stay silent for minutes, which must not pass for a lost GPS. */
  private askIfQuiet(): void {
    const fix = this.state.fix;
    const now = Date.now();
    // A question the phone dropped, in the background for instance, must not block the next ones
    if (now - this.askedAt < ASK_TIMEOUT_MS + 2000 || this.coarse || !fix || now - fix.t < QUIET_MS) return;
    if (this.deaf) return this.reopen(now);
    this.askedAt = now;
    navigator.geolocation.getCurrentPosition(
      (p) => {
        this.askedAt = 0;
        if (this.watchId !== null && this.state.fix && p.timestamp > this.state.fix.t) this.onFix(p);
      },
      // The open watch reports the errors. Safari on iPhone may answer no question while it watches a phone at rest
      () => {
        this.askedAt = 0;
        // The next tick opens the watch again: opened from here, Safari gives it nothing
        if (this.watchId !== null && !this.coarse && this.state.fix === fix) this.deaf = true;
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: ASK_TIMEOUT_MS }
    );
  }

  /** A watch opened anew gives the position of the moment, which a phone at rest no longer sends by itself. */
  private reopen(now: number): void {
    if (!this.heard && now - this.reopenedAt < REOPEN_MS) return;
    this.reopenedAt = now;
    this.watch(true);
  }

  /** `byUser`: asked on the position panel itself, the only way to stop it while an anchor is watched. */
  stop(byUser = false): void {
    if (this.anchored && !byUser) return;
    this.teardown();
    this.set({ status: 'off', fix: null, motion: null, error: null, following: false, wakeLock: false });
    this.ctx.announce(L('Position arrêtée.', 'Position stopped.'));
  }

  private teardown() {
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    clearTimeout(this.preciseTimer);
    this.preciseTimer = undefined;
    clearInterval(this.quietTimer);
    this.askedAt = 0;
    this.reopenedAt = 0;
    this.map?.off('movestart', this.onMoveStart);
    this.map?.off('zoom', this.onZoom);
    this.map?.off('rotate', this.onRotate);
    this.mapBearing = null;
    this.closeIn = null;
    document.removeEventListener('visibilitychange', this.onVisible);
    this.marker?.remove();
    this.marker = null;
    this.boat = null;
    this.prev = null;
    void this.release();
  }

  setFollowing(on: boolean): void {
    if (!on) this.closeIn = null;
    else if (this.state.fix) this.comeTo(this.state.fix);
    this.set({ following: on });
  }

  /** Brings the boat to its place on the map, and goes on with the zoom under way. */
  private comeTo(at: { lat: number; lon: number }, bearing: number | null = null) {
    const map = this.map;
    if (!map) return;
    if (this.closeIn && (map.getZoom() >= this.closeIn.zoom || Date.now() > this.closeIn.until)) this.closeIn = null;
    map.easeTo({
      center: [at.lon, at.lat],
      offset: this.offset,
      duration: this.ctx.settings.reducedMotion() ? 0 : this.closeIn ? 800 : 500,
      ...(this.closeIn ? { zoom: this.closeIn.zoom } : {}),
      ...(bearing !== null ? { bearing } : {})
    });
  }

  async setWakeLock(on: boolean, byUser = false): Promise<void> {
    if (!on && this.anchored && !byUser) return;
    if (on) {
      this.set({ wakeLock: true });
      await this.acquire();
    } else {
      this.set({ wakeLock: false });
      await this.release();
    }
  }

  private async acquire() {
    if (!this.wakeLockSupported) {
      this.set({ wakeLock: false });
      return;
    }
    try {
      const lock = await navigator.wakeLock.request('screen');
      this.lock = lock;
      lock.addEventListener('release', () => {
        if (this.lock !== lock) return;
        this.lock = null;
        // Released by the system in front of the user (battery saver). A hidden page takes it back when shown.
        if (document.visibilityState === 'visible') this.set({ wakeLock: false });
      });
    } catch {
      // Refused (battery saver, hidden tab): the toggle goes back off so it never lies
      this.lock = null;
      this.set({ wakeLock: false });
    }
  }

  private async release() {
    const lock = this.lock;
    this.lock = null;
    try {
      await lock?.release();
    } catch {
      // already released
    }
  }

  private onFix(p: GeolocationPosition) {
    const c = p.coords;
    const fix: Fix = { lat: c.latitude, lon: c.longitude, t: p.timestamp, accuracy: c.accuracy, speed: c.speed, heading: c.heading };
    const motion = motionFromFix(fix, this.prev);
    this.prev = fix;
    const first = this.state.fix === null;
    this.set({ status: 'active', fix, motion, error: null });
    this.drawMarker(fix, motion);
    if (first) this.ctx.announce(L('Position trouvée.', 'Position found.'));
    if (first && !this.framing_?.active) {
      this.closeIn = { zoom: FOLLOW_ZOOM, until: Date.now() + CLOSE_IN_MS };
      this.comeTo(fix);
      this.set({ following: true });
    } else if (this.state.following) this.comeTo(fix, this.mapBearing);
  }

  private onError(e: GeolocationPositionError) {
    const message = errorMessage(e.code);
    const said = this.state.error;
    // At rest the watch times out for want of news, and a phone may miss one position: after one this recent, the GPS is not lost
    if (e.code !== 1 && this.state.fix && Date.now() - this.state.fix.t < REOPEN_MS) return;
    if (e.code !== 1 && !this.coarse && !this.gpsSeen) {
      this.watch(false);
      return;
    }
    if (e.code === 1) {
      // A refusal ends the watch; "unavailable" and "timeout" keep it running and recover on their own
      this.teardown();
      this.set({ status: 'error', error: message, following: false, wakeLock: false, fix: null, motion: null });
    } else {
      this.set({ status: this.state.fix ? 'active' : 'error', error: message });
    }
    if (message !== said) this.ctx.announce(message);
  }

  private ensureMarker() {
    if (this.marker || !this.map) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '-12 -16 24 32');
    svg.setAttribute('class', 'boat__arrow');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = '<path d="M0 -13 L8 11 L0 6 L-8 11 Z"/>';
    this.arrow = svg;
    this.accuracyEl = h('span.boat__accuracy', { 'aria-hidden': 'true' });
    this.boat = h('div.boat', { role: 'img', 'aria-label': L('Ma position', 'My position') }, this.accuracyEl, h('span.boat__dot', { 'aria-hidden': 'true' }), svg);
    this.marker = new maplibregl.Marker({ element: this.boat, anchor: 'center' }).setLngLat([0, 0]).addTo(this.map);
  }

  private drawMarker(fix: Fix, motion: Motion) {
    this.ensureMarker();
    if (!this.marker || !this.boat) return;
    this.marker.setLngLat([fix.lon, fix.lat]);
    const showArrow = motion.moving && motion.cogDeg !== null;
    this.boat.classList.toggle('boat--moving', showArrow);
    this.cog = motion.cogDeg;
    this.rotateArrow();
    this.sizeAccuracy();
  }

  /** The arrow shows the course on the screen: the map's own rotation (cap en haut) is taken off. */
  private rotateArrow() {
    if (this.arrow && this.cog !== null) this.arrow.style.transform = `rotate(${this.cog - (this.map?.getBearing() ?? 0)}deg)`;
  }

  private sizeAccuracy() {
    const fix = this.state.fix;
    if (!fix || !this.map || !this.accuracyEl) return;
    const px = (2 * fix.accuracy) / metersPerPixel(fix.lat, this.map.getZoom());
    // Never larger than the screen
    const size = Math.min(2000, Math.max(0, px));
    this.accuracyEl.style.width = `${size}px`;
    this.accuracyEl.style.height = `${size}px`;
  }
}

const ANCHOR_ICON = '<circle cx="12" cy="5" r="2"/><path d="M12 7v13M8 11h8M4 14c.5 3.5 3.6 6 8 6s7.5-2.5 8-6"/>';

/**
 * The toolbar buttons (follow the position, anchor alarm) and the small readout (speed, course,
 * follow, screen on, stop), folded to one line on phones so the map stays visible. The readout is
 * only present while a position is wanted or an anchor is down.
 */
export function createLiveControls(ctx: AppContext, live: LivePosition): { button: DocumentFragment; readout: HTMLElement } {
  live.turnBack = new TurnBackControl(ctx, live);
  const titled = (text: string) => (live.supported ? text : L('La localisation n’est pas disponible sur cet appareil', 'Location is not available on this device'));
  const button = h(
    'button.btn.btn--icon.surface',
    {
      type: 'button',
      'aria-label': L('Suivre ma position', 'Follow my position'),
      title: titled(L('Suivre ma position', 'Follow my position')),
      'aria-pressed': 'false',
      'data-testid': 'live-position',
      disabled: !live.supported,
      onclick: () => {
        if (live.state.status === 'off' || live.state.status === 'error') live.start();
        else if (live.anchored) setCollapsed(false);
        else live.stop();
      }
    },
    icon(ICONS.locate)
  );
  const anchorButton = h(
    'button.btn.btn--icon.surface',
    {
      type: 'button',
      'aria-label': L('Mouillage : chaîne et alarme', 'Anchoring: chain and alarm'),
      title: L('Mouillage : chaîne et alarme', 'Anchoring: chain and alarm'),
      'aria-pressed': 'false',
      'data-testid': 'anchor-open',
      onclick: () => live.openAnchor?.()
    },
    icon(ANCHOR_ICON)
  );

  const status = h('p.live__status', { role: 'status' });
  const sog = h('span.live__value', { 'data-testid': 'live-sog' });
  const cog = h('span.live__value', { 'data-testid': 'live-cog' });
  const accuracy = h('span.live__sub');
  const error = h('p.live__error', { role: 'alert', hidden: true });
  const follow = h('button.btn.live__btn', { type: 'button', 'aria-pressed': 'false', onclick: () => live.setFollowing(!live.state.following) }, L('Suivre', 'Follow'));
  const stop = h('button.btn.live__btn', { type: 'button', onclick: () => live.stop(true) }, L('Arrêter', 'Stop'));
  const retry = h('button.btn.live__btn', { type: 'button', hidden: true, onclick: () => (live.stop(true), live.start()) }, L('Réessayer', 'Try again'));
  const anchorShortcut = h('button.btn.btn--icon.live__icon', { type: 'button', 'aria-label': L('Ouvrir le mouillage', 'Open the anchor watch'), title: L('Mouillage', 'Anchor'), onclick: () => live.openAnchor?.() }, icon(ANCHOR_ICON));
  const toggle = h('button.btn.btn--icon.live__icon.live__toggle', { type: 'button', 'data-testid': 'live-toggle', onclick: () => setCollapsed(!readout.classList.contains('is-collapsed')) }, icon(ICONS.chevron));

  const readout = h(
    'section.live.surface',
    { hidden: true, 'aria-label': L('Ma position', 'My position') },
    h(
      'div.live__head',
      null,
      h('dl.live__grid', null, h('div', null, h('dt', null, L('Vitesse fond', 'Speed over ground')), h('dd', null, sog)), h('div', null, h('dt', null, L('Cap fond', 'Course over ground')), h('dd', null, cog))),
      status,
      anchorShortcut,
      toggle
    ),
    accuracy,
    error,
    h('div.live__actions', null, follow, retry, stop),
    live.turnBack.view('live-turn-back'),
    h('p.live__privacy', null, L('Votre position reste sur cet appareil : Kornog ne l’envoie nulle part.', 'Your position stays on this device: Kornog sends it nowhere.'))
  );
  function setCollapsed(on: boolean) {
    readout.classList.toggle('is-collapsed', on);
    toggle.setAttribute('aria-expanded', String(!on));
    toggle.setAttribute('aria-label', on ? L('Afficher les détails de la position', 'Show the position details') : L('Réduire le panneau de position', 'Collapse the position panel'));
    // The free part of the map changed: bring the boat back into it
    if (live.state.following) live.setFollowing(true);
  }
  setCollapsed(window.matchMedia?.('(max-width: 899px), (max-height: 500px)').matches ?? false);
  readout.addEventListener('live:expand', () => setCollapsed(false));

  live.subscribe((s) => {
    const on = s.status !== 'off';
    button.setAttribute('aria-pressed', String(on));
    anchorButton.setAttribute('aria-pressed', String(live.anchored));
    readout.hidden = !on && !live.anchored;
    readout.dataset.gps = s.status;
    readout.classList.toggle('is-anchored', live.anchored);
    status.textContent = s.status === 'locating' ? L('Recherche de la position…', 'Looking for the position…') : s.status === 'active' ? L('Position active', 'Position on') : s.status === 'error' ? L('Position non disponible', 'Position not available') : L('Position arrêtée', 'Position stopped');
    sog.textContent = formatSog(s.motion);
    cog.textContent = s.motion?.cogDeg == null ? '—' : `${formatCog(s.motion)} ${compass(s.motion.cogDeg)}`;
    accuracy.textContent = s.fix ? L(`Précision environ ${Math.round(s.fix.accuracy)} m`, `Accuracy about ${Math.round(s.fix.accuracy)} m`) : '';
    if (error.textContent !== (s.error ?? '')) {
      // What is being read or touched below stays where it is: Safari does not hold the scroll by itself
      const below = error.nextElementSibling as HTMLElement;
      const at = below.offsetTop;
      error.hidden = !s.error;
      error.textContent = s.error ?? '';
      if (readout.scrollTop > at) readout.scrollTop += below.offsetTop - at;
    }
    follow.setAttribute('aria-pressed', String(s.following));
    follow.hidden = !s.fix;
    retry.hidden = s.status !== 'error';
    stop.hidden = s.status === 'error' || s.status === 'off';
    stop.textContent = live.anchored ? L('Arrêter la position et l’alarme', 'Stop the position and the alarm') : L('Arrêter', 'Stop');
  });
  live.covers.add(readout);
  // Callers append « button » to their toolbar: both buttons land there
  const buttons = document.createDocumentFragment();
  buttons.append(button, anchorButton);
  return { button: buttons, readout };
}
