/**
 * Navigation mode ("Naviguer"): the live GPS, the route and the forecast wind in one glanceable
 * HUD. Bearing, distance, ETA, cross-track error and VMG toward the next waypoint, the forecast
 * wind where the boat is, alerts, and the map following the boat (north up or course up).
 * Everything stays in the browser. An aid, never a replacement for the watch or the instruments.
 */
import { setNight } from '../ui/night';
import { L, LOCALE } from '../i18n';
import type { GeoJSONSource } from 'maplibre-gl';
import type { AppContext } from '../app';
import { estimateCost } from '../data/point-client';
import { beaufort, KN_PER_MS, windFromText } from '../data/units';
import { forecastWindUrl, keptText, NEAR_KM, WIND_DAYS, WIND_VARIABLES } from '../data/wind-request';
import { showChartForNavigation } from '../map/chart-view';
import { type ForecastResponse } from '../panels/meteogram';
import { POINT_OF_SAIL_LABEL, pointOfSail, trueWindAngle } from '../panels/sailing';
import { beaufortName, quantisePlace } from '../ui/cockpit-data';
import { advancedFold, differing, type AdvancedFold } from '../ui/advanced';
import { clear, h, icon, token } from '../ui/dom';
import { createHoldButton } from '../ui/hold-button';
import { ICONS } from '../ui/icons';
import { NextEvent, type RouteAhead } from '../ui/next-event';
import { densify, type LatLon } from './geo';
import { arrival, arrivalSource, arrivalWords, Progress } from './nav-eta';
import { clockText } from './nav-events';
import { advanceLegs, bearingDeg, crossTrack, distanceNm, legDistanceNm, remainingRouteNm, shouldRefetchWind, smoothAngle, vmgKn, waypointAhead, xteSide, type NavPoint, type WindPoint, startLeg } from './nav-math';
import { clearSession, saveSession, type NavPlan, type NavSession } from './nav-session';
import { activeAlerts, DEFAULT_NAV, loadNavSettings, saveNavSettings, type AlertKind, type NavSettings } from './nav-settings';
import { nextTurns, nextWords, pointWords } from './nav-words';
import { keepOuting, startOuting, windAlertText, windAt, windRule, type OwnWind, type WindNow, type WindRule, type WindSeries } from './nav-wind';
import { createWindAlert } from './nav-wind-ui';
import { formatCog, formatSog, type LivePosition, type LiveState } from './position';

export const NAV_DISCLAIMER = L('Aide à la navigation, ne remplace pas la veille ni les instruments du bord.', 'An aid to navigation: it does not replace the lookout or the boat’s instruments.');
export const NAV_SCREEN_NOTE = L('L’écran reste allumé pendant la navigation : sur iPhone, le GPS s’arrête dès que l’écran s’éteint ou que Kornog passe en arrière-plan.', 'The screen stays on while navigating: on iPhone, the GPS stops as soon as the screen turns off or Kornog goes into the background.');
const SMOOTHING = 0.3;
const WIND_RETRY_MS = 5 * 60_000;
/** How often the kept route is marked as still sailed. */
const KEEP_MS = 5 * 60_000;
export const NAV_RESUME_NOTICE = 'nav-resume';

const nm2 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nm1 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const int = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const deg3 = (d: number) => `${String(Math.round(d) % 360).padStart(3, '0')}°`;
const nm = (v: number) => `${v < 10 ? nm2.format(v) : nm1.format(v)} NM`;
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const fmtEta = (ms: number | null, tz: string) => (ms === null ? '—' : clockText(ms, Date.now(), tz));

/* ------------------------------------------------------------------ hand-over from the route tool */

let navigator_: Navigator | null = null;
let lastRoute: NavPoint[] = [];
let beginLast: (() => void) | null = null;
let lastPlan: NavPlan | null = null;
const routeListeners = new Set<() => void>();
/** Told when there is a route to navigate, or another one. */
export function onNavRoute(listener: () => void): void {
  routeListeners.add(listener);
}

export function setNavigator(n: Navigator | null): void {
  navigator_ = n;
}
/**
 * The route tool reports its points here so the toolbar can start a navigation on them. `begin`
 * is given when they are not known to clear the coast: it then starts the navigation itself, once
 * the coast is checked or with a warning. `plan`: where the points come from, and their hours.
 */
export function setNavRoute(points: NavPoint[], begin?: () => void, plan: NavPlan | null = null): void {
  lastRoute = points.map((p) => ({ ...p }));
  beginLast = begin ?? null;
  lastPlan = plan;
  for (const l of routeListeners) l();
}
export function lastNavRoute(): NavPoint[] {
  return lastRoute;
}
/** What remains of the route under way, for the cockpit: null when no navigation runs. */
export function routeAhead(): RouteAhead | null {
  return navigator_?.ahead() ?? null;
}
/** Start navigating the given route. False when there is no navigator or fewer than two points. */
export function requestNavigation(points: NavPoint[], plan: NavPlan | null = points === lastRoute ? lastPlan : null): boolean {
  if (!navigator_ || points.length < 2) return false;
  if (points === lastRoute && beginLast) {
    beginLast();
    return true;
  }
  navigator_.start(points, plan);
  return true;
}

/** Without a fix for this long, the figures on screen are the past: they are taken away. */
const SILENT_MS = 15_000;
/** « Point 3 atteint » stays this long. */
const EVENT_MS = 30_000;

