/**
 * « Rentrer avant »: a line on the screens used under way, and the few choices behind it. One
 * control holds the goal and the answer; each screen shows a view of it. The answer is computed again
 * from the GPS every five minutes or half a mile, and says from when it is.
 */
import '../styles/under-way.css';
import { L, LOCALE } from '../i18n';
import type { AppContext } from '../app';
import { estimateCost } from '../data/point-client';
import { KN_PER_MS } from '../data/units';
import { forecastWindUrl, WIND_DAYS, WIND_VARIABLES } from '../data/wind-request';
import { sunEvents } from '../panels/day-summary';
import type { ForecastResponse } from '../panels/meteogram';
import { parseStoredObject, safeStorage } from '../state/storage';
import { Favourites } from '../tools/favourites';
import { destination, haversine, KM_PER_NM, type LatLon } from '../tools/geo';
import { ageText } from '../tools/fix-words';
import { clockText } from '../tools/nav-events';
import { loadPolarPrefs, resolvePolar, sailSettings } from '../tools/polars';
import type { LivePosition, LiveState } from '../tools/position';
import { crossings, crossingText, trackNodes } from '../tools/routing/passages';
import { before, lineBack, nextWallTime, turnBack, type TurnBackResult } from '../tools/turn-back';
import { createLineForecast, createWayHome, reachKm, turnBackWords, type TurnBackGoal, type WayHome, type Words } from '../tools/turn-back-plan';
import { quantisePlace } from './cockpit-data';
import { advancedFold } from './advanced';
import { h, icon } from './dom';
import { ICONS } from './icons';
import { tieMarks } from './next-event';

export const TURN_BACK_KEY = 'kornog.turnback.v1';
const START_KEY = 'kornog.turnback.start.v1';
/** The outing goes on while the GPS was on less than this long ago: a reload does not begin another. */
const SAME_OUTING_MS = 3 * 3_600_000;
const AGAIN_MS = 5 * 60_000;
const AGAIN_NM = 0.5;
const RETRY_MS = 2 * 60_000;
/** Older than this, a position cannot give a time to turn back. */
const SILENT_MS = 2 * 60_000;
/** An answer older than this is told as old. */
const OLD_MS = 15 * 60_000;
const HOME_NM = 0.2;
const TICK_MS = 15_000;
/** The return may end this long after the deadline: the forecast is asked up to there. */
const AFTER_MS = 12 * 3_600_000;
const MARGINS = [0, 15, 30, 45, 60, 90, 120];
const MARGIN_MIN = 30;
/** Speeds kept to even out the waves, one a position. */
const SPEEDS = 60;

/** What the navigation gives: the points ahead, and those behind in the order of the way back. */
export interface FollowedLine {
  points: LatLon[];
  behind: LatLon[];
  /** Mean speed along the route up to the arrival shown; null when no hour is. */
  paceKn: number | null;
}

interface Answer {
  result: TurnBackResult;
  at: number;
  from: LatLon;
  notes: string[];
  /** When it was last asked for, and whether that failed: the answer is then that of `at`. */
  triedAt: number;
  failed: boolean;
}

interface View {
  el: HTMLElement;
  line: HTMLElement;
  detail: HTMLElement;
  notes: HTMLElement;
  sync: () => void;
}

const isPlace = (v: unknown): v is LatLon & { name: string } => {
  const p = v as { lat?: unknown; lon?: unknown; name?: unknown } | null;
  return Boolean(p) && Number.isFinite(p!.lat) && Number.isFinite(p!.lon) && typeof p!.name === 'string';
};

/** One jump of the GPS must not send the boat across the ocean: a mean would. */
function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : 0;
}

function readGoal(): TurnBackGoal | null {
  const v = parseStoredObject(safeStorage()?.getItem(TURN_BACK_KEY)) as Partial<TurnBackGoal>;
  if (!isPlace(v.home) || typeof v.deadlineMs !== 'number' || typeof v.tz !== 'string') return null;
  // The goal of a past outing
  if (Date.now() > v.deadlineMs + AFTER_MS) return null;
  return { home: v.home, kind: v.kind === 'sunset' ? 'sunset' : 'time', deadlineMs: v.deadlineMs, marginMin: MARGINS.includes(v.marginMin!) ? v.marginMin! : MARGIN_MIN, tz: v.tz };
}

