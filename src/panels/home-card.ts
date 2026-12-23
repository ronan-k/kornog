/**
 * What the app opens on once it knows the sailor's port: the answer for that port, then the
 * favourites compared over one half-day (« Où naviguer ? »). The answer is the « Aujourd’hui » block
 * of the place panel in its compact form: same sentence, same verdict, same limits.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { fetchSpots, MAX_SPOTS, peekSpots, spotList, type Spot, type SpotsAnswer } from '../data/spots';
import { formatNumber, formatValue } from '../data/units';
import type { HomePlace, HomePort } from '../state/home';
import type { PanelTab } from '../state/store';
import type { Favourites } from '../tools/favourites';
import { clear, h, icon, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { attachSheet, type Snap } from '../ui/sheet';
import { createChangeLine, changeMemory, seenSnapshot, type ChangeLine } from './change-line';
import { errorState, formatFetchedAt, skeleton } from './charts';
import { defaultChoice, halfDays, rankSpots, rateHalfDay, type Choice, type Half, type Kind, type Rating } from './half-day';
import { fillObservedLine } from './observed-line';
import { createMapWind, noAnswer, outdated, windOfMap, type MapWindView, type ReadWind } from './map-wind-view';
import { sillLine } from './sill-view';
import { fetchSources } from './sources';
import { createToday, type TodayView } from './today';

const HOUR_MS = 3_600_000;
/** Shares of the screen: the port's answer stays above the bottom bar, the map stays in sight. */
const SNAPS: Record<Snap, number> = { peek: 0.2, half: 0.46, full: 0.74 };

export interface HomeCardOptions {
  home: HomePort;
  favourites: Favourites;
  openPlace: (spot: Spot, tab: PanelTab, time: string | null) => void;
  /** Something else has the screen (tool, navigation): the card does not come back over it. */
  busy?: () => boolean;
  onToggle?: (open: boolean) => void;
  /** Closed with its own button: not shown again by itself during this visit. */
  onDismiss?: () => void;
  /** The wind of the map at a place, for when its forecast is refused. */
  windOfMap?: (place: Spot) => ReadWind;
}

const KIND_ICON: Record<Kind, keyof typeof ICONS> = { good: 'check', part: 'check', calm: 'minus', other: 'alert', danger: 'alert', unknown: 'info' };

export class HomeCard {
  readonly el: HTMLElement;
  private title = h('h2.home__title', { tabindex: '-1' });
  private date = h('p.home__date', { role: 'status' });
  private problem = h('div.home__problem');
  private answer = h('div.home__answer');
  private spots = h('section.spots');
  private picker = h('div.spots__pick');
  private list = h('ul.spots__list');
  private note = h('p.spots__note.small.muted');
  private today: TodayView | null = null;
  private changes: ChangeLine | null = null;
  private data: SpotsAnswer | null = null;
  private places: Spot[] = [];
  private choice: Choice | null = null;
  private refreshing = false;
  private seaFailed = false;
  /** The wind of the map in place of a forecast that did not come; false once it had nothing here. */
  private mapWind: MapWindView | false | null = null;
  private seq = 0;
  private loadedAt = 0;
  private drawnHour = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  /** A place was opened over the card: closing it comes back here. */
  private returnTo = false;
  private setSnap: (s: Snap) => void;

  constructor(
    private ctx: AppContext,
    private o: HomeCardOptions
  ) {
    const titleId = uid('home');
    const spotsId = uid('spots');
    this.title.id = titleId;
    this.spots.setAttribute('aria-labelledby', spotsId);
    this.spots.append(h('h3', { id: spotsId }, L('Où naviguer ?', 'Where to sail?')), this.picker, this.list, this.note);
    const full = () => this.openHome('forecast');
    this.answer.addEventListener('click', (e) => {
      // The tile is the biggest target of the card; the button beside the name is the one with words
      if ((e.target as HTMLElement).closest('.today__tile')) full();
    });
    this.el = h(
      'section.home.surface',
      { 'aria-labelledby': titleId, hidden: true },
      h(
        'header.home__head',
        null,
        this.title,
        h('button.btn.home__open', { type: 'button', 'aria-label': L('Tout voir', 'See all'), onclick: full }, h('span', null, L('Tout voir', 'See all')), icon(ICONS.next)),
        h('button.btn.btn--icon.home__close', { type: 'button', 'aria-label': L('Fermer la fiche de mon port', 'Close my port’s card'), title: L('Fermer', 'Close'), onclick: () => this.dismiss() }, icon(ICONS.close))
      ),
      h('div.home__body', null, this.problem, this.answer, this.date, this.spots)
    );
    this.setSnap = attachSheet(this.el, 'half', SNAPS).setSnap;
    o.home.subscribe(() => (o.home.get() ? this.reload() : this.close()));
    o.favourites.subscribe(() => this.reload());
    ctx.settings.subscribe(() => this.draw());
    ctx.store.on(['palette'], () => this.draw());
    ctx.store.on(['point'], (s) => {
      if (s.point) {
        this.returnTo = this.returnTo || !this.el.hidden;
        this.close();
      } else if (this.returnTo) {
        this.returnTo = false;
        if (!o.busy?.()) this.open();
      }
    });
  }