export class Navigator {
  active = false;
  readonly el: HTMLElement;
  /** Stopped before the arrival: receives the route. */
  onStop: ((s: NavSession) => void) | null = null;
  private plan: NavPlan | null = null;
  private keptAt = 0;
  private progress = new Progress();
  private settings = loadNavSettings();
  private points: NavPoint[] = [];
  private next = 1;
  private finished = false;
  /** The boat has been on its route: from then on, leaving it raises the alarm. */
  private onRoute = false;
  private ignoreIdx = -1;
  /** After « Précédent »: true once the boat has left the arrival circle of the waypoint chosen by hand. */
  private ignoreArmed = false;
  private unsub: (() => void) | null = null;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private state: LiveState | null = null;
  private lastFixRef: unknown = null;
  private lastFixAt = 0;
  private heading: number | null = null;
  private series: WindSeries | null = null;
  private windNote = '';
  /** What the reduced panel adds to the hour of the wind when it is not fresh. */
  private windAge = '';
  private advanced!: AdvancedFold;
  private windAlert = createWindAlert(() => ({ on: this.settings.windAlert, rule: this.rule() }), {
    on: (on) => this.changeWind({ windAlert: on }),
    own: (own) => this.changeWind({ ownWind: own })
  });
  private lastWind: WindPoint | null = null;
  private windSeq = 0;
  private alerts = new Set<AlertKind>();
  private event = '';
  private eventAt = 0;
  /** The first fix tells which leg the boat is on. */
  private placed = false;
  private audio: AudioContext | null = null;
  /** True when this navigation started the GPS watch (so stopping it stops the watch too) */
  private startedGps = false;
  private onStyle = () => this.addLayers();
  private r: Record<string, HTMLElement> = {};
  private collapsed = false;
  private nextEvent: NextEvent;
  private ids = { legs: 'nav-legs', wps: 'nav-wps', line: 'nav-boat-line' };

  /** Gives back the weather layer shown before the navigation opened the chart. */
  private restoreLayer: (() => void) | null = null;

