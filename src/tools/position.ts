/**
 * Live position ("Ma position"): the device's GPS through navigator.geolocation, drawn as a boat
 * on the map with its accuracy circle, course arrow, speed and course over ground, and an optional
 * follow mode. Everything stays in the browser: the position is never sent anywhere and never put
 * in the shared link.
 */
import * as maplibregl from 'maplibre-gl';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { AppContext } from '../app';
import { compass } from '../data/units';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';

export const MS_TO_KT = 3600 / 1852;
/** Below this speed (about 1 kn) a course is GPS jitter, not a heading. */
export const MOVING_MS = 0.5;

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

const R = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

interface LL {
  lat: number;
  lon: number;
}

/** Great-circle distance in metres. */
export function haversineM(a: LL, b: LL): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}

/** Initial great-circle bearing from a to b, degrees true in [0, 360). */
export function initialBearing(a: LL, b: LL): number {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return (deg(Math.atan2(y, x)) + 360) % 360;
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
    ms = haversineM(prev, fix) / ((fix.t - prev.t) / 1000);
    source = 'computed';
  }
  if (ms === null) return { sogKt: null, cogDeg: null, moving: false, source: 'none' };
  const moving = ms >= MOVING_MS;
  let cog: number | null = null;
  if (moving) {
    if (finite(fix.heading) && fix.heading >= 0 && fix.heading <= 360) cog = fix.heading % 360;
    else if (prev && fix.t > prev.t && haversineM(prev, fix) > 0) cog = initialBearing(prev, fix);
  }
  return { sogKt: ms * MS_TO_KT, cogDeg: cog, moving, source };
}