  isOpen(): boolean {
    return !this.el.hidden;
  }

  open(): void {
    if (!this.o.home.get()) return;
    const was = this.isOpen();
    this.el.hidden = false;
    if (!was) this.setSnap('half');
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 60_000);
    void this.load();
    if (!was) this.o.onToggle?.(true);
  }

  close(): void {
    clearInterval(this.timer);
    this.seq++;
    this.dropMapWind();
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.o.onToggle?.(false);
  }

  private dismiss() {
    this.close();
    this.o.onDismiss?.();
    document.querySelector<HTMLElement>('.search input')?.focus({ preventScroll: true });
  }

  private reload() {
    if (this.isOpen()) void this.load();
  }

  /** The hour turns, or the forecast gets old, under a card left open. */
  private tick() {
    if (document.visibilityState === 'hidden') return;
    if (Date.now() - this.loadedAt > HOUR_MS) void this.load();
    else if (Math.floor(Date.now() / HOUR_MS) !== this.drawnHour) this.draw();
  }

  private openHome(tab: PanelTab, time: string | null = null) {
    const home = this.o.home.get();
    if (home) this.o.openPlace(home, tab, time);
  }

  private async load() {
    const home = this.o.home.get();
    if (!home) return;
    const mine = ++this.seq;
    this.loadedAt = Date.now();
    const places = spotList(home, this.o.favourites.list());
    const samePlaces = JSON.stringify(places) === JSON.stringify(this.places);
    if (!samePlaces) {
      // The port may have changed: nothing of the old one stays under the new name
      this.data = null;
      this.places = places;
      this.dropMapWind();
      this.changes = createChangeLine(this.ctx, home);
      this.today = createToday(this.ctx, home, { compact: true, changes: this.changes.el, sill: (zone) => sillLine(this.ctx, home, zone), openLimits: () => this.openHome('window'), onDay: (d) => this.openHome('forecast', new Date(d.at * 1000).toISOString()) });
      this.answer.replaceChildren(this.today.el);
      fillObservedLine(this.today.observed, this.ctx, home);
    }
    this.title.replaceChildren(icon(ICONS.home), h('span', null, home.name));
    this.seaFailed = false;
    this.refreshing = true;
    // The wind of the map stays on screen while the forecast is asked again
    if (!this.mapWind) clear(this.problem);
    this.changes!.begin(this.zone());
    this.draw(!!this.mapWind);
    const copy = this.data ? null : await peekSpots(this.ctx.client, places);
    if (mine !== this.seq) return;
    if (copy && !outdated({ ...copy.weather, data: copy.weather.data[0] })) {
      this.data = copy;
      this.draw();
    }
    const { weather, sea } = fetchSpots(this.ctx.client, places);
    const seaDone = sea.then(
      (s) => ({ s, failed: false }),
      () => ({ s: null, failed: true })
    );
    try {
      const w = await weather;
      if (mine !== this.seq) return;
      // A copy whose hours are all past says less than the wind of the map
      if (outdated({ ...w, data: w.data[0] })) throw noAnswer(this.ctx);
      this.dropMapWind();
      this.data = { weather: w, sea: this.data?.sea ?? null };
      this.draw();
      const { s, failed } = await seaDone;
      if (mine !== this.seq) return;
      this.data = { weather: w, sea: s ?? this.data.sea };
      this.seaFailed = failed && !this.data.sea;
      this.refreshing = false;
      this.draw();
      void this.compare(home, mine);
    } catch (e) {
      if (mine !== this.seq) return;
      this.refreshing = false;
      this.changes!.settle(null, this.zone());
      if (this.data && outdated({ ...this.data.weather, data: this.data.weather.data[0] })) this.data = null;
      this.sayProblem(e);
      this.draw(true);
      // The sea is refused after the wind, and says so again
      await seaDone;
      if (mine === this.seq) this.quietNotice();
    }
  }

  /** No forecast: the wind read from the map takes its place, or the error alone when a copy is shown or the map has none. */
  private sayProblem(e: unknown) {
    const failed = () => this.problem.replaceChildren(errorState(this.ctx, e, () => void this.load()));
    if (this.data || this.mapWind === false) return failed();
    if (!this.mapWind) {
      const spot = this.places[0];
      const view = createMapWind(this.ctx, {
        ask: async () => {
          // Quietly, so that the wind stays on screen while the answer is still no
          const w = await fetchSpots(this.ctx.client, this.places).weather;
          if (outdated({ ...w, data: w.data[0] })) throw noAnswer(this.ctx);
          if (this.mapWind === view) void this.load();
        },
        nothing: () => {
          if (this.mapWind !== view) return;
          view.destroy();
          this.mapWind = false;
          failed();
        },
        read: (this.o.windOfMap ?? ((place) => windOfMap(this.ctx, place)))(spot)
      });
      this.mapWind = view;
      this.problem.replaceChildren(view.el);
    }
    this.mapWind.say(e);
    this.quietNotice();
  }

  /** The refusal is said in the card, with a better idea of when. */
  private quietNotice() {
    if (this.mapWind) this.ctx.notices?.dismiss('rate-limit');
  }

  private dropMapWind() {
    if (this.mapWind) this.mapWind.destroy();
    this.mapWind = null;
    clear(this.problem);
  }

  private zone(): string {
    return this.data?.weather.data[0]?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  /** What moved at the port since the last visit. A copy is not news: only a live answer is compared. */
  private async compare(home: HomePlace, mine: number) {
    const { weather, sea } = this.data!;
    const changes = this.changes!;
    if (weather.stale || !changeMemory().wanted(home)) return changes.settle(null, this.zone());
    const forecast = weather.data[0];
    const sources = await fetchSources(this.ctx, home, { time: forecast.hourly.time.map(Number), wind: forecast.hourly.wind_speed_10m, fetchedAt: weather.fetchedAt });
    if (mine !== this.seq) return;
    changes.settle(seenSnapshot(home, forecast, sea && !sea.stale ? sea.data[0] : null, sources, weather.fetchedAt), this.zone());
  }

  private draw(failed = false) {
    if (this.el.hidden || !this.today) return;
    this.drawnHour = Math.floor(Date.now() / HOUR_MS);
    const { data } = this;
    this.answer.hidden = !data && failed;
    this.spots.hidden = !data && failed;
    const forecast = data?.weather.data[0] ?? null;
    this.today.update({
      forecast,
      sea: (data?.sea?.data[0] ?? null) as never,
      seaSettled: !!data?.sea || !this.refreshing,
      retrySea: this.seaFailed ? () => void this.load() : null,
      rest: 'ready',
      wind: 'ready'
    });
    this.changes!.refresh();
    this.drawDate();
    this.drawSpots();
  }

  private drawDate() {
    const { data } = this;
    if (!data) return void clear(this.date);
    // Two answers, one date: the older one
    const at = Math.min(data.weather.fetchedAt, data.sea?.fetchedAt ?? Infinity);
    const stale = data.weather.stale || !!data.sea?.stale;
    const when = formatFetchedAt(at);
    const text = !stale ? L(`Prévision reçue le ${when}.`, `Forecast received ${when}.`) : this.refreshing ? L(`Copie du ${when}, mise à jour en cours…`, `Copy from ${when}, updating…`) : L(`Copie du ${when} : la mise à jour n’a pas abouti.`, `Copy from ${when}: the update failed.`);
    this.date.classList.toggle('is-stale', stale);
    if (this.date.firstChild?.textContent !== text) this.date.replaceChildren(h('span', null, text));
    if (this.seaFailed) this.date.append(h('span.home__sea-failed', null, L(' Mer non chargée. ', ' Sea not loaded. '), h('button.home__retry', { type: 'button', onclick: () => void this.load() }, L('Réessayer', 'Try again'))));
  }

  private drawSpots() {
    const { data, places } = this;
    const others = this.o.favourites.list().length;
    if (places.length < 2) {
      clear(this.picker);
      clear(this.list);
      this.note.textContent = L('Ouvrez un lieu et touchez son étoile : vos favoris se comparent ici, du plus favorable au moins favorable.', 'Open a place and tap its star: your favourites are compared here, the best fit first.');
      return;
    }
    if (!data) {
      this.list.replaceChildren(h('li', null, skeleton(2)));
      this.note.textContent = '';
      return;
    }
    const tz = data.weather.data[0].timezone;
    const now = Date.now() / 1000;
    const days = halfDays(now, tz);
    const offered = days.find((d) => d.day === this.choice?.day)?.halves.includes(this.choice!.half);
    const choice = offered ? this.choice! : defaultChoice(now, tz);
    this.drawPicker(days, choice);
    const limits = this.ctx.settings.get().window;
    const rated = places.map((spot, i) => ({ spot, home: i === 0, rating: rateHalfDay({ forecast: data.weather.data[i], sea: data.sea?.data[i] ?? null }, limits, choice, now) }));
    this.list.replaceChildren(...rankSpots(rated).map((r) => h('li', null, this.row(r.spot, r.home, r.rating, now))));
    this.note.textContent = others > MAX_SPOTS - 1 ? L(`Les ${MAX_SPOTS - 1} premiers favoris sont comparés.`, `The first ${MAX_SPOTS - 1} favourites are compared.`) : '';
  }

  private drawPicker(days: ReturnType<typeof halfDays>, choice: Choice) {
    const halves = days.find((d) => d.day === choice.day)!.halves;
    const key = JSON.stringify([days, choice.day]);
    if (this.picker.dataset.key !== key || !this.picker.childElementCount) {
      const focused = this.picker.contains(document.activeElement) ? (document.activeElement as HTMLInputElement).value : null;
      const names = { am: L('Matin', 'Morning'), pm: L('Après-midi', 'Afternoon') };
      this.picker.dataset.key = key;
      this.picker.replaceChildren(
        this.radios(L('Jour', 'Day'), days.map((d) => [d.day, d.label, false]), (day) => {
          const d = days.find((x) => x.day === day)!;
          const half = this.current(choice).half;
          this.pick({ day, half: d.halves.includes(half) ? half : d.halves[0] });
        }),
        this.radios(L('Demi-journée', 'Half-day'), (['am', 'pm'] as const).map((x) => [x, names[x], !halves.includes(x)]), (half) => this.pick({ day: choice.day, half: half as Half }))
      );
      if (focused) [...this.picker.querySelectorAll('input')].find((i) => i.value === focused)?.focus();
    }
    for (const i of this.picker.querySelectorAll('input')) i.checked = i.value === choice.day || i.value === choice.half;
  }

  private current(shown: Choice): Choice {
    return this.choice ?? shown;
  }

  private pick(c: Choice) {
    this.choice = c;
    this.drawSpots();
  }

  private radios(label: string, options: [string, string, boolean][], set: (v: string) => void): HTMLElement {
    const name = uid('spots');
    return h(
      'fieldset.segmented',
      null,
      h('legend.sr-only', null, label),
      options.map(([value, text, disabled]) => h('label.segmented__opt', null, h('input.sr-only', { type: 'radio', name, value, disabled, onchange: () => set(value) }), h('span', null, text)))
    );
  }

  private row(spot: Spot, home: boolean, r: Rating, now: number): HTMLElement {
    const prefs = this.ctx.settings.get().units;
    const speed = (v: number) => formatValue(v, 'speed', prefs);
    const [lo, hi] = r.wind ? r.wind.map((v) => formatNumber(v, 'speed', prefs)) : ['', ''];
    const wind = !r.wind ? L('inconnu', 'unknown') : lo === hi ? speed(r.wind[1]) : L(`${lo} à ${speed(r.wind[1])}`, `${lo} to ${speed(r.wind[1])}`);
    const gust = r.gust === null ? L('inconnues', 'unknown') : speed(r.gust);
    const sea = r.wave === null ? L('inconnue', 'unknown') : formatValue(r.wave, 'waveHeight', prefs);
    const facts = L(`Vent ${wind}, rafales ${gust}, mer ${sea}`, `Wind ${wind}, gusts ${gust}, sea ${sea}`);
    const time = r.start !== null && r.start > now ? new Date(r.start * 1000).toISOString() : null;
    return h(
      'button.spot',
      {
        type: 'button',
        dataset: { kind: r.kind },
        'aria-label': `${spot.name}${home ? L(', mon port', ', my port') : ''}. ${r.text}. ${facts}.`.replace(/\u00a0|\u202f/g, ' '),
        onclick: () => this.o.openPlace(spot, 'forecast', time)
      },
      h('span.spot__line', null, h('span.spot__name', null, spot.name), home ? h('span.spot__home', { title: L('Mon port', 'My port') }, icon(ICONS.home)) : null, h('span.spot__wind', null, wind)),
      h('span.spot__line', null, h('span.spot__verdict', null, icon(ICONS[KIND_ICON[r.kind]]), r.text), h('span.spot__facts', null, L(`raf. ${gust}, mer ${sea}`, `gusts ${gust}, sea ${sea}`)))
    );
  }
}
