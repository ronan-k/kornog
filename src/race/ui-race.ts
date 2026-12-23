/**
 * « Régate »: the racing module. A full screen of numbers with five tabs under the thumb, which can
 * share the screen with the map or leave it whole. The clock and the signals go on when it is
 * closed; the GPS is the app's own (LivePosition), never a second watch.
 */
import { L } from '../i18n';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { AppContext } from '../app';
import { safeStorage } from '../state/storage';
import type { LatLon } from '../tools/geo';
import { showChartForNavigation } from '../map/chart-view';
import { claimTool } from '../tools/measure';
import { loadPolarPrefs, resolvePolar, sailSettings } from '../tools/polars';
import type { LivePosition } from '../tools/position';
import { CurrentGrid, fetchCurrentGrid } from '../tools/routing/current';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { briefingRequest, buildBriefing, modelsFromResponse, type BriefingResponse, type ModelWind } from './briefing';
import { firstBeat, type FirstBeat } from './first-beat';
import { MARK_KINDS, markTarget, midpoint } from './course';
import { distanceM } from './plane';
import { RaceSession, WARM_UP_MS, type Snapshot } from './session';
import { formatClock } from './timer';
import { gunText } from './ui-gun';
import { button, holdButton } from './ui-parts';
import { createCourseView } from './ui-course';
import { createLegView } from './ui-leg';
import { RaceMap } from './ui-map';
import { courseCodeOf } from './link';
import { createReviewView } from './ui-review';
import { createReceived } from './ui-share';
import { SignalSound } from './ui-sound';
import { createStartView } from './ui-start';
import type { MapMode, RaceUi, RaceView, ViewId } from './ui-types';
import { createWindView, type BriefingState } from './ui-wind';

export interface Race {
  open: () => void;
  close: () => void;
  /** Toolbar button; it also shows in the phone « Outils » sheet. */
  button: HTMLButtonElement;
}

const TABS: [ViewId, string][] = [['start', L('Départ', 'Start')], ['course', L('Parcours', 'Course')], ['leg', L('Bord', 'Leg')], ['wind', L('Vent', 'Wind')], ['review', L('Analyse', 'Review')]];
/** The map each screen opens with. */
const MAP_DEFAULT: Record<ViewId, MapMode> = { start: 'off', course: 'half', leg: 'off', wind: 'off', review: 'half' };
const MODE_NAMES: Record<MapMode, string> = { off: L('Carte', 'Map'), half: L('Plein', 'Full'), full: L('Chiffres', 'Numbers') };
const MODE_ARIA: Record<MapMode, string> = { off: L('Montrer la carte', 'Show the map'), half: L('Carte en plein écran', 'Full-screen map'), full: L('Revenir aux chiffres', 'Back to the numbers') };

const TICK_MS = 200;
/** After the gun, the start screen has nothing left to say to a boat whose crossing was not seen. */
const LEAD_MS = 60_000;
/** Touched this recently, a screen is in use and is not changed under the finger. */
const BUSY_MS = 10_000;
const REFIT_MS = 5000;
const FORECAST_TTL_MS = 30 * 60_000;
/** The forecast is asked again when the race place moves by more than this. */
const MOVED_M = 3000;
const HOUR = 3_600_000;
/** The tidal current is read again this often during a race. */
const CURRENT_MS = 5 * 60_000;

const FLAG = '<path d="M5 21V4"/><path d="M5 4h13l-4 4.5L18 13H5" fill="currentColor"/>';
const LOCK = '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>';

/** The address as the page was opened: the map rewrites it, without this part, before the module is ready. */
const openedWith = location.hash;