function store(key: string, value: unknown): void {
  try {
    safeStorage()?.setItem(key, value === null ? '' : JSON.stringify(value));
  } catch {
    // storage blocked: kept until the page closes
  }
}

export class TurnBackControl {
  /** Set by the navigation: null when it follows no route. */
  route: (() => FollowedLine | null) | null = null;
  /** Other wind limits than « Mes limites », set for the outing. */
  limits: (() => { windKn: number; gustKn: number } | null) | null = null;
  private goal = readGoal();
  private start: (LatLon & { name: string; t: number; seen: number }) | null = null;
  private answer: Answer | null = null;
  private busy = false;
  private seq = 0;
  private speeds: number[] = [];
  private lastFix: unknown = null;
  private views: View[] = [];
  private live_: LiveState;
  /** The most pressing step already announced. */
  private stage = 0;
  private ticker: ReturnType<typeof setInterval>;
  private unsub: () => void;
  private wayHome: (points: LatLon[]) => Promise<WayHome>;
  private forecast: ReturnType<typeof createLineForecast>;

  constructor(private ctx: AppContext, live: LivePosition, opts: { wayHome?: (points: LatLon[]) => Promise<WayHome> } = {}) {
    this.live_ = live.state;
    this.wayHome = opts.wayHome ?? createWayHome(ctx);
    this.forecast = createLineForecast(ctx);
    const kept = parseStoredObject(safeStorage()?.getItem(START_KEY)) as { t?: unknown; seen?: unknown };
    if (isPlace(kept) && typeof kept.t === 'number' && typeof kept.seen === 'number') this.start = kept as NonNullable<TurnBackControl['start']>;
    this.unsub = live.subscribe((s) => this.onLive(s));
    this.ticker = setInterval(() => this.update(), TICK_MS);
  }

  destroy(): void {
    clearInterval(this.ticker);
    this.unsub();
    this.seq++;
  }

  private onLive(s: LiveState): void {
    this.live_ = s;
    const { fix } = s;
    if (fix && fix !== this.lastFix) {
      this.lastFix = fix;
      const now = Date.now();
      if (!this.start || now - this.start.seen > SAME_OUTING_MS) this.start = { lat: fix.lat, lon: fix.lon, t: fix.t, seen: 0, name: L('Départ', 'Start') };
      if (now - this.start.seen > 60_000) {
        this.start.seen = now;
        store(START_KEY, this.start);
      }
      this.speeds.push(s.motion?.sogKt ?? 0);
      if (this.speeds.length > SPEEDS) this.speeds.shift();
    }
    this.update();
  }

  /* ---------------------------------------------------------------- calculation */

  private update(): void {
    const { goal } = this;
    const { fix } = this.live_;
    const now = Date.now();
    // Home again: the hour to turn back means nothing any more, and must not ring later
    const home = fix !== null && this.atHome(fix);
    if (home) this.answer = null;
    const { answer } = this;
    if (goal && fix && !home && now - fix.t <= SILENT_MS && !this.busy && now < goal.deadlineMs + AFTER_MS) {
      const due = !answer || now - answer.triedAt >= (answer.failed ? RETRY_MS : AGAIN_MS) || (!answer.failed && now - answer.at > 60_000 && haversine(answer.from, fix) > AGAIN_NM * KM_PER_NM);
      if (due) void this.compute(goal, { lat: fix.lat, lon: fix.lon }, now);
    }
    this.draw();
  }

  private atHome(p: LatLon): boolean {
    return this.goal !== null && haversine(p, this.goal.home) < HOME_NM * KM_PER_NM;
  }