  constructor(private ctx: AppContext, private live: LivePosition) {
    this.nextEvent = new NextEvent(ctx, live, () => this.ahead(), 'nav-next-event');
    const own = (): OwnWind | null => (this.active ? this.settings.ownWind : null);
    this.nextEvent.limits = own;
    if (live.turnBack) live.turnBack.limits = own;
    if (live.turnBack) live.turnBack.route = () => (this.active && !this.finished ? { points: this.points.slice(this.next), behind: this.points.slice(0, this.next).reverse(), paceKn: this.pace() } : null);
    this.el = this.build();
    this.el.hidden = true;
    live.covers.add(this.el);
    // On a phone the sheets of the map stop under the panel: their close button stays in sight
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => document.documentElement.style.setProperty('--nav-h', `${this.collapsed ? this.el.offsetHeight : 0}px`)).observe(this.el);
  }

  /* ---------------------------------------------------------------- lifecycle */

  /** `onRoute`: taken up again, and the boat was on its route already. */
  start(points: NavPoint[], plan: NavPlan | null = null, onRoute = false): void {
    if (points.length < 2) return;
    // A restart keeps the ownership of a GPS watch this navigation started
    const ownsGps = this.active && this.startedGps;
    if (this.active) this.teardown(false);
    this.active = true;
    this.plan = plan;
    this.ctx.notices?.dismiss(NAV_RESUME_NOTICE);
    // Without a map there is no layer to switch
    if (this.ctx.map) this.restoreLayer ??= showChartForNavigation(this.ctx);
    this.points = points.map((p) => ({ ...p }));
    this.keptAt = 0;
    this.progress.reset();
    this.next = 1;
    this.placed = false;
    this.finished = false;
    this.onRoute = onRoute;
    this.ignoreIdx = -1;
    this.ignoreArmed = false;
    this.heading = null;
    this.series = null;
    this.windNote = '';
    this.windAge = '';
    this.store(startOuting(this.settings, Date.now()));
    this.lastWind = null;
    this.alerts.clear();
    this.event = '';
    this.lastFixRef = null;
    this.lastFixAt = Date.now();
    // A position held from long ago is neither here nor now: it must not choose the leg
    const held = this.live.state.fix;
    if (held && Date.now() - held.t > SILENT_MS) {
      this.lastFixRef = held;
      this.lastFixAt = held.t;
    }
    // Called from a tap: the right moment to unlock sound on iOS
    try {
      this.audio ??= new AudioContext();
      void this.audio.resume();
    } catch {
      this.audio = null;
    }
    this.startedGps = ownsGps;
    if (this.live.state.status === 'off' || this.live.state.status === 'error') {
      this.live.start();
      this.startedGps = true;
    }
    if (this.live.state.fix) this.live.setFollowing(true);
    if (this.settings.wakeLock) void this.live.setWakeLock(true);
    this.applyHeadingUp();
    // Phones: start with the essentials so the map stays visible
    this.setCollapsed(matchMedia('(max-width: 899px)').matches);
    this.el.hidden = false;
    this.el.dataset.night = String(this.settings.night);
    setNight('nav', this.settings.night);
    document.documentElement.dataset.navigating = 'on';
    const map = this.ctx.map;
    if (map) {
      // Not `isStyleLoaded`: it says no as long as one tile is awaited, minutes on a weak network
      try {
        this.addLayers();
      } catch {
        // no style yet: the next one draws the route
      }
      map.on('style.load', this.onStyle);
    }
    this.unsub = this.live.subscribe((s) => this.onLive(s));
    this.ticker = setInterval(() => this.render(), 1000);
    this.render();
    this.ctx.announce(L(`Navigation démarrée ${this.aim()}. ${NAV_DISCLAIMER}`, `Navigation started ${this.aim()}. ${NAV_DISCLAIMER}`));
  }

  stop(): void {
    if (!this.active) return;
    this.teardown(true);
    clearSession();
    this.ctx.announce(L('Navigation arrêtée.', 'Navigation stopped.'));
    if (!this.finished) this.onStop?.(this.session());
  }

  private teardown(final: boolean): void {
    this.active = false;
    this.unsub?.();
    this.unsub = null;
    clearInterval(this.ticker);
    this.windSeq++;
    const map = this.ctx.map;
    map?.off('style.load', this.onStyle);
    this.removeLayers();
    if (final) {
      this.restoreLayer?.();
      this.restoreLayer = null;
      this.live.mapBearing = null;
      if (map && map.getBearing() !== 0) map.easeTo({ bearing: 0, duration: this.ctx.settings.reducedMotion() ? 0 : 400 });
      if (this.settings.wakeLock) void this.live.setWakeLock(false);
      if (this.startedGps) {
        this.startedGps = false;
        this.live.stop();
      }
      this.el.hidden = true;
      setNight('nav', false);
      delete document.documentElement.dataset.navigating;
    }
  }

  /* ---------------------------------------------------------------- data flow */

  private onLive(s: LiveState): void {
    this.state = s;
    if (s.fix && s.fix !== this.lastFixRef) {
      this.lastFixRef = s.fix;
      this.lastFixAt = Date.now();
      this.onFix(s);
    }
    this.render();
  }

  private onFix(s: LiveState): void {
    const fix = s.fix!;
    const boat = { lat: fix.lat, lon: fix.lon };
    // Course up: the map bearing follows the smoothed COG
    const cog = s.motion?.moving ? s.motion.cogDeg : null;
    if (cog !== null && cog !== undefined) {
      this.heading = smoothAngle(this.heading, cog, SMOOTHING);
      if (this.settings.headingUp) this.live.mapBearing = this.heading;
    }
    if (this.settings.headingUp && !s.following && this.heading !== null && !this.live.framing?.active) this.ctx.map?.easeTo({ bearing: this.heading, duration: this.ctx.settings.reducedMotion() ? 0 : 500 });
    if (!this.placed) {
      this.placed = true;
      this.next = startLeg(this.points, boat);
      if (this.next > 1) this.ctx.announce(L(`Vous êtes déjà sur la route : cap ${this.aim()}.`, `You are already on the route: heading ${this.aim()}.`));
    }
    // Automatic advance
    if (!this.finished) {
      if (this.ignoreIdx === this.next) {
        // Manual choice: the perpendicular rule is off. Back before the perpendicular of the leg end
        // (sailing the leg again) or a return into the arrival circle hands the decision back.
        const target = this.points[this.next];
        const outside = distanceNm(boat, target) > this.settings.arrivalNm;
        const ct = crossTrack(boat, this.points[this.next - 1], target);
        if (outside) {
          this.ignoreArmed = true;
          if (ct.legNm > 0 && ct.alongNm < ct.legNm) this.ignoreIdx = -1;
        } else if (this.ignoreArmed) this.ignoreIdx = -1;
      }
      if (this.ignoreIdx !== this.next) {
        const adv = advanceLegs(this.points, this.next, boat, this.settings.arrivalNm);
        for (const idx of adv.reached) this.reached(idx, adv.finished && idx === this.points.length - 1);
        this.next = adv.next;
        this.finished = adv.finished;
      }
    }
    if (!this.finished && legDistanceNm(boat, this.points[this.next - 1], this.points[this.next]) <= this.settings.xteNm) this.setOnRoute(true);
    if (!this.finished) this.progress.add(Date.now(), remainingRouteNm(this.points, this.next, distanceNm(boat, this.points[this.next])));
    this.maybeFetchWind(fix.lat, fix.lon);
    this.updateMap(boat);
  }

  private reached(idx: number, last: boolean): void {
    const at = waypointAhead(this.points, idx);
    const course = last ? '' : deg3(bearingDeg(this.points[idx], this.points[idx + 1]));
    const name = this.properName(at.number);
    const msg = last
      ? name
        ? L(`Arrivée : ${name}. Navigation terminée.`, `Arrived: ${name}. Navigation finished.`)
        : L('Vous êtes à l’arrivée. Navigation terminée.', 'You are at the destination. Navigation finished.')
      : at.turn !== null
        ? L(`Virage passé : cap au ${course}.`, `Turn passed: steer ${course}.`)
        : L(`${name ?? `Point ${at.number}`} atteint. Cap au ${course} vers ${this.pointText(at.number + 1)}.`, `${name ?? `Waypoint ${at.number}`} reached. Steer ${course} to ${this.pointText(at.number + 1)}.`);
    this.event = msg;
    this.eventAt = Date.now();
    this.ctx.announce(msg);
    this.signal();
  }

  /** The name the sailor gave to a point, when the plan has the same points as the route. */
  private nameOf(number: number): string | null {
    const planned = this.plan?.trip?.points;
    return (planned?.length === waypointAhead(this.points, this.points.length - 1).total && planned[number - 1]?.name) || null;
  }

  /** The same for a sentence, where « Près de Kerleo » does not fit: a pin keeps its number. */
  private properName(number: number): string | null {
    const name = this.nameOf(number);
    return name && !/^(Près d|Near )/.test(name) ? name : null;
  }

  /** « Audierne », « le point 4 », « l’arrivée ». */
  private pointText(number: number): string {
    return this.properName(number) ?? pointWords(number, waypointAhead(this.points, this.points.length - 1).total);
  }

  /** « vers Audierne. D’abord un virage, puis 3 autres ». */
  private aim(): string {
    const w = waypointAhead(this.points, this.next);
    const turns = nextTurns(w);
    return `${L('vers', 'to')} ${this.pointText(w.number)}${turns && `. ${turns}`}`;
  }

  private manual(delta: 1 | -1): void {
    if (delta === 1) {
      if (this.next < this.points.length - 1) this.next++;
      this.finished = false;
    } else if (this.finished) {
      this.finished = false;
      this.ignoreIdx = this.next;
      this.ignoreArmed = false;
    } else if (this.next > 1) {
      this.next--;
      this.ignoreIdx = this.next;
      this.ignoreArmed = false;
    }
    this.event = '';
    // Another leg, which the boat may be far from
    this.setOnRoute(false);
    this.progress.reset();
    this.ctx.announce(L(`Cap ${this.aim()}.`, `Heading ${this.aim()}.`));
    const fix = this.state?.fix;
    if (fix) this.updateMap({ lat: fix.lat, lon: fix.lon });
    this.render();
  }

  /* ---------------------------------------------------------------- wind at the boat */

  /** The clock of the place, as in « Prochain événement »; the device's until its forecast has named it. */
  private tz = deviceZone();

  private maybeFetchWind(lat: number, lon: number): void {
    const now: WindPoint = { lat, lon, t: Date.now() };
    if (!shouldRefetchWind(this.lastWind, now)) return;
    this.lastWind = now;
    const seq = ++this.windSeq;
    const place = quantisePlace(lat, lon);
    void this.ctx.client
      .get<ForecastResponse>(forecastWindUrl(place.lat, place.lon), { cost: estimateCost({ variables: WIND_VARIABLES.length, days: WIND_DAYS }), ttlMs: 30 * 60_000, nearKm: NEAR_KM })
      .then((res) => {
        if (seq !== this.windSeq || !this.active) return;
        this.tz = res.data.timezone ?? this.tz;
        const hourly = res.data.hourly;
        const time = (hourly.time ?? []).map((t) => Number(t));
        const series = { time, speed: hourly.wind_speed_10m ?? [], gust: hourly.wind_gusts_10m ?? [], dir: hourly.wind_direction_10m ?? [] };
        if (!windAt(series, Date.now())) throw new Error('no wind');
        this.series = series;
        this.windAge = res.stale ? L(', hors ligne', ', offline') : '';
        this.windNote = res.stale ? L(`Prévision hors ligne ${keptText(res)} : elle peut avoir changé.`, `Offline forecast ${keptText(res)}: it may have changed.`) : '';
        this.render();
      })
      .catch(() => {
        if (seq !== this.windSeq || !this.active) return;
        // Try again in a few minutes rather than on every fix
        this.lastWind = { ...now, t: now.t - 30 * 60_000 + WIND_RETRY_MS };
        this.windAge ||= L(', non actualisé', ', not updated');
        this.windNote = this.wind() ? L('Prévision du vent non actualisée.', 'Wind forecast not updated.') : L('Vent prévu indisponible pour le moment.', 'Forecast wind not available at the moment.');
        this.render();
      });
  }

  /** The forecast of the hour where the boat is. */
  private wind(): WindNow | null {
    return windAt(this.series, Date.now());
  }

  private rule(): WindRule {
    return windRule(this.settings, this.ctx.settings.get());
  }

  private changeWind(to: Partial<Pick<NavSettings, 'windAlert' | 'ownWind'>>): void {
    this.store({ ...this.settings, ...to });
    this.nextEvent.update(true);
    this.render();
  }

  /* ---------------------------------------------------------------- alerts */

  private signal(): void {
    if (this.settings.vibrate) {
      try {
        navigator.vibrate?.([220, 110, 220]);
      } catch {
        // not supported
      }
    }
    if (this.settings.sound && document.visibilityState === 'visible' && this.audio) {
      try {
        const a = this.audio;
        const osc = a.createOscillator();
        const gain = a.createGain();
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.0001, a.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.25, a.currentTime + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.4);
        osc.connect(gain).connect(a.destination);
        osc.start();
        osc.stop(a.currentTime + 0.45);
      } catch {
        // no audio
      }
    }
  }

  /* ---------------------------------------------------------------- computed readout */

  private compute() {
    const fix = this.state?.fix ?? null;
    const target = this.points[this.next];
    const from = this.points[this.next - 1];
    if (!fix || !target) return null;
    const boat = { lat: fix.lat, lon: fix.lon };
    const bearing = bearingDeg(boat, target);
    const dist = distanceNm(boat, target);
    const ct = crossTrack(boat, from, target);
    const sog = this.state?.motion?.sogKt ?? null;
    const cog = this.state?.motion?.cogDeg ?? null;
    const now = Date.now();
    const toEnd = remainingRouteNm(this.points, this.next, dist);
    const waypoint = waypointAhead(this.points, this.next).index;
    const toWp = remainingRouteNm(this.points.slice(0, waypoint + 1), this.next, dist);
    return {
      bearing,
      dist,
      xte: ct.xteNm,
      sog,
      vmg: sog === null ? null : vmgKn(sog, cog, bearing),
      toWp,
      arrival: arrival({ points: this.points, etasMs: this.plan?.etasMs ?? null, next: this.next, waypoint, boat, now, progress: this.progress }),
      toEnd
    };
  }

  /** Mean speed along the route up to the arrival shown, for « Rentrer avant ». */
  private pace(): number | null {
    const c = this.compute();
    const hours = c?.arrival.endMs ? (c.arrival.endMs - Date.now()) / 3_600_000 : 0;
    return c && hours > 0 ? c.toEnd / hours : null;
  }

  /** The waypoints left, and when the next is reached. */
  ahead(): RouteAhead | null {
    if (!this.active || this.finished) return null;
    const w = waypointAhead(this.points, this.next);
    const fresh = this.state?.fix != null && Date.now() - this.lastFixAt <= SILENT_MS;
    const a = fresh ? this.compute()?.arrival : null;
    return { points: this.points.slice(this.next), waypoint: !a || a.pointMs === null ? null : { number: w.number, total: w.total, name: this.properName(w.number) ?? undefined, etaMs: a.pointMs, source: arrivalSource(a, Date.now(), this.tz) } };
  }

  /** Kept at once: a page that closes now must know it. */
  private setOnRoute(on: boolean): void {
    if (on === this.onRoute) return;
    this.onRoute = on;
    this.keptAt = 0;
  }

  private session(): NavSession {
    return { points: this.points, plan: this.plan, ...(this.onRoute ? { onRoute: true } : {}) };
  }

  /** The route stays on the device as long as it is not sailed to its end. */
  private keep(): void {
    const now = Date.now();
    if (this.finished) {
      if (this.keptAt) clearSession();
      this.keptAt = 0;
    } else if (now - this.keptAt >= KEEP_MS) {
      this.keptAt = now;
      saveSession(this.session(), now);
      this.store(keepOuting(this.settings, now));
    }
  }

  private render(): void {
    if (!this.active) return;
    this.keep();
    this.nextEvent.update();
    const r = this.r;
    const last = this.points.length - 1;
    const fixAge = Date.now() - this.lastFixAt;
    const silent = this.state?.fix != null && fixAge > SILENT_MS;
    this.el.dataset.silent = String(silent);
    const c = silent ? null : this.compute();
    const text = (k: string, v: string) => {
      if (r[k].textContent !== v) r[k].textContent = v;
    };
    const w = waypointAhead(this.points, this.next);
    const turning = w.turn !== null && !this.finished;
    const said = nextWords(w, this.nameOf(w.number));
    text('wp', this.finished ? L('Arrivée', 'Arrival') : said.title);
    text('turn', this.finished ? '' : said.then);
    text('xteWait', c && !this.finished && !this.onRoute ? L('L’alerte commencera une fois sur la route.', 'The alert will start once you are on the route.') : '');
    text('bearingLabel', turning ? L('Cap au virage', 'Bearing to turn') : L('Relèvement', 'Bearing'));
    text('distLabel', turning ? L('Au virage', 'To the turn') : L('Distance', 'Distance'));
    // On the way to the last point there is one hour, not two
    r.wpTile.hidden = w.index === last;
    (r.prev as HTMLButtonElement).disabled = !this.finished && this.next <= 1;
    (r.nextBtn as HTMLButtonElement).disabled = !this.finished && this.next >= last;
    if (!c) {
      for (const k of ['bearing', 'dist', 'etaWp', 'etaEnd', 'sog', 'cog', 'vmg']) text(k, '—');
      text('xte', silent ? L(`GPS muet depuis ${int.format(fixAge / 1000)} s`, `GPS silent for ${int.format(fixAge / 1000)} s`) : L('En attente du GPS…', 'Waiting for the GPS…'));
      r.bar.dataset.over = 'false';
      text('from', '');
      text('toEnd', '');
      text('toWp', '');
    } else {
      text('bearing', deg3(c.bearing));
      text('dist', nm(c.dist));
      text('toWp', turning ? L(`${nm(c.toWp)} jusqu’au point ${w.number}`, `${nm(c.toWp)} to waypoint ${w.number}`) : '');
      text('etaWp', fmtEta(c.arrival.pointMs, this.tz));
      text('etaEnd', this.finished ? '—' : fmtEta(c.arrival.endMs, this.tz));
      text('from', this.finished ? '' : arrivalWords(c.arrival, Date.now(), this.tz));
      text('sog', formatSog(this.state?.motion ?? null));
      text('cog', formatCog(this.state?.motion ?? null));
      text('vmg', c.vmg === null ? '—' : L(`${nm1.format(c.vmg)} nd`, `${nm1.format(c.vmg)} kn`));
      const xte = this.finished ? 0 : c.xte;
      const side = xteSide(xte);
      text('xte', this.finished ? L('Arrivé', 'Arrived') : side === 'centre' ? L('Sur la route', 'On track') : L(`${nm2.format(Math.abs(xte))} NM à ${side}`, `${nm2.format(Math.abs(xte))} NM to ${side}`));
      const span = Math.max(0.01, this.settings.xteNm * 2);
      r.marker.style.left = `${50 + Math.max(-1, Math.min(1, xte / span)) * 50}%`;
      r.bar.dataset.over = String(Math.abs(xte) > this.settings.xteNm);
      text('toEnd', L(`Reste ${nm(c.toEnd)} jusqu’à l’arrivée`, `${nm(c.toEnd)} to go to the destination`));
    }
    // Forecast wind where the boat is
    const wind = this.wind();
    text('glanceSog', c ? formatSog(this.state?.motion ?? null) : '—');
    const gusts = wind?.gustKn == null ? '—' : int.format(wind.gustKn);
    text('glanceWind', wind ? L(`${int.format(wind.twsKn)}\u00a0nd raf.\u00a0${gusts}`, `${int.format(wind.twsKn)}\u00a0kn gusts\u00a0${gusts}`) : '—');
    const hour = wind ? ` ${clockText(wind.atMs, wind.atMs, this.tz)}${this.windAge}` : '';
    text('glanceWhen', L(`Vent prévu${hour}`, `Forecast wind${hour}`));
    text('tws', wind ? L(`${int.format(wind.twsKn)} nd`, `${int.format(wind.twsKn)} kn`) : '—');
    text('gust', wind?.gustKn != null ? L(`${int.format(wind.gustKn)} nd`, `${int.format(wind.gustKn)} kn`) : '—');
    if (wind) {
      const w = wind;
      const f = beaufort(w.twsKn / KN_PER_MS);
      const parts = [`force ${f} (${beaufortName(f)})`];
      if (w.dirFrom !== null) parts.push(`${windFromText(w.dirFrom)}, ${deg3(w.dirFrom)}`);
      const cog = this.state?.motion?.cogDeg ?? null;
      if (w.dirFrom !== null && cog !== null) {
        const twa = trueWindAngle(cog, w.dirFrom);
        parts.push(`TWA ${int.format(twa)}° (${POINT_OF_SAIL_LABEL[pointOfSail(twa)]})`);
      }
      // Off, its silence would read as « under the limits »
      if (!this.settings.windAlert) parts.push(L('alerte vent coupée', 'wind alert off'));
      text('wind', L(`Vent prévu ici à ${clockText(w.atMs, w.atMs, this.tz)} : ${parts.join(' · ')}`, `Forecast wind here at ${clockText(w.atMs, w.atMs, this.tz)}: ${parts.join(' · ')}`));
    } else text('wind', this.windNote || L('Vent prévu : en attente de la position…', 'Forecast wind: waiting for the position…'));
    text('windNote', wind ? this.windNote : '');
    const rule = this.rule();
    this.windAlert.update();
    this.advanced.sync();
    // Alerts: a new condition signals once, a standing one stays displayed
    const now = new Set(activeAlerts({ xteNm: this.finished || !this.onRoute ? 0 : (c?.xte ?? 0), fixAgeMs: fixAge, wind: wind }, this.settings, rule));
    const fresh = [...now].filter((k) => !this.alerts.has(k));
    this.alerts = now;
    if (fresh.length) this.signal();
    if (this.nextEvent.windSaid !== now.has('wind')) {
      this.nextEvent.windSaid = now.has('wind');
      this.nextEvent.update(true);
    }
    const msgs: string[] = [];
    if (this.event && Date.now() - this.eventAt > EVENT_MS) this.event = '';
    if (now.has('gps')) msgs.push(L(`Position GPS perdue depuis ${int.format(Math.floor(fixAge / 10_000) * 10)} s.`, `GPS position lost for ${int.format(Math.floor(fixAge / 10_000) * 10)} s.`));
    if (now.has('xte') && c) msgs.push(L(`Écart de route de ${nm2.format(Math.abs(c.xte))} NM, au-delà de ${nm2.format(this.settings.xteNm)} NM.`, `Cross-track error ${nm2.format(Math.abs(c.xte))} NM, over ${nm2.format(this.settings.xteNm)} NM.`));
    if (now.has('wind') && wind) msgs.push(windAlertText(wind, rule, clockText(wind.atMs, wind.atMs, this.tz)));
    if (this.event) msgs.push(this.event);
    const key = msgs.join('|');
    if (r.alerts.dataset.key !== key) {
      r.alerts.dataset.key = key;
      clear(r.alerts);
      for (const m of msgs) r.alerts.append(h('p.nav-hud__alert', null, icon(ICONS.alert), h('span', null, m)));
      if (now.has('wind')) r.alerts.append(h('button.nav-hud__btn', { type: 'button', onclick: () => this.openWindAlert() }, L('Régler l’alerte', 'Set the alert')));
    }
    this.el.dataset.alert = String(msgs.length > 0);
  }

  /* ---------------------------------------------------------------- map */

  private addLayers(): void {
    const map = this.ctx.map;
    if (!map || !this.active) return;
    const accent = token('--color-accent', '--color-text');
    const halo = token('--color-surface-solid', '--color-bg');
    const now = token('--color-chart-now', '--color-accent');
    const empty = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection;
    for (const id of Object.values(this.ids)) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: empty });
    if (!map.getLayer(this.ids.legs)) map.addLayer({ id: this.ids.legs, type: 'line', source: this.ids.legs, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': accent, 'line-width': ['case', ['get', 'active'], 7, 3], 'line-opacity': ['case', ['get', 'active'], 1, 0.55] } });
    if (!map.getLayer(this.ids.line)) map.addLayer({ id: this.ids.line, type: 'line', source: this.ids.line, paint: { 'line-color': now, 'line-width': 3, 'line-dasharray': [2, 2] } });
    if (!map.getLayer(this.ids.wps)) map.addLayer({ id: this.ids.wps, type: 'circle', source: this.ids.wps, paint: { 'circle-radius': ['case', ['get', 'active'], ['case', ['get', 'turn'], 7, 11], ['get', 'turn'], 3, 7], 'circle-color': ['case', ['get', 'active'], now, accent], 'circle-stroke-color': halo, 'circle-stroke-width': ['case', ['get', 'turn'], 1.5, 3] } });
    const fix = this.state?.fix;
    this.updateMap(fix ? { lat: fix.lat, lon: fix.lon } : null);
  }

  private removeLayers(): void {
    const map = this.ctx.map;
    if (!map) return;
    for (const id of [this.ids.wps, this.ids.line, this.ids.legs]) {
      if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(id)) map.removeSource(id);
    }
  }

  private updateMap(boat: LatLon | null): void {
    const map = this.ctx.map;
    if (!map || !this.active) return;
    const set = (id: string, fc: GeoJSON.FeatureCollection) => (map.getSource(id) as GeoJSONSource | undefined)?.setData(fc);
    const legs: GeoJSON.Feature[] = [];
    for (let i = 1; i < this.points.length; i++) {
      const pts = densify([this.points[i - 1], this.points[i]]);
      legs.push({ type: 'Feature', properties: { active: !this.finished && i === this.next }, geometry: { type: 'LineString', coordinates: pts.map((p) => [p.lon, p.lat]) } });
    }
    set(this.ids.legs, { type: 'FeatureCollection', features: legs });
    set(this.ids.wps, { type: 'FeatureCollection', features: this.points.map((p, i) => ({ type: 'Feature', properties: { index: i, turn: Boolean(p.turn), active: i === this.next && !this.finished }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })) });
    const t = this.points[this.next];
    set(this.ids.line, { type: 'FeatureCollection', features: boat && t && !this.finished ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: densify([boat, t]).map((p) => [p.lon, p.lat]) } }] : [] });
  }

  private applyHeadingUp(): void {
    this.live.mapBearing = this.settings.headingUp ? this.heading : null;
    const map = this.ctx.map;
    if (!this.settings.headingUp && map && map.getBearing() !== 0) map.easeTo({ bearing: 0, duration: this.ctx.settings.reducedMotion() ? 0 : 400 });
  }

  /* ---------------------------------------------------------------- HUD */

  private setting<K extends keyof NavSettings>(key: K, value: NavSettings[K]): void {
    this.store({ ...this.settings, [key]: value });
  }

  private store(s: NavSettings): void {
    if (s === this.settings) return;
    this.settings = s;
    saveNavSettings(s);
  }

  /** From the message to its setting. */
  private openWindAlert(): void {
    if (this.collapsed) this.setCollapsed(false);
    this.advanced.open(this.windAlert.toggle);
  }

  private build(): HTMLElement {
    const r = this.r;
    const tile = (label: string, k: string, testid: string, hero = false) => {
      r[k] = h('span.nav-hud__value', { 'data-testid': testid }, '—');
      r[`${k}Label`] = h('span.nav-hud__label', null, label);
      return h(`div.nav-hud__tile${hero ? '.nav-hud__tile--hero' : ''}`, null, r[`${k}Label`], r[k]);
    };
    r.wp = h('h2.nav-hud__title', { 'data-testid': 'nav-wp' });
    r.turn = h('p.nav-hud__turn', { 'data-testid': 'nav-turn' });
    r.toWp = h('span.nav-hud__sub', { 'data-testid': 'nav-to-wp' });
    r.prev = h('button.nav-hud__btn', { type: 'button', 'data-testid': 'nav-prev', title: L('Précédent', 'Previous'), onclick: () => this.manual(-1) }, icon(ICONS.prev), h('span', null, L('Précédent', 'Previous')));
    r.nextBtn = h('button.nav-hud__btn', { type: 'button', 'data-testid': 'nav-next', title: L('Suivant', 'Next'), onclick: () => this.manual(1) }, h('span', null, L('Suivant', 'Next')), icon(ICONS.next));
    const stopBtn = createHoldButton({
      label: L('Arrêter', 'Stop'),
      name: L('Arrêter la navigation : garder appuyé une seconde', 'Stop navigation: keep pressing for one second'),
      confirm: L('Confirmer l’arrêt', 'Confirm stop'),
      icon: ICONS.close,
      class: 'nav-hud__btn nav-hud__btn--stop',
      testid: 'nav-stop',
      announce: this.ctx.announce,
      onHold: () => this.stop()
    });
    r.collapse = h('button.nav-hud__btn', { type: 'button', 'aria-expanded': 'true', 'data-testid': 'nav-collapse', onclick: () => this.setCollapsed(!this.collapsed) }, icon(ICONS.chevron), h('span', null, L('Réduire', 'Collapse')));
    r.from = h('span.nav-hud__sub', { 'data-testid': 'nav-eta-from' });
    r.toEnd = h('span.nav-hud__sub', { 'data-testid': 'nav-to-end' });
    r.xte = h('span.nav-hud__xte-text', { 'data-testid': 'nav-xte' });
    r.xteWait = h('span.nav-hud__sub', { 'data-testid': 'nav-xte-wait' });
    r.marker = h('span.nav-hud__xte-marker', { 'aria-hidden': 'true' });
    r.bar = h('div.nav-hud__xte-bar', { 'aria-hidden': 'true' }, h('span.nav-hud__xte-centre'), r.marker);
    r.wind = h('p.nav-hud__wind', { 'data-testid': 'nav-wind' });
    r.windNote = h('p.nav-hud__note');
    r.alerts = h('div.nav-hud__alerts', { role: 'alert', 'data-testid': 'nav-alerts' });
    r.etaWp = h('span.nav-hud__value', { 'data-testid': 'nav-eta-wp' }, '—');
    r.wpTile = h('div.nav-hud__tile', null, h('span.nav-hud__label', null, L('Prochain point', 'Next waypoint')), r.etaWp, r.toWp);
    r.etaEnd = h('span.nav-hud__value', { 'data-testid': 'nav-eta-end' }, '—');

    const shown: (() => void)[] = [];
    const num = (label: string, key: 'xteNm' | 'arrivalNm', min: number, max: number, step: number, unit: string) => {
      const input = h('input.input', { type: 'number', inputmode: 'decimal', min: String(min), max: String(max), step: String(step), value: String(this.settings[key]) });
      input.addEventListener('change', () => {
        const v = Number(input.value.replace(',', '.'));
        if (Number.isFinite(v) && v >= min && v <= max) this.setting(key, v);
        else input.value = String(this.settings[key]);
        this.render();
      });
      shown.push(() => (input.value = String(this.settings[key])));
      return h('label.nav-hud__field', null, input, `${label} (${unit})`);
    };
    const check = (label: string, key: 'vibrate' | 'sound' | 'wakeLock', after?: () => void) => {
      const input = h('input', { type: 'checkbox', checked: this.settings[key] });
      input.addEventListener('change', () => {
        this.setting(key, input.checked);
        after?.();
      });
      shown.push(() => (input.checked = this.settings[key]));
      return h('label.nav-hud__check', null, input, label);
    };
    const headingLabel = h('span', null, this.settings.headingUp ? L('Cap en haut', 'Course up') : L('Nord en haut', 'North up'));
    const headingBtn = h('button.nav-hud__btn', { type: 'button', 'aria-pressed': String(this.settings.headingUp), 'data-testid': 'nav-heading-up', onclick: () => {
      this.setting('headingUp', !this.settings.headingUp);
      headingBtn.setAttribute('aria-pressed', String(this.settings.headingUp));
      headingLabel.textContent = this.settings.headingUp ? L('Cap en haut', 'Course up') : L('Nord en haut', 'North up');
      this.applyHeadingUp();
    } }, icon(ICONS.navigate), headingLabel);
    const nightBtn = h('button.nav-hud__btn', { type: 'button', 'aria-pressed': String(this.settings.night), onclick: () => {
      this.setting('night', !this.settings.night);
      nightBtn.setAttribute('aria-pressed', String(this.settings.night));
      this.el.dataset.night = String(this.settings.night);
      setNight('nav', this.settings.night);
    } }, icon(ICONS.moon), L('Mode nuit', 'Night mode'));
    const followBtn = h('button.nav-hud__btn', { type: 'button', 'aria-pressed': 'true', onclick: () => this.live.setFollowing(!this.live.state.following) }, icon(ICONS.locate), L('Suivre', 'Follow'));
    this.live.subscribe((s) => followBtn.setAttribute('aria-pressed', String(s.following)));

    this.advanced = advancedFold(
      {
        testid: 'nav-settings',
        changed: () => differing(this.settings, DEFAULT_NAV, ['windAlert', 'ownWind', 'xteNm', 'arrivalNm', 'vibrate', 'sound', 'wakeLock']),
        reset: () => {
          this.store({ ...DEFAULT_NAV, headingUp: this.settings.headingUp, night: this.settings.night });
          for (const show of shown) show();
          void this.live.setWakeLock(this.settings.wakeLock);
          this.changeWind({});
        }
      },
      this.windAlert.el,
      h('div.nav-hud__fields', null,
        num(L('Alerte écart de route', 'Cross-track error alert'), 'xteNm', 0.01, 10, 0.05, 'NM'),
        num(L('Rayon d’arrivée', 'Arrival radius'), 'arrivalNm', 0.01, 1, 0.01, 'NM'),
        check(L('Vibration', 'Vibration'), 'vibrate'),
        check(L('Son (écran visible)', 'Sound (screen on)'), 'sound'),
        check(L('Garder l’écran allumé', 'Keep the screen on'), 'wakeLock', () => void this.live.setWakeLock(this.settings.wakeLock)))
    );

    r.glanceSog = h('span.nav-hud__value', { 'data-testid': 'nav-glance-sog' }, '—');
    r.glanceWhen = h('span.nav-hud__label', { 'data-testid': 'nav-glance-when' });
    r.glanceWind = h('span.nav-hud__value', { 'data-testid': 'nav-glance-wind' }, '—');
    r.vmg = h('span', { 'data-testid': 'nav-vmg' }, '—');
    const sogTile = tile(L('Vitesse fond', 'Speed over ground'), 'sog', 'nav-sog', true);
    sogTile.append(h('span.nav-hud__sub', null, 'VMG ', r.vmg));
    const body = h(
      'div.nav-hud__body',
      null,
      r.alerts,
      h('div.nav-hud__hero', null, tile(L('Relèvement', 'Bearing'), 'bearing', 'nav-bearing', true), tile(L('Distance', 'Distance'), 'dist', 'nav-dist', true)),
      h('div.nav-hud__glance', { 'data-testid': 'nav-glance' },
        h('div.nav-hud__tile', null, h('span.nav-hud__label', null, L('Vitesse fond', 'Speed over ground')), r.glanceSog),
        h('div.nav-hud__tile', null, r.glanceWhen, r.glanceWind)),
      h('div.nav-hud__hero', null, sogTile, tile(L('Cap fond', 'Course over ground'), 'cog', 'nav-cog', true)),
      h('div.nav-hud__grid', null,
        h('div.nav-hud__tile', null, h('span.nav-hud__label', null, L('Arrivée', 'Arrival')), r.etaEnd, r.from, r.toEnd),
        r.wpTile),
      h('div.nav-hud__hero', null, tile(L('Vent prévu', 'Forecast wind'), 'tws', 'nav-tws', true), tile(L('Rafales prévues', 'Forecast gusts'), 'gust', 'nav-gust', true)),
      r.wind,
      r.windNote,
      this.nextEvent.el,
      this.live.turnBack?.view('nav-turn-back'),
      h('div.nav-hud__xte', null, h('span.nav-hud__label', null, L('Écart de route', 'Cross-track error')), r.xte, h('div.nav-hud__xte-row', null, h('span', null, L('Bâbord', 'Port')), r.bar, h('span', null, L('Tribord', 'Starboard'))), r.xteWait),
      h('div.nav-hud__row', null, headingBtn, followBtn, nightBtn),
      h('p.nav-hud__note', null, NAV_SCREEN_NOTE),
      h('p.nav-hud__disclaimer', { 'data-testid': 'nav-disclaimer' }, NAV_DISCLAIMER),
      this.advanced.root
    );
    return h('section.nav-hud', { role: 'region', 'aria-label': 'Navigation', 'data-testid': 'nav-hud', 'data-night': 'false' }, h('header.nav-hud__head', null, h('div.nav-hud__top', null, h('div.nav-hud__where', null, r.wp, r.turn)), h('div.nav-hud__row', null, stopBtn, r.prev, r.nextBtn, r.collapse)), body);
  }

  /** The panel is the cockpit view of a navigation: false when none runs. */
  toggleLarge(): boolean {
    if (!this.active) return false;
    this.setCollapsed(!this.collapsed);
    this.ctx.announce(this.collapsed ? L('Chiffres réduits.', 'Figures collapsed.') : L('Grands chiffres. Touche C pour réduire.', 'Large figures. Press C to collapse.'));
    return true;
  }

  private setCollapsed(on: boolean): void {
    this.collapsed = on;
    this.el.classList.toggle('is-collapsed', on);
    this.r.collapse.setAttribute('aria-expanded', String(!on));
    this.r.collapse.lastElementChild!.textContent = on ? L('Agrandir', 'Expand') : L('Réduire', 'Collapse');
  }
}