export function mountRace(ctx: AppContext, live: LivePosition, map: MapLibreMap | null): Race {
  const storage = safeStorage();
  const readBoat = () => {
    const prefs = loadPolarPrefs();
    return { polar: resolvePolar(prefs), sail: sailSettings(prefs) };
  };
  let boat = readBoat();
  const session = new RaceSession({ storage, now: Date.now, boat: () => boat });
  session.closeAbandoned();
  const drawing = new RaceMap(map, session);
  const sound = new SignalSound();

  let opened = false;
  let view: ViewId = 'start';
  let mode: MapMode = 'off';
  let release: (() => void) | null = null;
  let restoreLayer: (() => void) | null = null;
  /** The GPS and the screen lock were asked for by this module, not by the sailor: they are given back after the race. */
  let ownsGps = false;
  let ownsLock = false;
  /** Left with the start still far away: the GPS and the screen are given back until then. */
  let resting = false;
  let returnTo: HTMLElement | null = null;

  /* ---------------------------------------------------------------- forecast and current */

  let brief: BriefingState = { status: 'idle' };
  let briefAt: { place: LatLon; from: number; to: number; at: number } | null = null;
  let hours = 2;
  /** Wind of each model, from the same answer as the briefing. */
  let winds: ModelWind[] = [];
  let beat: { key: string; winds: ModelWind[]; is: FirstBeat | null } | null = null;
  let seq = 0;
  let currentGrid: CurrentGrid | null = null;
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;

  /** Where the race is: the line, else the first mark, else the boat, else the map. */
  const place = (): LatLon | null => {
    if (session.line) return midpoint(session.line.pin, session.line.committee);
    const mark = session.data.course.marks.find((m) => m.at)?.at;
    if (mark) return mark;
    const f = live.state.fix;
    if (f) return { lat: f.lat, lon: f.lon };
    const c = map?.getCenter().wrap();
    return c ? { lat: c.lat, lon: c.lng } : { lat: ctx.store.get().lat, lon: ctx.store.get().lon };
  };
  const raceWindow = () => {
    // A race over, or outlasting the time planned for it, says nothing of the hours to come
    const ahead = (t: number | null) => (t !== null && t + hours * HOUR > Date.now() ? t : null);
    const from = (session.phase === 'finished' ? null : ahead(session.data.timer.gunAt)) ?? ahead(session.data.plannedAt) ?? Math.ceil(Date.now() / 900_000) * 900_000;
    return { from, to: from + hours * HOUR };
  };

  const useCurrent = (force = false) => {
    const p = place();
    if (!currentGrid || !p || (!force && session.data.current?.source === 'manual')) return;
    const t = Math.max(Date.now(), session.phase === 'idle' ? raceWindow().from : 0);
    const c = currentGrid.at(p, t);
    const old = session.data.current;
    if (c && (!old || old.source !== 'forecast' || Math.abs(old.kn - c.kn) > 0.05 || Math.abs(old.to - c.to) > 3 || Math.abs((old.for ?? 0) - t) >= 60_000)) session.setCurrent({ ...c, source: 'forecast', for: t });
  };

  /** Worked out again only when what it rests on has changed. */
  const sideOfFirstBeat = (): FirstBeat | null => {
    const mark = session.data.course.marks[0];
    const to = mark && markTarget(mark);
    if (brief.status !== 'ready' || !to || !session.line) return null;
    const from = midpoint(session.line.pin, session.line.committee);
    const { current } = session.data;
    const startS = raceWindow().from / 1000;
    const key = JSON.stringify([from, to, startS, current?.kn, current?.to, boat]);
    if (beat?.key !== key || beat.winds !== winds) beat = { key, winds, is: firstBeat({ models: winds, from, mark: to, startS, polar: boat.polar, sail: boat.sail, current }) };
    return beat.is;
  };

  const running = () => session.phase === 'countdown' || session.phase === 'racing';
  let currentAt = Date.now();
  function refreshCurrent(): void {
    if (!running() || Date.now() - currentAt < CURRENT_MS) return;
    currentAt = Date.now();
    if ((currentGrid?.endMs ?? 0) > currentAt) useCurrent();
    else if (session.data.current?.source !== 'manual') void loadForecast();
  }

  const applyBriefing = () => {
    if (brief.status !== 'ready' || !brief.briefing) return;
    const b = brief.briefing;
    session.setForecast({ twd: b.start.twd, twsKn: b.start.twsKn, sigma: Math.max(10, b.start.spreadDeg), for: briefAt?.from });
  };

  async function loadForecast(force = false): Promise<void> {
    const p = place();
    if (!p) return;
    const { from, to } = raceWindow();
    if (!force && briefAt && distanceM(briefAt.place, p) < MOVED_M && briefAt.from === from && briefAt.to === to && Date.now() - briefAt.at < FORECAST_TTL_MS) {
      // Same forecast, but the wind may have been cleared by a new race
      if (session.data.wind?.source !== 'forecast') applyBriefing();
      return;
    }
    briefAt = { place: p, from, to, at: Date.now() };
    const mine = ++seq;
    if (brief.status !== 'ready') brief = { status: 'loading' };
    views[view].rebuild();
    ctx.loading.begin('race');
    try {
      const { url, cost, models } = briefingRequest(p.lat, p.lon, from / 1000, to / 1000, Date.now() / 1000);
      const r = await ctx.client.get<BriefingResponse>(url, { cost, ttlMs: FORECAST_TTL_MS });
      if (mine !== seq) return;
      winds = modelsFromResponse(r.data, models);
      const b = buildBriefing(winds, from / 1000, to / 1000);
      brief = { status: 'ready', briefing: b, stale: r.stale, at: r.fetchedAt };
      applyBriefing();
    } catch {
      if (mine === seq) brief = { status: 'error' };
    } finally {
      ctx.loading.end('race');
    }
    if (mine !== seq) return;
    if (opened) views[view].rebuild();
    const d = 0.06;
    const grid = await fetchCurrentGrid(ctx.client, { lats: [p.lat - d, p.lat + d], lons: [p.lon - d, p.lon + d] }, from, to, Date.now()).catch(() => null);
    if (mine !== seq) return;
    currentGrid = grid ? new CurrentGrid(grid) : null;
    useCurrent();
  }
  const reloadSoon = () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => void loadForecast(), 700);
  };

  /* ---------------------------------------------------------------- picking on the map */

  const pickText = h('p.race-pick__text', { role: 'status', 'data-testid': 'race-pick' });
  const pickBar = h('div.race-pick', { hidden: true }, pickText, button(L('Annuler', 'Cancel'), () => stopPick()));
  const onPickKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    stopPick();
  };
  const stopPick = () => {
    if (pickBar.hidden) return;
    drawing.pick(null);
    pickBar.hidden = true;
    delete el.dataset.picking;
    document.removeEventListener('keydown', onPickKey, true);
    layout();
  };
  const pick: RaceUi['pick'] = (prompt, done) => {
    if (!map) return;
    stopPick();
    live.setFollowing(false);
    pickText.textContent = prompt;
    pickBar.hidden = false;
    el.dataset.picking = '';
    document.addEventListener('keydown', onPickKey, true);
    layout();
    drawing.pick((p) => {
      if (!done(p)) stopPick();
    });
  };

  /* ---------------------------------------------------------------- screens */

  const plan = (ms: number | null) => {
    session.plan(ms);
    reloadSoon();
  };
  const ui: RaceUi = { ctx, live, session, map: drawing, hasMap: map !== null, sound, pick, stopPick, place, fit: (points) => fit(points), say: (t) => say(t), show: (id) => show(id), plan, boatName: () => L(`${boat.polar.label}, polaire à ${Math.round(boat.sail.efficiency * 100)} %`, `${boat.polar.label}, polar at ${Math.round(boat.sail.efficiency * 100)}%`) };
  const views: Record<ViewId, RaceView> = {
    start: createStartView(ui),
    course: createCourseView(ui),
    leg: createLegView(ui, () => {
      boat = readBoat();
      views.leg.rebuild();
    }),
    wind: createWindView(ui, {
      window: raceWindow,
      setStart: (ms) => plan(ms === null ? null : Math.max(Math.floor(Date.now() / 900_000) * 900_000, ms)),
      hours: () => hours,
      setHours: (v) => {
        hours = v;
        reloadSoon();
      },
      state: () => brief,
      firstBeat: sideOfFirstBeat,
      reload: () => void loadForecast(true),
      forecastCurrent: () => {
        if (currentGrid) useCurrent(true);
        else ui.say(L('Pas de courant prévu à cet endroit.', 'No current forecast for this place.'));
      }
    }),
    review: createReviewView(ui, () => boat)
  };

  /* ---------- top bar ---------- */
  const strip = h('button.race-strip', { type: 'button', 'data-testid': 'race-strip', title: L('Chrono, aller au départ', 'Timer, go to the start'), onclick: () => show('start') });
  const top = (label: string, paths: string, run: () => void, testId: string) => {
    const text = h('span', null, label);
    const b = h('button.race-top', { type: 'button', 'aria-label': label, 'data-testid': testId, onclick: run }, icon(paths), text);
    return { b, text };
  };
  const mapButton = top(L('Carte', 'Map'), ICONS.map, () => setMode(mode === 'off' ? 'half' : mode === 'half' ? 'full' : 'off'), 'race-map-mode');
  mapButton.b.hidden = map === null;
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const dayColor = themeColor?.content ?? '';
  const nightButton = top(L('Nuit', 'Night'), ICONS.moon, () => session.setSetting('night', !session.data.settings.night), 'race-night');
  const lockButton = top(L('Verrou', 'Lock'), LOCK, () => setLocked(true), 'race-lock');
  const closeButton = top(L('Fermer', 'Close'), ICONS.close, () => close(), 'race-close');
  // The race covers the map and its emergency button: it has its own, and one more over the lock
  const mobs = [h('div.race-mob', { hidden: true }, live.mob?.button()), h('div.race-mob', { hidden: true }, live.mob?.button())];
  const bar = h('header.race-bar', null, strip, mobs[0], h('div.race-tops', null, mapButton.b, nightButton.b, lockButton.b, closeButton.b));

  /* ---------- body, tabs, messages ---------- */
  const body = h('div.race-body', { id: 'race-body', role: 'tabpanel', tabindex: '-1' }, Object.values(views).map((v) => v.el));
  const tabs = TABS.map(([id, label]) => h('button.race-tab', { type: 'button', role: 'tab', id: `race-tab-${id}`, 'aria-controls': 'race-body', 'data-testid': `race-tab-${id}`, onclick: () => show(id) }, label));
  const tablist = h('nav.race-tabs', { role: 'tablist', 'aria-label': L('Écrans de régate', 'Race screens'), onkeydown: (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = (TABS.findIndex(([id]) => id === view) + step + TABS.length) % TABS.length;
    show(TABS[i][0]);
    tabs[i].focus();
  } }, tabs);
  const toast = h('p.race-toast', { role: 'status', hidden: true });
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const say = (text: string) => {
    toast.textContent = text;
    // Just above the tabs, never over the man-overboard button at the top; locked, that button is at the foot too: half-way
    const foot = lock.hidden ? tablist.offsetHeight : 0;
    toast.classList.toggle('race-toast--foot', foot > 0);
    toast.classList.toggle('race-toast--mid', !lock.hidden);
    toast.style.setProperty('--race-foot', `${foot}px`);
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 3500);
  };
  const gps = h('p.race-warning', { role: 'status', hidden: true });

  /* ---------- what must not be missed, whatever the screen ---------- */
  const ocsText = h('div.race-ocs', { hidden: true, 'data-testid': 'race-ocs' }, h('span', null, L('Au-dessus au coup de canon : si pavillon X, revenez', 'OCS, over at the gun: if flag X is up (individual recall), go back')), button(L('Pas rappelé', 'Not recalled'), () => session.notRecalled(), { testId: 'race-not-recalled' }));
  const gunLine = h('span');
  const gunAlert = h('div.race-ask.race-ask--gun', { hidden: true, 'data-testid': 'race-gun' }, gunLine, button(L('Pas rappelé', 'Not recalled'), () => session.notRecalled(), { testId: 'race-gun-ok' }));
  const missedLine = h('div.race-ask', { hidden: true, 'data-testid': 'race-missed-line' }, h('span', null, L('Ligne non coupée : vous l’avez passée hors des bouts. Revenez la couper.', 'Start line not crossed: you passed outside its ends. Go back and cross it.')), button(L('Compris', 'Got it'), () => session.dismissMissedLine(), { testId: 'race-missed-line-ok' }));
  const askText = h('span');
  const askYes = button('', () => session.answerPassed(true), { testId: 'race-passed-yes' });
  const askNo = button('', () => session.answerPassed(false), { testId: 'race-passed-no' });
  const ask = h('div.race-ask', { hidden: true, 'data-testid': 'race-passed' }, askText, h('div.race-ask__answers', null, askYes, askNo));
  const alerts = h('div.race-alerts', { role: 'status' }, ocsText, gunAlert, missedLine, ask);

  function paintAlerts(s: Snapshot): void {
    if (s.ask) {
      const text = L(`${s.ask.kind === 'finish' ? 'Arrivée' : 'Marque'} passée ? ${s.ask.kind === 'finish' ? '' : `(${MARK_KINDS[s.ask.kind].toLowerCase()})`}`.trim(), s.ask.kind === 'finish' ? 'Finish line crossed?' : `Mark passed? (${MARK_KINDS[s.ask.kind].toLowerCase()})`);
      const wrong = s.wrongSide;
      const said = !wrong ? text : s.ask.kind === 'gate' ? L('Porte passée par l’extérieur : pas comptée. Revenez passer entre les deux bouts.', 'Gate rounded from the outside: not counted. Go back and sail between its ends.') : L(`${MARK_KINDS[s.ask.kind]} laissée à ${wrong === 'port' ? 'bâbord' : 'tribord'}, le parcours la veut à ${wrong === 'port' ? 'tribord' : 'bâbord'} : pas comptée. Revenez la contourner.`, `${MARK_KINDS[s.ask.kind]} left to ${wrong}, the course wants it to ${wrong === 'port' ? 'starboard' : 'port'}: not counted. Go back and round it.`);
      if (askText.textContent !== said) {
        askText.textContent = said;
        ask.dataset.wrong = String(wrong !== null);
        askYes.textContent = wrong ? L('La compter', 'Count it') : L('Oui', 'Yes');
        askNo.textContent = wrong ? L('J’y retourne', 'Going back') : L('Non', 'No');
        askYes.setAttribute('aria-label', wrong ? L('La compter quand même, la marque n’était pas là', 'Count it anyway, the mark was not there') : L('Oui, passer à la marque suivante', 'Yes, go on to the next mark'));
        askNo.setAttribute('aria-label', wrong ? L('J’y retourne la contourner', 'Going back to round it') : L('Non, pas encore passée', 'No, not passed yet'));
      }
    }
    const told = s.gun ? gunText(s.gun) : '';
    const reworded = told !== '' && gunLine.textContent !== told;
    if (reworded) gunLine.textContent = told;
    const wanted: [HTMLElement, boolean][] = [[ocsText, s.ocs], [gunAlert, s.gun !== null], [missedLine, s.missedLine], [ask, s.ask !== null]];
    const changed = wanted.filter(([x, on]) => x.hidden === on);
    for (const [x, on] of changed) x.hidden = !on;
    // Locked, the panel is out of reach of screen readers, its messages too
    if (!lock.hidden && (reworded || changed.some(([x, on]) => on && (x === ocsText || x === gunAlert)))) ctx.announce((s.ocs ? ocsText : gunAlert).querySelector('span')!.textContent!);
    // They take room from the map
    if ((changed.length || reworded) && mode !== 'off') layout();
  }

  const recentre = button(L('Recentrer', 'Recentre'), () => {
    autoFit = true;
    fit();
  }, { cls: 'race-recentre', testId: 'race-recentre' });
  recentre.hidden = true;
  const lock = h('div.race-lock', { hidden: true }, mobs[1], holdButton(L('Déverrouiller', 'Unlock'), () => setLocked(false), 'race-unlock'));
  const panel = h('div.race-panel', null, bar, gps, alerts, body, tablist);
  const el = h('section.race', { hidden: true, 'aria-label': L('Régate', 'Race'), 'data-testid': 'race' }, panel, pickBar, recentre, toast, lock);
  const received = createReceived(ui, () => {
    ui.fit();
    show('start');
    void loadForecast();
  });
  el.append(received.el);
  const veil = h('div.race-veil', { hidden: true, 'aria-hidden': 'true' });
  map?.getContainer().append(veil);
  (document.getElementById('app') ?? document.body).append(el);

  const setLocked = (on: boolean) => {
    lock.hidden = !on;
    panel.inert = on;
    if (on) say(L('Écran verrouillé contre la pluie et les faux gestes.', 'Screen locked against rain and stray touches.'));
    (on ? lock.querySelector<HTMLElement>('[data-testid="race-unlock"]') : lockButton.b)?.focus();
  };

  /* ---------------------------------------------------------------- map frame */

  let autoFit = true;
  let lastFit = 0;

  /** Tells the map which part of it the panel covers. */
  function layout(): void {
    if (!opened) return;
    const shown = el.dataset.picking === undefined ? mode : 'full';
    el.dataset.map = shown;
    document.documentElement.dataset.raceMap = shown;
    mapButton.text.textContent = MODE_NAMES[mode];
    mapButton.b.setAttribute('aria-label', MODE_ARIA[mode]);
    if (map && shown !== 'off') {
      const r = panel.getBoundingClientRect();
      const side = r.width < innerWidth - 1;
      const cover = el.dataset.picking === undefined ? r : pickBar.getBoundingClientRect();
      const bottom = side && el.dataset.picking === undefined ? 0 : innerHeight - cover.top;
      document.documentElement.style.setProperty('--race-map-bottom', `${bottom}px`);
      const left = side && el.dataset.picking === undefined ? r.width : 0;
      document.documentElement.style.setProperty('--race-map-left', `${left}px`);
      map.setPadding({ top: 0, right: 0, bottom, left });
    }
  }

  function framed(): LatLon[] {
    const s = session.snapshot();
    const { pin, committee } = session.data.line;
    const own = s.boat ? [s.boat] : [];
    if (view === 'leg' && s.leg) return [...own, s.leg.target];
    const line = [pin, committee].filter((p) => p !== null);
    if (view === 'start') return [...line, ...own];
    return [...line, ...session.data.course.marks.flatMap((m) => [m.at, m.at2 ?? null]).filter((p) => p !== null), ...own];
  }

  function fit(points = framed()): void {
    if (!map || !opened || mode === 'off' || !points.length) return;
    lastFit = Date.now();
    if (live.state.following) live.setFollowing(false);
    drawing.fit(points, { top: 56, right: 48, bottom: innerWidth > innerHeight ? 84 : 48, left: 48 }, !ctx.settings.reducedMotion());
  }

  const onMapMove = (e: { originalEvent?: unknown }) => {
    if (e.originalEvent) autoFit = false;
  };

  function setMode(m: MapMode): void {
    mode = map ? m : 'off';
    autoFit = true;
    layout();
    draw();
    if (view !== 'review') fit();
  }

  function draw(): void {
    if (!opened) return;
    drawing.drawCourse();
    const s = session.snapshot();
    drawing.drawLaylines(view === 'leg' || view === 'start' ? s.boat : null);
  }

  function show(id: ViewId): void {
    stopPick();
    views[view].hidden?.();
    view = id;
    if (session.phase === 'racing') ledFor = session.data.timer.gunAt;
    TABS.forEach(([t], i) => {
      tabs[i].setAttribute('aria-selected', String(t === id));
      tabs[i].tabIndex = t === id ? 0 : -1;
      views[t].el.hidden = t !== id;
    });
    body.setAttribute('aria-labelledby', `race-tab-${id}`);
    body.scrollTop = 0;
    el.dataset.view = id;
    setMode(MAP_DEFAULT[id]);
    views[id].rebuild();
    const s = session.snapshot();
    views[id].update(s);
    paintAlerts(s);
    views[id].shown?.();
    if (id === 'wind' || id === 'start' || !session.data.wind) void loadForecast();
  }

  /* ---------------------------------------------------------------- clock */

  let ticker: ReturnType<typeof setInterval> | undefined;
  let lastDraw = 0;
  let lastPhase = session.phase;
  let crossed = session.data.startedAt;
  /** The gun after which the leg came up, or the sailor chose her screen herself: once is enough. */
  let ledFor: number | null = null;
  let touched = 0;
  for (const type of ['pointerdown', 'keydown', 'input']) body.addEventListener(type, () => (touched = Date.now()));

  /** Hands are full after the gun: the leg comes up at the crossing, or a minute later when none was seen. */
  function lead(): void {
    const { startedAt, timer, course, missedLine } = session.data;
    const now = Date.now();
    if (view === 'start' && session.phase === 'racing' && course.marks.some((m) => m.at)) {
      const across = startedAt !== null && startedAt !== crossed;
      const late = startedAt === null && ledFor !== timer.gunAt && now - timer.gunAt! >= LEAD_MS && !session.snapshot().ocs && missedLine !== 'seen';
      if ((across || late) && now - touched < BUSY_MS) return;
      if (across || late) show('leg');
    }
    crossed = startedAt;
  }

  function paintStrip(s: Snapshot): void {
    const text = s.remainingMs === null ? L('Chrono', 'Timer') : s.phase === 'finished' ? L('Terminée', 'Finished') : formatClock(s.remainingMs);
    if (strip.textContent !== text) strip.textContent = text;
    strip.dataset.phase = s.phase;
    strip.dataset.size = text.length > 6 ? 'hours' : text.length > 5 ? 'tens' : '';
  }

  function tick(): void {
    const due = session.tick();
    const set = session.data.settings;
    // After a freeze several may be due: the last one is the one that counts
    if (due.length) sound.play(due[due.length - 1].kind, set);
    for (const x of due) if (x.kind !== 'tick') ctx.announce(x.atS === 0 ? L('Départ !', 'Start!') : `${x.atS / 60} minute${x.atS > 60 ? 's' : ''}`);
    const phase = session.phase;
    const turned = phase !== lastPhase;
    lastPhase = phase;
    // The start announced long ahead gave the GPS back: time to look for it
    if (resting && !opened && running() && untilGun() <= WARM_UP_MS) take();
    if (opened && el.dataset.picking === undefined) {
      lead();
      if (turned && phase === 'finished' && (view === 'start' || view === 'leg')) show('review');
    }
    if (turned && !opened && !running()) {
      letGo();
      session.save();
      ctx.notices.dismiss('race-on');
    }
    refreshCurrent();
    if (opened && !document.hidden) {
      const s = session.snapshot();
      if (turned) views[view].rebuild();
      paintStrip(s);
      paintAlerts(s);
      views[view].update(s);
      const now = Date.now();
      if (now - lastDraw >= 1000 && mode !== 'off') {
        lastDraw = now;
        if (view === 'leg' || view === 'start') drawing.drawLaylines(s.boat);
        if (autoFit && now - lastFit > REFIT_MS && (view === 'leg' || view === 'start') && el.dataset.picking === undefined) fit();
      }
      recentre.hidden = autoFit || mode === 'off' || view === 'review' || el.dataset.picking !== undefined;
    }
    schedule();
  }

  /** The clock runs while the module is open or a race is on. */
  function schedule(): void {
    const wanted = opened || running();
    if (wanted && ticker === undefined) ticker = setInterval(tick, TICK_MS);
    if (!wanted && ticker !== undefined) {
      clearInterval(ticker);
      ticker = undefined;
    }
    toolbarButton.setAttribute('aria-pressed', String(wanted));
  }

  /* ---------------------------------------------------------------- open and close */

  const sync = () => {
    const { night } = session.data.settings;
    const changed = el.dataset.night !== String(night);
    el.dataset.night = String(night);
    nightButton.b.setAttribute('aria-pressed', String(night));
    veil.hidden = !(opened && night);
    document.documentElement.toggleAttribute('data-race-night', opened && night);
    // Android paints its bars in this colour: white bands would undo the night mode (Safari keeps its own)
    if (themeColor) themeColor.content = opened && night ? '#000000' : dayColor;
    if (changed) drawing.repaint();
  };

  const onResize = () => {
    layout();
    if (view !== 'review') fit();
  };

  function open(): void {
    if (opened) return;
    returnTo = document.activeElement as HTMLElement | null;
    ctx.store.update({ point: null });
    ctx.notices.dismiss('race-on');
    // One tool at a time owns the touches on the map; Escape closes it
    release = claimTool(ctx, 'race', leave);
    opened = true;
    boat = readBoat();
    el.hidden = false;
    document.documentElement.dataset.race = 'on';
    // A racing map is a chart; without a map there is nothing to switch
    restoreLayer = map ? showChartForNavigation(ctx) : null;
    drawing.attach();
    map?.on('movestart', onMapMove);
    addEventListener('resize', onResize);
    take();
    sync();
    show(session.phase === 'racing' ? 'leg' : session.phase === 'finished' ? 'review' : view);
    schedule();
    tick();
    body.focus({ preventScroll: true });
  }

  /** GPS and screen, for as long as the race needs them. */
  function take(): void {
    resting = false;
    const off = live.state.status === 'off';
    if (off || live.state.status === 'error') live.start();
    if (off) ownsGps = live.supported;
    if (!live.state.wakeLock) {
      ownsLock = true;
      void live.setWakeLock(true);
    }
  }
  const untilGun = () => (session.data.timer.gunAt ?? 0) - Date.now();

  function letGo(): void {
    if (ownsLock) void live.setWakeLock(false);
    if (ownsGps) live.stop();
    ownsLock = ownsGps = false;
  }

  function leave(): void {
    opened = false;
    stopPick();
    setLockedOff();
    views[view].hidden?.();
    drawing.detach();
    restoreLayer?.();
    restoreLayer = null;
    map?.off('movestart', onMapMove);
    map?.setPadding({ top: 0, right: 0, bottom: 0, left: 0 });
    removeEventListener('resize', onResize);
    el.hidden = true;
    delete document.documentElement.dataset.race;
    delete document.documentElement.dataset.raceMap;
    sync();
    session.save();
    // A race on the way keeps its GPS and its screen; otherwise leave things as they were
    if (!running()) letGo();
    else if (untilGun() > WARM_UP_MS) {
      letGo();
      resting = true;
      ctx.notices.show({ id: 'race-on', kind: 'info', timeout: 8000, text: L('Le compte à rebours continue. Rouvrez « Régate » dix minutes avant le départ, écran allumé.', 'The countdown goes on. Open “Race” again ten minutes before the start, with the screen on.'), actions: [{ label: L('Revenir', 'Go back'), run: open }] });
    }
    else ctx.notices.show({ id: 'race-on', kind: 'info', timeout: 8000, text: L('La régate continue : chrono, signaux et trace restent actifs.', 'The race goes on: timer, signals and track stay active.'), actions: [{ label: L('Revenir', 'Go back'), run: open }] });
    schedule();
    if (returnTo?.isConnected) returnTo.focus();
  }
  const setLockedOff = () => {
    lock.hidden = true;
    panel.inert = false;
  };
  const close = () => release?.();

  const toolbarButton = h('button.btn.btn--icon.surface', { type: 'button', 'aria-label': L('Régate', 'Race'), title: L('Régate : départ, parcours, analyse', 'Race: start, course, review'), 'aria-pressed': 'false', 'data-testid': 'race-open', onclick: open }, icon(FLAG));

  /* ---------------------------------------------------------------- wiring */

  let seen = 0;
  live.subscribe((s) => {
    // Stopped or switched off by the sailor: whatever is started next is theirs
    if (s.status === 'off') ownsGps = false;
    if (!s.wakeLock) ownsLock = false;
    if (s.fix && s.motion && s.fix.t !== seen) {
      seen = s.fix.t;
      if (opened || ticker !== undefined) session.onFix(s.fix, s.motion);
      // The first position flies the map to the boat: take the frame back
      if (opened && s.following && mode !== 'off') queueMicrotask(() => view !== 'review' && fit());
    }
    if (!s.fix) session.forgetFix();
    for (const m of mobs) m.hidden = !live.mob || s.status === 'off';
    const { track } = session;
    const text =
      s.status === 'error'
        ? (s.error ?? '')
        : s.status === 'locating'
          ? L('Recherche du GPS…', 'Looking for the GPS…')
          : opened && track.full
            ? L('Trace pleine : la suite n’est plus enregistrée. Exportez-la puis touchez « Nouvelle course » (onglet Analyse).', 'Track full: nothing more is being recorded. Export it, then press “New race” (Review tab).')
            : opened && !session.saved
              ? L('Stockage plein ou bloqué : la course (chrono, ligne, marques) sera perdue si la page se ferme.', 'Storage full or blocked: the race (timer, line, marks) will be lost if the page closes.')
              : opened && !track.saved
                ? L('Stockage plein ou bloqué : la trace sera perdue si la page se ferme.', 'Storage full or blocked: the track will be lost if the page closes.')
                : opened && !s.wakeLock && s.status === 'active'
                  ? L('L’écran peut s’éteindre : coupez la veille automatique.', 'The screen may go off: turn off auto-lock.')
                  : '';
    gps.textContent = text;
    gps.hidden = text === '';
  });
  session.subscribe(() => {
    if (!opened) return;
    sync();
    views[view].rebuild();
    // At once, not at the next tick: a sync must show under the finger
    const s = session.snapshot();
    paintStrip(s);
    paintAlerts(s);
    views[view].update(s);
    draw();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) session.save();
    else if (ticker !== undefined) tick();
  });
  addEventListener('pagehide', () => session.save());
  // A reloaded page may not sound before a touch: any touch in the module gives the sound back
  el.addEventListener('pointerdown', () => {
    if (session.data.settings.sound && !sound.ready) sound.unlock();
  });

  /* ---------------------------------------------------------------- a course in the address */

  /** Reads the course the page was opened with, then takes it out of the address: a link shared later is not this one. */
  function readLink(hash: string): void {
    const code = courseCodeOf(hash);
    if (code === null) return;
    if (courseCodeOf(location.hash) !== null) history.replaceState(history.state, '', `${location.pathname}${location.search}`);
    open();
    const error = received.read(code);
    if (error) {
      close();
      ctx.notices.show({ id: 'race-link', kind: 'error', text: error });
    }
  }
  addEventListener('hashchange', () => readLink(location.hash));

  schedule();
  if (ticker !== undefined) {
    // Reloaded in the middle of a race: the clock is right, the GPS and the sound need the sailor
    ctx.notices.show({ id: 'race-on', kind: 'info', timeout: 0, text: L('Une régate est en cours.', 'A race is under way.'), actions: [{ label: L('Reprendre', 'Resume'), run: () => (sound.unlock(), open()) }] });
  }

  readLink(location.hash || openedWith);
  return { open, close, button: toolbarButton };
}