  private async compute(goal: TurnBackGoal, here: LatLon, now: number): Promise<void> {
    this.busy = true;
    const mine = ++this.seq;
    const done = (result: TurnBackResult, notes: string[] = [], failed = false) => {
      if (mine !== this.seq) return;
      const kept = this.answer;
      // Missing data never takes away an hour already given: it is dated, and its alert still comes
      if ((failed || (!result.ok && result.kind === 'no-wind')) && kept && !('message' in kept.result)) this.answer = { ...kept, triedAt: now, failed: true };
      else this.answer = { result, at: now, from: here, notes, triedAt: now, failed };
    };
    try {
      const route = this.route?.() ?? null;
      // The speed of the moment, on the heading of the moment, says nothing of the legs ahead
      const pace = route?.paceKn ?? null;
      const speedKn = pace ?? median(this.speeds);
      const reach = reachKm(speedKn, goal.deadlineMs - now);
      const { motion } = this.live_;
      const cog = motion?.moving ? motion.cogDeg : null;
      const out = before(route ? [here, ...route.points] : cog !== null && reach > 0 ? [here, destination(here, cog, reach)] : [here], reach);
      const start = route?.behind[route.behind.length - 1];
      // Along the route already sailed when home is its start: that way is known
      const sailed = route && start && haversine(start, goal.home) < HOME_NM * KM_PER_NM;
      const way: WayHome = sailed ? { points: [here, ...route.behind], checked: true } : await this.wayHome([here, goal.home]);
      const line = lineBack(out, way.points);
      const f = await this.forecast(line, goal.deadlineMs + AFTER_MS, now);
      const prefs = loadPolarPrefs();
      const polar = resolvePolar(prefs);
      const sail = sailSettings(prefs);
      const result = turnBack({ now, out, home: way.points, speedKn: out.length > 1 ? speedKn : 0, deadlineMs: goal.deadlineMs, marginMs: goal.marginMin * 60_000, polar, sail, wind: f.wind, gust: f.gust, current: f.current ?? undefined });
      const kn = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 }).format(speedKn);
      const gap = 'message' in result ? 'none' : result.streamGap;
      const notes = [
        out.length === 1 ? L('Jusque-là, le bateau est supposé rester ici.', 'Until then, the boat is assumed to stay here.') : route ? L(`Jusque-là : suite de la route à ${kn} nd, ${pace === null ? 'votre vitesse actuelle' : 'l’allure de l’arrivée affichée'}, puis retour par le même chemin.`, `Until then: on along the route at ${kn} kn, ${pace === null ? 'your present speed' : 'the pace of the arrival shown'}, then back the same way.`) : L(`Jusque-là : même cap à ${kn} nd, puis retour par le même chemin.`, `Until then: same course at ${kn} kn, then back the same way.`),
        L(`Retour à la voile : ${polar.label}, rendement ${Math.round(prefs.efficiency * 100)} %. Vent prévu, prévision reçue à ${clockText(f.fetchedAt, now, goal.tz)}${f.stale ? ', hors ligne' : ''}.`, `Sailing back: ${polar.label}, efficiency ${Math.round(prefs.efficiency * 100)}%. Forecast wind, received at ${clockText(f.fetchedAt, now, goal.tz)}${f.stale ? ', offline' : ''}.`),
        f.current && gap !== 'all' ? (gap === 'part' ? L('Courant inconnu sur une partie du retour, compté nul là ; il peut retarder le retour.', 'Current unknown on part of the way back, counted as none there; it may delay the return.') : L('Courant du modèle compté ; il sous-estime les passages resserrés.', 'Model current counted; it understates the narrows.')) : L('Courant non pris en compte : pas de prévision ici.', 'Current not taken into account: no forecast here.'),
        ...(way.checked ? [] : [L('Côte non vérifiée : la ligne du retour peut traverser la terre, et le vrai chemin être plus long.', 'Coast not checked: the line back may cross land, and the real way be longer.')])
      ];
      if (result.ok) {
        const fmt = new Intl.DateTimeFormat(LOCALE, { timeZone: goal.tz, hour: '2-digit', minute: '2-digit' });
        const { units } = this.ctx.settings.get();
        for (const c of crossings(trackNodes(result.back, result.track), () => null)) if (c.against || c.across || !c.stream) notes.unshift(crossingText(c, fmt, units));
        if (result.because) notes.unshift(result.because === 'current' ? L('En partant plus tard, un courant trop fort arrête le voilier.', 'Leaving later, too strong a stream stops the boat.') : result.because === 'calm' ? L('En partant plus tard, le voilier rencontre un calme où il n’avance plus.', 'Leaving later, the boat meets a calm where it makes no way.') : L('En partant plus tard, le retour sort de la prévision de vent.', 'Leaving later, the return goes past the wind forecast.'));
      }
      done(result, notes);
    } catch {
      done({ ok: false, kind: 'no-wind', message: L('La prévision du vent n’a pas pu être chargée. Nouvel essai dans 2 minutes.', 'The wind forecast could not be loaded. Trying again in 2 minutes.') }, [], true);
    } finally {
      if (mine === this.seq) {
        this.busy = false;
        this.draw();
      }
    }
  }

  /* ---------------------------------------------------------------- words */

  private words(now: number): Words {
    const { goal, answer } = this;
    if (!goal) return { line: L('Rentrer avant…', 'Be back before…'), detail: L('L’heure limite pour faire demi-tour, selon la prévision.', 'The latest time to turn back, by the forecast.'), tone: 'plain' };
    const { fix } = this.live_;
    const silent = fix ? now - fix.t > SILENT_MS : false;
    if (fix && !silent && this.atHome(fix)) return { line: L('Vous êtes au lieu de retour', 'You are at the place to come back to'), detail: `${goal.home.name}`, tone: 'plain' };
    const why = !fix ? L('En attente de la position GPS.', 'Waiting for the GPS position.') : silent ? L(`GPS muet depuis ${ageText(now - fix.t)}.`, `GPS silent for ${ageText(now - fix.t)}.`) : '';
    if (!answer) return why ? { line: L('Demi-tour non calculé', 'Turn-back time not computed'), detail: why, tone: 'unknown' } : { line: L('Demi-tour : calcul en cours…', 'Turn-back time: computing…'), detail: '', tone: 'plain' };
    const { units, window: limits, windowChosen } = this.ctx.settings.get();
    const own = this.limits?.();
    const w = turnBackWords(goal, answer.result, now, { units, limits: own ? { windKn: own.windKn, gustKn: own.gustKn, chosen: true } : { windKn: limits.windMax * KN_PER_MS, gustKn: limits.gustMax * KN_PER_MS, chosen: windowChosen } });
    const old = now - answer.at > OLD_MS;
    const kept = answer.failed && !('message' in answer.result);
    if (!why && !old && !kept) return w;
    const at = clockText(answer.at, now, goal.tz);
    const dated = kept ? L(`Calculé à ${at}, prévision non rechargée depuis.`, `Computed at ${at}, forecast not reloaded since.`) : L(`Calculé à ${at}.`, `Computed at ${at}.`);
    return { line: w.line, detail: `${w.detail} ${dated} ${why}`.trim(), tone: old && w.tone === 'plain' ? 'unknown' : w.tone, stage: w.stage };
  }

  private draw(): void {
    const now = Date.now();
    const said = this.words(now);
    const w = { ...said, line: tieMarks(said.line), detail: tieMarks(said.detail) };
    const notes = this.goal && this.answer ? [...this.answer.notes, L(`Calculé à ${clockText(this.answer.at, now, this.goal.tz)}, puis toutes les 5 minutes. Aucune alarme quand Kornog est fermé.`, `Computed at ${clockText(this.answer.at, now, this.goal.tz)}, then every 5 minutes. No alarm when Kornog is closed.`)] : [];
    const key = notes.join('|');
    for (const v of this.views) {
      if (v.line.textContent !== w.line) v.line.textContent = w.line;
      if (v.detail.textContent !== w.detail) v.detail.textContent = w.detail;
      v.el.dataset.tone = w.tone;
      v.el.dataset.on = String(this.goal !== null);
      if (v.notes.dataset.key !== key) {
        v.notes.dataset.key = key;
        v.notes.replaceChildren(...notes.map((n) => h('li', null, h('span', null, tieMarks(n)))));
      }
    }
    const stage = w.stage ?? 0;
    // Back to a calm answer: the next alert is a new one. An unknown one clears nothing
    if (w.tone === 'plain') this.stage = 0;
    if (stage > this.stage) {
      this.stage = stage;
      this.ctx.announce(`${w.line}. ${w.detail}`);
      try {
        navigator.vibrate?.([220, 110, 220]);
      } catch {
        // not supported
      }
    }
  }

  /* ---------------------------------------------------------------- choices */

  private places(): (LatLon & { name: string })[] {
    const behind = this.route?.()?.behind;
    const first = behind?.[behind.length - 1];
    const out: (LatLon & { name: string })[] = [];
    if (first) out.push({ lat: first.lat, lon: first.lon, name: L('Départ de la route', 'Start of the route') });
    if (this.start) out.push({ lat: this.start.lat, lon: this.start.lon, name: L(`Départ (GPS de ${clockText(this.start.t, Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone)})`, `Start (GPS at ${clockText(this.start.t, Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone)})`) });
    const { point } = this.ctx.store.get();
    if (point) out.push({ lat: point.lat, lon: point.lon, name: point.name ?? L('Point sélectionné', 'Selected point') });
    for (const f of new Favourites().list()) out.push({ lat: f.lat, lon: f.lon, name: f.name });
    const kept = this.goal?.home;
    if (kept && !out.some((p) => haversine(p, kept) < 0.01)) out.unshift(kept);
    return out;
  }

  /** The clock of a place: from its forecast, which the screens around ask too; the device's without it. */
  private async zone(p: LatLon): Promise<string> {
    const q = quantisePlace(p.lat, p.lon);
    try {
      const r = await this.ctx.client.get<ForecastResponse>(forecastWindUrl(q.lat, q.lon), { cost: estimateCost({ variables: WIND_VARIABLES.length, days: WIND_DAYS }), ttlMs: 30 * 60_000 });
      return r.data.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    }
  }

  /** The words of what is wrong with the choices, or null. */
  private async set(home: LatLon & { name: string }, kind: TurnBackGoal['kind'], hhmm: string, marginMin: number): Promise<string | null> {
    const now = Date.now();
    const tz = await this.zone(home);
    const set = sunEvents(now / 1000, 24, home.lat, home.lon).find((e) => e.kind === 'set');
    const deadlineMs = kind === 'sunset' ? (set ? set.t * 1000 : null) : nextWallTime(hhmm, now, tz);
    if (deadlineMs === null) return kind === 'sunset' ? L('Le soleil ne se couche pas ici dans les 24 heures : choisissez une heure.', 'The sun does not set here within 24 hours: choose a time.') : L('Indiquez une heure, par exemple 18:00.', 'Give a time, for example 18:00.');
    this.goal = { home, kind, deadlineMs, marginMin, tz };
    store(TURN_BACK_KEY, this.goal);
    this.restart();
    return null;
  }

  private restart(): void {
    this.seq++;
    this.busy = false;
    this.answer = null;
    this.stage = 0;
    this.update();
    for (const v of this.views) v.sync();
  }

  private clear(): void {
    this.goal = null;
    store(TURN_BACK_KEY, null);
    this.restart();
    this.ctx.announce(L('Heure de retour retirée.', 'Return time removed.'));
  }

  /** A view of the control, for one screen. */
  view(testid: string): HTMLElement {
    const line = h('strong.next-event__line');
    const detail = h('span.next-event__detail');
    const notes = h('ul.next-event__list');
    const error = h('p.turn-back__error', { role: 'alert', hidden: true });
    const radio = (value: TurnBackGoal['kind'], label: string) => {
      const input = h('input', { type: 'radio', name: `${testid}-kind`, value });
      return { input, el: h('label.turn-back__radio', null, input, label) };
    };
    const sunset = radio('sunset', L('Coucher du soleil', 'Sunset'));
    const time = radio('time', L('Heure', 'Time'));
    const clock = h('input.input', { type: 'time', value: '18:00', 'aria-label': L('Heure de retour, à l’heure du lieu', 'Return time, by the clock of the place') });
    clock.addEventListener('change', () => (time.input.checked = true));
    const where = h('select.select');
    const margin = h('select.select', null, ...MARGINS.map((m) => h('option', { value: String(m) }, m ? `${m} min` : L('Aucune', 'None'))));
    let choices: (LatLon & { name: string })[] = [];
    const sync = () => {
      const g = this.goal;
      choices = this.places();
      where.replaceChildren(...choices.map((p, i) => h('option', { value: String(i) }, p.name)));
      if (g) where.value = String(Math.max(0, choices.findIndex((p) => haversine(p, g.home) < 0.01)));
      sunset.input.checked = g?.kind !== 'time';
      time.input.checked = g?.kind === 'time';
      if (g?.kind === 'time') clock.value = new Intl.DateTimeFormat('en-GB', { timeZone: g.tz, hour: '2-digit', minute: '2-digit' }).format(g.deadlineMs);
      margin.value = String(g?.marginMin ?? MARGIN_MIN);
      go.textContent = g ? L('Recalculer', 'Compute again') : L('Calculer', 'Compute');
      stop.hidden = !g;
      error.hidden = true;
      say();
      advanced.sync();
    };
    // The answer depends on them: said, since their controls are folded
    const assumed = h('p.turn-back__assumed');
    const say = () => {
      const home = choices[Number(where.value)]?.name ?? L('lieu inconnu', 'unknown place');
      const m = Number(margin.value);
      assumed.textContent = tieMarks(L(`Retour à : ${home}, ${m ? `avec ${m}\u00a0min de marge` : 'sans marge'}.`, `Back to: ${home}, ${m ? `with ${m}\u00a0min to spare` : 'no margin'}.`));
    };
    const advanced = advancedFold(
      { testid: `${testid}-advanced`, changed: () => Number(where.selectedIndex > 0) + Number(margin.value !== String(MARGIN_MIN)), reset: () => {
        where.selectedIndex = 0;
        margin.value = String(MARGIN_MIN);
        say();
      } },
      h('label.turn-back__field', null, L('Où', 'Where'), where),
      h('label.turn-back__field', null, L('Marge de sécurité', 'Safety margin'), margin)
    );
    where.addEventListener('change', say);
    margin.addEventListener('change', say);
    const go = h('button.nav-hud__btn.turn-back__go', { type: 'submit', 'data-testid': `${testid}-start` });
    const stop = h('button.nav-hud__btn', { type: 'button', hidden: true, 'data-testid': `${testid}-stop`, onclick: () => this.clear() }, L('Retirer', 'Remove'));
    const form = h(
      'form.turn-back__form',
      { hidden: true },
      h('fieldset.turn-back__when', null, h('legend', null, L('Être rentré avant', 'Be back before')), sunset.el, h('span.turn-back__time', null, time.el, clock)),
      assumed,
      error,
      h('div.turn-back__row', null, go, stop),
      notes,
      advanced.root
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const home = choices[Number(where.value)];
      if (!home) {
        error.textContent = L('Aucun lieu de retour : attendez la position GPS ou choisissez un favori.', 'No place to come back to: wait for the GPS position or choose a favourite.');
        error.hidden = false;
        advanced.open(where);
        return;
      }
      void this.set(home, time.input.checked ? 'time' : 'sunset', clock.value, Number(margin.value)).then((wrong) => {
        error.textContent = wrong ?? '';
        error.hidden = !wrong;
      });
    });
    const button = h('button.next-event__btn', { type: 'button', 'aria-expanded': 'false', onclick: () => {
      const open = form.hidden;
      if (open) sync();
      form.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    } }, h('span.next-event__text', null, line, detail), icon(ICONS.chevron));
    const el = h('section.next-event.turn-back', { 'aria-label': L('Rentrer avant', 'Be back before'), 'data-testid': testid, 'data-tone': 'plain', 'data-on': 'false' }, button, form);
    this.views.push({ el, line, detail, notes, sync });
    this.draw();
    return el;
  }
}
