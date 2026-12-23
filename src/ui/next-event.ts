/**
 * The « what comes next » line of the navigation and the cockpit: the nearest event, tap for the
 * list. It reads the same wind request as the screens around it, so nothing more is asked for but the
 * name of the model, which the cockpit asks too.
 */
import '../styles/under-way.css';
import { L } from '../i18n';
import type { AppContext } from '../app';
import { estimateCost } from '../data/point-client';
import { forecastWindUrl, NEAR_KM, WIND_DAYS, WIND_VARIABLES } from '../data/wind-request';
import { KN_PER_MS } from '../data/units';
import type { ForecastResponse } from '../panels/meteogram';
import { fetchSources, segmentAt, type Sources } from '../panels/sources';
import { destination, KM_PER_NM, type LatLon } from '../tools/geo';
import { outlook, type Outlook, type SeaForecast } from '../tools/nav-events';
import { shouldRefetchWind, type WindPoint } from '../tools/nav-math';
import type { LivePosition } from '../tools/position';
import { quantisePlace } from './cockpit-data';
import { h, icon } from './dom';
import { ICONS } from './icons';

/** A failed request is tried again after this. */
const RETRY_MS = 5 * 60_000;
/** The sentences are to the minute: no need to compute them at every second. */
const EVERY_MS = 10_000;
/** Without a route, the narrows are looked for this far on the course. */
const COURSE_NM = 15;

/** French puts a space before « : » and the like: it must not open a line. */
export const tieMarks = (s: string): string => s.replace(/ ([:;!?»%])/g, '\u00a0$1');

/** What the navigation knows of the route: null when none is under way. */
export interface RouteAhead {
  points: LatLon[];
  waypoint: { number: number; total: number; name?: string; etaMs: number; source: string } | null;
}

export class NextEvent {
  readonly el: HTMLElement;
  private button: HTMLButtonElement;
  private line = h('strong.next-event__line');
  private detail = h('span.next-event__detail');
  private list = h('ul.next-event__list', { hidden: true });
  private forecast: SeaForecast = { status: 'loading' };
  private tz: string | null = null;
  private asked: WindPoint | null = null;
  private failedAt = 0;
  private seq = 0;
  private doneAt = 0;
  private placed = false;
  private listKey = '';
  /** Other limits than « Mes limites », in knots, set for the outing. */
  limits: (() => { windKn: number; gustKn: number } | null) | null = null;

  /** An alert beside this card already tells the wind of now. */
  windSaid = false;

  constructor(private ctx: AppContext, private live: LivePosition, private route: () => RouteAhead | null, testid: string) {
    this.button = h('button.next-event__btn', { type: 'button', 'aria-expanded': 'false', onclick: () => this.toggle() }, h('span.next-event__text', null, this.line, this.detail), icon(ICONS.chevron));
    this.el = h('section.next-event', { 'aria-label': L('Prochain événement', 'Next event'), 'data-testid': testid, 'data-tone': 'plain' }, this.button, this.list);
  }

  private toggle(): void {
    const open = this.list.hidden;
    this.list.hidden = !open;
    this.button.setAttribute('aria-expanded', String(open));
  }

  /** Called as often as the screen likes: it works every ten seconds, or at once when `force`. */
  update(force = false): void {
    const now = Date.now();
    const fix = this.live.state.fix;
    // The first position changes everything: it does not wait
    if (!force && now - this.doneAt < EVERY_MS && this.placed === Boolean(fix)) return;
    this.doneAt = now;
    this.placed = Boolean(fix);
    if (fix) this.fetch(fix.lat, fix.lon, now);
    const route = this.route();
    const cog = this.live.state.motion?.moving ? this.live.state.motion.cogDeg : null;
    const { window: limits, windowChosen, units } = this.ctx.settings.get();
    const own = this.limits?.();
    this.draw(
      outlook({
        now,
        place: fix,
        placeAgeMs: fix ? now - fix.t : 0,
        tz: this.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        ahead: route?.points ?? (fix && cog !== null ? [destination(fix, cog, COURSE_NM * KM_PER_NM)] : []),
        onRoute: route !== null,
        waypoint: route?.waypoint ?? null,
        forecast: this.forecast,
        limits: own ? { windMax: own.windKn / KN_PER_MS, gustMax: own.gustKn / KN_PER_MS, chosen: true } : { windMax: limits.windMax, gustMax: limits.gustMax, chosen: windowChosen },
        units,
        windSaid: this.windSaid
      })
    );
  }

  private fetch(lat: number, lon: number, now: number): void {
    const here: WindPoint = { lat, lon, t: now };
    if (this.failedAt ? now - this.failedAt < RETRY_MS : !shouldRefetchWind(this.asked, here)) return;
    this.asked = here;
    this.failedAt = 0;
    const mine = ++this.seq;
    const place = quantisePlace(lat, lon);
    void this.ctx.client
      .get<ForecastResponse>(forecastWindUrl(place.lat, place.lon), { cost: estimateCost({ variables: WIND_VARIABLES.length, days: WIND_DAYS }), ttlMs: 30 * 60_000, nearKm: NEAR_KM })
      .then(async (r) => {
        if (mine !== this.seq) return;
        const { hourly } = r.data;
        const time = (hourly.time ?? []).map(Number);
        const wind = hourly.wind_speed_10m ?? [];
        if (!time.length) throw new Error('empty forecast');
        this.tz = r.data.timezone ?? null;
        let sources: Sources | null = null;
        this.forecast = {
          status: 'ready',
          time,
          wind,
          gust: hourly.wind_gusts_10m ?? [],
          fetchedAt: r.fetchedAt,
          stale: r.stale,
          modelAt: (t) => {
            const s = sources && segmentAt(sources.segments, t);
            return s ? { label: s.label, run: sources!.runs[s.label] ?? null } : null;
          }
        };
        this.update(true);
        sources = await fetchSources(this.ctx, place, { time, wind, fetchedAt: r.fetchedAt });
        if (mine === this.seq) this.update(true);
      })
      .catch(() => {
        if (mine !== this.seq) return;
        this.failedAt = Date.now();
        // A forecast already in hand stays, told with its own age
        if (this.forecast.status !== 'ready') this.forecast = { status: 'missing' };
        this.update(true);
      });
  }

  private draw(o: Outlook): void {
    const [line, detail] = [tieMarks(o.line), tieMarks(o.detail)];
    if (this.line.textContent !== line) this.line.textContent = line;
    if (this.detail.textContent !== detail) this.detail.textContent = detail;
    this.el.dataset.tone = o.tone;
    this.el.toggleAttribute('data-glance', o.glance);
    const items = o.events.map((e) => [tieMarks(e.text), e.source]);
    const key = JSON.stringify([items, o.notes]);
    if (key === this.listKey) return;
    this.listKey = key;
    this.list.replaceChildren(
      ...items.map(([text, source]) => h('li', null, h('strong', null, text), h('span', null, source))),
      ...o.notes.map((n) => h('li', null, h('span', null, tieMarks(n)))),
      h('li', null, h('span', null, L('Les 12 prochaines heures, d’après des prévisions : la mer décide.', 'The next 12 hours, from forecasts: the sea decides.')))
    );
  }
}