/** French wording of a GeolocationPositionError code, with what to do about it. */
export function errorMessage(code: number): string {
  switch (code) {
    case 1:
      return 'Position refusée. Sur iPhone : Réglages → Confidentialité et sécurité → Service de localisation → Sites web Safari → « Lorsque l’app est active », puis relancez « Ma position » et autorisez Kornog. Ailleurs : autorisez la localisation dans les réglages du navigateur.';
    case 2:
      return 'Position indisponible : pas de signal GPS ni de réseau pour le moment. Kornog réessaie tout seul.';
    case 3:
      return 'La position met trop de temps à arriver (délai dépassé). Kornog continue d’essayer ; sortez à l’air libre si vous êtes à l’intérieur.';
    default:
      return 'La position n’a pas pu être lue. Relancez « Ma position ».';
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

const nf = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const formatSog = (m: Motion | null) => (m?.sogKt == null ? '—' : `${nf.format(m.sogKt)} nd`);
export const formatCog = (m: Motion | null) => (m?.cogDeg == null ? '—' : `${String(Math.round(m.cogDeg) % 360).padStart(3, '0')}°`);

/** Metres covered by one CSS pixel at a latitude and zoom (512 px tiles). */
export function metersPerPixel(lat: number, zoom: number): number {
  return (78_271.517 * Math.cos(rad(lat))) / 2 ** zoom;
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
  /** Map bearing to apply when following (set by the navigation mode for "cap en haut"); null keeps the map's own. */
  mapBearing: number | null = null;
  private cog: number | null = null;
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

  start(): void {
    if (!this.supported || this.watchId !== null) return;
    this.set({ status: 'locating', error: null });
    this.watchId = navigator.geolocation.watchPosition((p) => this.onFix(p), (e) => this.onError(e), { enableHighAccuracy: true, maximumAge: 1000, timeout: 20_000 });
    this.map?.on('movestart', this.onMoveStart);
    this.map?.on('zoom', this.onZoom);
    this.map?.on('rotate', this.onRotate);
    document.addEventListener('visibilitychange', this.onVisible);
    this.ctx.announce('Position en cours de recherche.');
  }

  stop(): void {
    this.teardown();
    this.set({ status: 'off', fix: null, motion: null, error: null, following: false, wakeLock: false });
    this.ctx.announce('Position arrêtée.');
  }

  private teardown() {
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    this.map?.off('movestart', this.onMoveStart);
    this.map?.off('zoom', this.onZoom);
    this.map?.off('rotate', this.onRotate);
    this.mapBearing = null;
    document.removeEventListener('visibilitychange', this.onVisible);
    this.marker?.remove();
    this.marker = null;
    this.boat = null;
    this.prev = null;
    void this.release();
  }

  setFollowing(on: boolean): void {
    if (on && this.state.fix) this.map?.easeTo({ center: [this.state.fix.lon, this.state.fix.lat], duration: this.ctx.settings.reducedMotion() ? 0 : 500 });
    this.set({ following: on });
  }

  async setWakeLock(on: boolean): Promise<void> {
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
      this.lock = await navigator.wakeLock.request('screen');
      this.lock.addEventListener('release', () => (this.lock = null));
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
    const duration = this.ctx.settings.reducedMotion() ? 0 : 500;
    if (first) {
      this.map?.easeTo({ center: [fix.lon, fix.lat], zoom: Math.max(this.map.getZoom(), 10), duration: duration * 1.6 });
      this.set({ following: true });
      this.ctx.announce('Position trouvée.');
    } else if (this.state.following) {
      this.map?.easeTo({ center: [fix.lon, fix.lat], duration, ...(this.mapBearing !== null ? { bearing: this.mapBearing } : {}) });
    }
  }

  private onError(e: GeolocationPositionError) {
    const message = errorMessage(e.code);
    if (e.code === 1) {
      // A refusal ends the watch; "unavailable" and "timeout" keep it running and recover on their own
      this.teardown();
      this.set({ status: 'error', error: message, following: false, wakeLock: false, fix: null, motion: null });
    } else {
      this.set({ status: this.state.fix ? 'active' : 'error', error: message });
    }
    this.ctx.announce(message);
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
    this.boat = h('div.boat', { role: 'img', 'aria-label': 'Ma position' }, this.accuracyEl, h('span.boat__dot', { 'aria-hidden': 'true' }), svg);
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

/**
 * The toolbar button and the small readout (speed, course, follow, screen on, stop).
 * The readout is only present while a position is wanted.
 */
export function createLiveControls(_ctx: AppContext, live: LivePosition): { button: HTMLButtonElement; readout: HTMLElement } {
  const button = h(
    'button.btn.btn--icon.surface',
    {
      type: 'button',
      'aria-label': 'Ma position',
      title: live.supported ? 'Ma position' : 'La localisation n’est pas disponible sur cet appareil',
      'aria-pressed': 'false',
      'data-testid': 'live-position',
      disabled: !live.supported,
      onclick: () => (live.state.status === 'off' || live.state.status === 'error' ? live.start() : live.stop())
    },
    icon(ICONS.locate)
  );

  const status = h('p.live__status', { role: 'status' });
  const sog = h('span.live__value', { 'data-testid': 'live-sog' });
  const cog = h('span.live__value', { 'data-testid': 'live-cog' });
  const accuracy = h('span.live__sub');
  const error = h('p.live__error', { role: 'alert', hidden: true });
  const follow = h('button.btn.live__btn', { type: 'button', 'aria-pressed': 'false', onclick: () => live.setFollowing(!live.state.following) }, 'Suivre');
  const wake = h('button.btn.live__btn', { type: 'button', 'aria-pressed': 'false', hidden: !live.wakeLockSupported, onclick: () => void live.setWakeLock(!live.state.wakeLock) }, 'Écran allumé');
  const stop = h('button.btn.live__btn', { type: 'button', onclick: () => live.stop() }, 'Arrêter');
  const retry = h('button.btn.live__btn', { type: 'button', hidden: true, onclick: () => (live.stop(), live.start()) }, 'Réessayer');

  const readout = h(
    'section.live.surface',
    { hidden: true, 'aria-label': 'Ma position' },
    status,
    h('dl.live__grid', null, h('div', null, h('dt', null, 'Vitesse fond'), h('dd', null, sog)), h('div', null, h('dt', null, 'Cap fond'), h('dd', null, cog))),
    accuracy,
    error,
    h('div.live__actions', null, follow, wake, retry, stop),
    h('p.live__privacy', null, 'Votre position reste sur cet appareil : Kornog ne l’envoie nulle part.')
  );

  live.subscribe((s) => {
    const on = s.status !== 'off';
    button.setAttribute('aria-pressed', String(on));
    readout.hidden = !on;
    status.textContent = s.status === 'locating' ? 'Recherche de la position…' : s.status === 'active' ? 'Position active' : s.status === 'error' ? 'Position non disponible' : '';
    sog.textContent = formatSog(s.motion);
    cog.textContent = s.motion?.cogDeg == null ? '—' : `${formatCog(s.motion)} ${compass(s.motion.cogDeg)}`;
    accuracy.textContent = s.fix ? `Précision environ ${Math.round(s.fix.accuracy)} m` : '';
    error.hidden = !s.error;
    error.textContent = s.error ?? '';
    follow.setAttribute('aria-pressed', String(s.following));
    follow.hidden = !s.fix;
    wake.setAttribute('aria-pressed', String(s.wakeLock));
    wake.hidden = !live.wakeLockSupported || !s.fix;
    retry.hidden = s.status !== 'error';
    stop.hidden = s.status === 'error';
  });
  return { button, readout };
}
