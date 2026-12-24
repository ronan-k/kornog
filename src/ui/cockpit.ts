/**
 * Cockpit view: a full-screen, high-contrast readout for use at sea. Big wind, gusts, direction,
 * Beaufort force, sea state, pressure and its 3-hour trend, the next six hours of wind, and the
 * boat's speed and course when the GPS is on. It reuses the point panel's requests (wind first,
 * then the rest, then the sea) so nothing new is paid for, and has a red-on-black night mode.
 */
import { setNight } from './night';
import { L } from '../i18n';
import type { AppContext } from '../app';
import { estimateCost, UpstreamError, type Result } from '../data/point-client';
import { forecastWindUrl, keptText, NEAR_KM, WIND_DAYS, WIND_VARIABLES } from '../data/wind-request';
import { beaufort, compass, convert, unitLabel, windFromText } from '../data/units';
import { fmtConverted, forecastRestUrl, mergeForecast, num, prepareMeteogram, REST_VARIABLES, type ForecastResponse } from '../panels/meteogram';
import { marineUrl } from '../panels/marine';
import { formatDayHour, formatHour } from '../panels/charts';
import { formatCog, formatSog, type LivePosition, type LiveState } from '../tools/position';
import { h, icon } from './dom';
import { ICONS } from './icons';
import { fetchSources, type Sources } from '../panels/sources';
import { routeAhead } from '../tools/nav';
import { NextEvent } from './next-event';
import { beaufortName, cockpitSource, indexAt, modelText, pressureTrend, quantisePlace, trendText, windStrip } from './cockpit-data';

const NIGHT_KEY = 'kornog.cockpit.night';
const REFRESH_MS = 10 * 60_000;
/** The clock of what is told « now ». */
const TICK_MS = 10_000;

type Phase = 'wind' | 'rest' | 'sea';
interface PhaseState<T> {
  result: Result<T> | null;
  error: boolean;
}
type SeaResponse = { timezone: string; utc_offset_seconds: number; hourly: Record<string, (number | null)[]> };

function readNight(): boolean {
  try {
    return localStorage.getItem(NIGHT_KEY) === '1';
  } catch {
    return false;
  }
}

/** Arrow pointing where the flow goes (a wind from the west points east), 0° = up. */
function arrowSvg(toDeg: number): SVGSVGElement {
  const svg = icon('<path d="M12 3v18M12 3l-6 7M12 3l6 7" stroke-width="2.6"/>');
  svg.classList.add('cockpit__arrow');
  svg.style.transform = `rotate(${toDeg}deg)`;
  return svg;
}

/** A place inland can be refused: that is « no sea here », as in the place panel, not a failure to try again. */
function noSea(e: unknown): Result<SeaResponse> {
  if (e instanceof UpstreamError && e.status >= 400 && e.status < 500) return { data: { timezone: '', utc_offset_seconds: 0, hourly: {} }, fetchedAt: Date.now(), stale: false };
  throw e;
}

export class Cockpit {
  readonly el: HTMLElement;
  readonly button: HTMLButtonElement;
  /** What takes the place of this view: true when it did. Under way, the navigation has the figures. */
  instead: (() => boolean) | null = null;
  private open = false;
  private night = readNight();
  private opener: HTMLElement | null = null;
  private placeKey = '';
  private place: { lat: number; lon: number; label: string } | null = null;
  private wind: PhaseState<ForecastResponse> = { result: null, error: false };
  private rest: PhaseState<ForecastResponse> = { result: null, error: false };
  private sea: PhaseState<SeaResponse> = { result: null, error: false };
  private sources: Sources | null | undefined;
  private seq: Record<Phase, number> = { wind: 0, rest: 0, sea: 0 };
  private body: HTMLElement;
  private nextEvent: NextEvent;
  private turnBack: HTMLElement | null;
  private sourceTitle = h('strong');
  private sourceDetail = h('span');
  private gpsBtn: HTMLButtonElement;
  private source: HTMLElement;
  private missing: HTMLElement;
  private missingText = h('p', { role: 'status' });
  private retryBtn: HTMLButtonElement;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private nightBtn: HTMLButtonElement;
  private closeBtn: HTMLButtonElement;
  private refresher: ReturnType<typeof setInterval> | undefined;
  private unsubs: (() => void)[] = [];
  private liveState: LiveState;

  constructor(private ctx: AppContext, private live: LivePosition, private covered: HTMLElement[]) {
    this.liveState = live.state;
    this.closeBtn = h('button.cockpit__btn', { type: 'button', onclick: () => this.setOpen(false) }, icon(ICONS.close), h('span', null, L('Quitter', 'Exit')));
    this.nightBtn = h('button.cockpit__btn', { type: 'button', 'aria-pressed': String(this.night), onclick: () => this.setNight(!this.night) }, icon(ICONS.moon), h('span', null, L('Mode nuit', 'Night mode')));
    this.body = h('div.cockpit__body');
    this.nextEvent = new NextEvent(ctx, live, routeAhead, 'cockpit-next-event');
    this.turnBack = live.turnBack?.view('cockpit-turn-back') ?? null;
    // Outside the body, which is drawn again and again: a button there would lose the focus
    this.gpsBtn = h('button.cockpit__btn', { type: 'button', 'data-testid': 'cockpit-gps', onclick: () => this.live.start() }, icon(ICONS.locate), L('Ma position', 'My position'));
    this.source = h('div.cockpit__source', { 'data-testid': 'cockpit-source' }, h('p', null, this.sourceTitle, this.sourceDetail), this.gpsBtn);
    this.retryBtn = h('button.cockpit__btn', { type: 'button', onclick: () => this.retry() }, icon(ICONS.refresh), L('Réessayer', 'Try again'));
    this.missing = h('div.cockpit__missing', { hidden: true, 'data-testid': 'cockpit-missing' }, this.missingText, this.retryBtn);
    this.el = h(
      'section.cockpit',
      { hidden: true, role: 'region', 'aria-label': L('Vue cockpit', 'Cockpit view'), 'data-testid': 'cockpit', 'data-night': String(this.night) },
      h('header.cockpit__bar', null, h('h2.cockpit__title', null, 'Cockpit'), h('div.cockpit__actions', null, this.nightBtn, this.closeBtn)),
      this.nextEvent.el,
      this.turnBack,
      this.source,
      this.missing,
      this.body
    );
    this.button = h(
      'button.btn.btn--icon.surface',
      {
        type: 'button',
        'aria-label': L('Vue cockpit', 'Cockpit view'),
        title: L('Vue cockpit (C)', 'Cockpit view (C)'),
        'aria-pressed': 'false',
        'aria-keyshortcuts': 'C',
        'data-testid': 'cockpit-toggle',
        onclick: () => this.setOpen(!this.open)
      },
      icon(ICONS.gauge)
    );
    document.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (t.closest('input, textarea, select, [contenteditable]')) return;
      if ((e.key === 'c' || e.key === 'C') && !t.closest('dialog')) {
        e.preventDefault();
        this.setOpen(!this.open);
      } else if (e.key === 'Escape' && this.open && !t.closest('dialog')) {
        e.preventDefault();
        this.setOpen(false);
      }
    });
  }

  isOpen(): boolean {
    return this.open;
  }

  setNight(on: boolean): void {
    this.night = on;
    this.el.dataset.night = String(on);
    setNight('cockpit', this.open && on);
    this.nightBtn.setAttribute('aria-pressed', String(on));
    try {
      localStorage.setItem(NIGHT_KEY, on ? '1' : '0');
    } catch {
      // private mode: the choice lasts until the page closes
    }
    this.ctx.announce(on ? L('Mode nuit activé.', 'Night mode on.') : L('Mode nuit désactivé.', 'Night mode off.'));
  }

  setOpen(on: boolean): void {
    if (on === this.open || (on && this.instead?.())) return;
    this.open = on;
    this.el.hidden = !on;
    this.button.setAttribute('aria-pressed', String(on));
    document.documentElement.dataset.cockpit = on ? 'on' : 'off';
    setNight('cockpit', on && this.night);
    for (const node of this.covered) node.inert = on;
    if (on) {
      const a = document.activeElement;
      this.opener = a instanceof HTMLElement && a !== document.body ? a : null;
      this.liveState = this.live.state;
      this.unsubs.push(
        this.live.subscribe((s) => {
          this.liveState = s;
          this.showNextEvent();
          this.refreshPlace();
          this.render();
        }),
        this.ctx.store.on(['point', 'time', 'lat', 'lon'], () => {
          this.refreshPlace();
          this.render();
        })
      );
      this.refresher = setInterval(() => {
        this.placeKey = '';
        this.refreshPlace();
      }, REFRESH_MS);
      this.placeKey = '';
      this.refreshPlace();
      this.render();
      this.showNextEvent(true);
      this.ticker = setInterval(() => {
        this.showNextEvent();
        // « Now » moves on without any event; the hour of the timeline does not
        if (this.liveState.fix) this.render();
      }, TICK_MS);
      this.closeBtn.focus();
      this.ctx.announce(L('Vue cockpit ouverte. Touche C ou Échap pour la quitter.', 'Cockpit view open. Press C or Esc to leave it.'));
    } else {
      for (const u of this.unsubs.splice(0)) u();
      clearInterval(this.refresher);
      clearInterval(this.ticker);
      const target = this.opener && this.opener.isConnected ? this.opener : this.button;
      this.opener = null;
      target.focus({ preventScroll: true });
      this.ctx.announce(L('Vue cockpit fermée.', 'Cockpit view closed.'));
    }
  }

  /** The GPS position when on, else the selected point, else the centre of the map. */
  private currentPlace(): { lat: number; lon: number; label: string } {
    const fix = this.liveState.fix;
    const s = this.ctx.store.get();
    if (fix) return { ...quantisePlace(fix.lat, fix.lon), label: L('Ma position (GPS)', 'My position (GPS)') };
    if (s.point) return { lat: s.point.lat, lon: s.point.lon, label: s.point.name ?? L('Point sélectionné', 'Selected point') };
    return { ...quantisePlace(s.lat, s.lon), label: L('Centre de la carte', 'Centre of the map') };
  }

  /** It is about the boat: without the GPS there is nothing to tell. */
  private showNextEvent(force = false): void {
    this.nextEvent.el.hidden = this.liveState.status === 'off';
    if (this.turnBack) this.turnBack.hidden = this.liveState.status === 'off';
    if (!this.nextEvent.el.hidden) this.nextEvent.update(force);
  }

  /** Says where and when the figures are; returns that hour, ms. */
  private showSource(tz: string): number {
    const s = this.ctx.store.get();
    const { fix, status } = this.liveState;
    const now = Date.now();
    const said = cockpitSource({ now, tz, gps: status === 'active' || fix ? 'on' : status === 'locating' ? 'locating' : 'off', fixAgeMs: fix ? now - fix.t : null, point: s.point ? (s.point.name ?? L('Point sélectionné', 'Selected point')) : null, timelineMs: s.time ? Date.parse(s.time) : null });
    if (this.sourceTitle.textContent !== said.title) this.sourceTitle.textContent = said.title;
    if (this.sourceDetail.textContent !== said.detail) this.sourceDetail.textContent = said.detail;
    this.source.dataset.mine = String(said.mine);
    this.gpsBtn.hidden = said.mine || status === 'locating';
    return said.atMs;
  }

  private refreshPlace(): void {
    if (!this.open) return;
    const p = this.currentPlace();
    const key = `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;
    this.place = p;
    if (key === this.placeKey) return;
    this.placeKey = key;
    this.load();
  }

  private load(): void {
    const p = this.place;
    if (!p) return;
    this.sources = undefined;
    this.wind = { result: null, error: false };
    this.rest = { result: null, error: false };
    this.sea = { result: null, error: false };
    const run = <T>(phase: Phase, fetch: () => Promise<Result<T>>, set: (s: PhaseState<T>) => void) => {
      const mine = ++this.seq[phase];
      this.ctx.loading.begin('cockpit');
      let failed = false;
      fetch()
        .then(
          (result) => {
            if (mine === this.seq[phase]) set({ result, error: false });
          },
          () => {
            failed = true;
            if (mine === this.seq[phase]) set({ result: null, error: true });
          }
        )
        .finally(() => {
          if (failed) this.ctx.loading.fail('cockpit');
          else this.ctx.loading.end('cockpit');
          if (mine === this.seq[phase]) this.render();
        });
    };
    // Wind first: it is what the cockpit is for. The rest and the sea follow.
    run('wind', () => this.ctx.client.get<ForecastResponse>(forecastWindUrl(p.lat, p.lon), { cost: estimateCost({ variables: WIND_VARIABLES.length, days: WIND_DAYS }), ttlMs: 30 * 60_000, nearKm: NEAR_KM }), (s) => {
      this.wind = s;
      if (s.result) void this.nameModel(p, s.result);
    });
    run('rest', () => this.ctx.client.get<ForecastResponse>(forecastRestUrl(p.lat, p.lon), { cost: estimateCost({ variables: REST_VARIABLES.length, days: 16 }), ttlMs: 30 * 60_000, nearKm: NEAR_KM }), (s) => (this.rest = s));
    run('sea', () => this.ctx.client.get<SeaResponse>(marineUrl(p.lat, p.lon), { cost: estimateCost({ variables: 11, days: 16 }), ttlMs: 60 * 60_000, nearKm: NEAR_KM }).catch(noSea), (s) => (this.sea = s));
    this.render();
  }

  /** The panel's own comparison (and cache entry): which model gives each hour. */
  private async nameModel(p: { lat: number; lon: number }, r: Result<ForecastResponse>): Promise<void> {
    const { time, wind_speed_10m: wind } = r.data.hourly;
    const sources = await fetchSources(this.ctx, p, { time: time.map(Number), wind: wind ?? [], fetchedAt: r.fetchedAt });
    if (this.wind.result !== r) return;
    this.sources = sources;
    this.render();
  }

  private retry(): void {
    if (this.retryBtn.getAttribute('aria-disabled') === 'true') return;
    this.missingText.textContent = L('Chargement de la prévision…', 'Loading the forecast…');
    this.placeKey = '';
    this.refreshPlace();
  }

  /** One sentence and one retry for all that is missing; the tiles below stay on « — ». */
  private showMissing(): void {
    const { wind, rest, sea } = this;
    const failed = [wind.error, sea.error, rest.error];
    const loading = [wind, rest, sea].some((p) => !p.error && !p.result);
    if (failed.some(Boolean)) {
      const names = [L('vent', 'wind'), L('mer', 'sea'), L('pression', 'pressure')].filter((_, i) => failed[i]);
      const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} ${L('et', 'and')} ${names.at(-1)}` : names[0];
      const unknown = `inconnu${wind.error ? '' : 'e'}${names.length > 1 ? 's' : ''}`;
      const said = L(`Prévision non chargée\u00a0: ${list} ${unknown}.`, `Forecast not loaded: ${list} unknown.`);
      if (this.missingText.textContent !== said) this.missingText.textContent = said;
      this.missing.hidden = false;
    } else if (!loading && !this.missing.hidden) {
      const focused = document.activeElement === this.retryBtn;
      this.missing.hidden = true;
      if (focused) this.closeBtn.focus();
    }
    // Pressed again while it loads, it would only ask twice
    this.retryBtn.setAttribute('aria-disabled', String(loading));
  }

  /** A readout tile: small label, big value, small caption. */
  private tile(label: string, value: Node | string, caption?: Node | string | null, cls = ''): HTMLElement {
    // A figure and its unit stay on one line: « 1 013 » over « hPa » reads as two values
    const shown = typeof value === 'string' ? keepTogether(value) : value;
    return h('div.cockpit__tile', { class: cls }, h('p.cockpit__label', null, label), h('p.cockpit__value', null, h('span.cockpit__fit', null, shown)), caption ? h('p.cockpit__caption', null, caption) : null);
  }

  private pending(label: string, failed: boolean, cls = ''): HTMLElement {
    if (failed) {
      return h(
        'div.cockpit__tile.cockpit__tile--error',
        { class: cls },
        h('p.cockpit__label', null, label),
        h('p.cockpit__value', null, h('span', { 'aria-hidden': 'true' }, '—')),
        h('span.sr-only', null, L('inconnu', 'unknown'))
      );
    }
    return h('div.cockpit__tile.cockpit__tile--pending', { class: cls, 'aria-busy': 'true' }, h('p.cockpit__label', null, label), h('p.cockpit__value', null, h('span.skeleton.cockpit__skeleton', { role: 'status', 'aria-label': L(`Chargement : ${label}`, `Loading: ${label}`) })));
  }

  render(): void {
    if (!this.open) return;
    this.showMissing();
    const prefs = this.ctx.settings.get().units;
    const merged = mergeForecast(this.wind.result?.data ?? null, this.rest.result?.data ?? null);
    const nodes: Node[] = [];
    const m = merged ? prepareMeteogram(merged, prefs) : null;
    const tz = merged?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const at = this.showSource(tz) / 1000;
    const i = m ? indexAt(m.time, at) : -1;
    const stale = [this.wind.result, this.rest.result, this.sea.result].filter((r) => r?.stale).sort((a, b) => a!.fetchedAt - b!.fetchedAt)[0];

    // Where and when
    nodes.push(
      h(
        'p.cockpit__meta',
        null,
        m && i >= 0 ? L(`Prévision pour ${formatDayHour(m.time[i], tz)}`, `Forecast for ${formatDayHour(m.time[i], tz)}`) : '',
        m && i >= 0 ? L(` · modèle : ${modelText(this.sources, m.time[i])}`, ` · model: ${modelText(this.sources, m.time[i])}`) : '',
        stale ? L(` · données hors ligne ${keptText(stale)}`, ` · offline data ${keptText(stale)}`) : ''
      )
    );

    // Wind block
    const windFailed = this.wind.error && !this.wind.result;
    if (!m || i < 0 || (!this.wind.result && !this.rest.result)) {
      nodes.push(
        h(
          'div.cockpit__hero',
          null,
          this.pending(L('Vent moyen', 'Mean wind'), windFailed),
          this.pending(L('Rafales', 'Gusts'), windFailed),
          this.pending('Direction', windFailed),
          this.pending('Force', windFailed)
        )
      );
    } else if (!this.wind.result) {
      nodes.push(h('div.cockpit__hero', null, this.pending(L('Vent moyen', 'Mean wind'), windFailed), this.pending(L('Rafales', 'Gusts'), windFailed), this.pending('Direction', windFailed), this.pending('Force', windFailed)));
    } else {
      const speedRaw = merged!.hourly.wind_speed_10m?.[i] ?? null;
      const speed = m.windSpeed[i];
      const gust = m.windGusts[i];
      const dir = m.windDirection[i];
      const unit = unitLabel('speed', prefs);
      const big = (v: number | null) => (v === null ? '—' : num(v, prefs.speed === 'ms' && Math.abs(v) < 10 ? 1 : 0));
      const force = typeof speedRaw === 'number' ? beaufort(speedRaw) : null;
      nodes.push(
        h(
          'div.cockpit__hero',
          null,
          this.tile(L('Vent moyen', 'Mean wind'), big(speed), unit, 'cockpit__tile--wind'),
          this.tile(L('Rafales', 'Gusts'), big(gust), unit, 'cockpit__tile--gust'),
          this.tile(
            'Direction',
            dir === null ? '—' : h('span.cockpit__dir', null, arrowSvg(dir + 180), h('span', null, compass(dir))),
            dir === null ? null : L(`${Math.round(dir)}° (d’où vient le vent)`, `${Math.round(dir)}° (where the wind comes from)`),
            'cockpit__tile--dir'
          ),
          this.tile('Force', force === null ? '—' : `F${force}`, force === null ? null : beaufortName(force))
        )
      );
    }

    // Boat: SOG and COG
    if (this.liveState.status === 'active' && this.liveState.motion) {
      nodes.push(
        h(
          'div.cockpit__row',
          null,
          this.tile(L('Vitesse fond', 'Speed over ground'), formatSog(this.liveState.motion), null, 'cockpit__tile--boat'),
          this.tile(L('Cap fond', 'Course over ground'), formatCog(this.liveState.motion), this.liveState.motion.cogDeg === null ? L('à l’arrêt', 'stopped') : compass(this.liveState.motion.cogDeg), 'cockpit__tile--boat')
        )
      );
    } else if (this.liveState.status === 'locating') {
      nodes.push(h('p.cockpit__note', { role: 'status' }, L('Recherche de la position GPS…', 'Looking for the GPS position…')));
    } else if (this.liveState.error) {
      nodes.push(h('p.cockpit__note', { role: 'alert' }, this.liveState.error));
    }

    // Sea state and pressure
    const sea = this.seaTile(tz, at, prefs);
    nodes.push(h('div.cockpit__row', null, sea, this.pressureTile(m, at, prefs)));

    // Next six hours of wind
    if (m && this.wind.result) {
      const cells = windStrip(m, at, 6);
      nodes.push(
        h(
          'section.cockpit__strip',
          { 'aria-label': L('Vent des six prochaines heures', 'Wind over the next six hours') },
          h('h3.cockpit__label', null, L('6 prochaines heures', 'Next 6 hours')),
          h(
            'ol.cockpit__cells',
            null,
            cells.map((c) =>
              h(
                'li.cockpit__cell',
                null,
                h('span.cockpit__hour', null, formatHour(c.t, tz)),
                c.direction === null ? h('span.cockpit__cellarrow', null, '—') : h('span.cockpit__cellarrow', { 'aria-hidden': 'true' }, arrowSvg(c.direction + 180)),
                h('span.cockpit__cellspeed', null, c.speed === null ? '—' : fmtConverted(c.speed, 'speed', prefs)),
                h('span.cockpit__cellgust', null, c.gust === null ? '—' : L(`raf. ${num(c.gust, 0)}`, `gust ${num(c.gust, 0)}`)),
                c.direction === null ? null : h('span.sr-only', null, L(`vent ${windFromText(c.direction)}`, `wind ${windFromText(c.direction)}`))
              )
            )
          )
        )
      );
    } else if (!windFailed) {
      nodes.push(h('div.cockpit__strip.cockpit__strip--pending', { 'aria-busy': 'true' }, h('span.skeleton.cockpit__skeleton')));
    }

    this.body.replaceChildren(...nodes);
  }

  private seaTile(tz: string, at: number, prefs: ReturnType<AppContext['settings']['get']>['units']): HTMLElement {
    const d = this.sea.result?.data;
    if (!d) return this.pending(L('Mer et houle', 'Sea and swell'), this.sea.error && !this.sea.result);
    const time = (d.hourly.time ?? []).map(Number);
    const i = indexAt(time, at);
    const get = (k: string): number | null => (i >= 0 && typeof d.hourly[k]?.[i] === 'number' ? (d.hourly[k][i] as number) : null);
    const wave = get('wave_height');
    const swell = get('swell_wave_height');
    if (wave === null && swell === null) return this.tile(L('Mer et houle', 'Sea and swell'), '—', L('pas de données marines ici', 'no sea data here'));
    const height = (v: number | null) => (v === null ? '—' : fmtConverted(convert(v, 'waveHeight', prefs), 'waveHeight', prefs));
    const period = get('swell_wave_period') ?? get('wave_period');
    const from = get('swell_wave_direction') ?? get('wave_direction');
    const parts = [L(`houle ${height(swell)}`, `swell ${height(swell)}`), period === null ? null : `${num(period, 0)} s`, from === null ? null : L(`${/^[EO]/.test(compass(from)) ? 'd’' : 'de '}${compass(from)}`, `from ${compass(from)}`)].filter(Boolean);
    void tz;
    return this.tile(L('Mer', 'Sea'), height(wave), parts.join(', '));
  }

  private pressureTile(m: ReturnType<typeof prepareMeteogram> | null, at: number, prefs: ReturnType<AppContext['settings']['get']>['units']): HTMLElement {
    if (!m || !this.rest.result) return this.pending(L('Pression', 'Pressure'), this.rest.error && !this.rest.result);
    const i = indexAt(m.time, at);
    const p = i >= 0 ? m.pressure[i] : null;
    if (p === null) return this.tile(L('Pression', 'Pressure'), '—', L('pas de données', 'no data'));
    // The trend is in the user's pressure unit already; thresholds are in hPa, so scale them
    const hpa = (v: number) => (prefs.pressure === 'inHg' ? v * 33.8639 : prefs.pressure === 'mmHg' ? v * 1.33322 : v);
    const raw = pressureTrend(m.time, m.pressure.map((v) => (v === null ? null : hpa(v))), at);
    const arrow = raw.delta === null ? '' : raw.label.includes('hausse') ? '↗ ' : raw.label.includes('baisse') ? '↘ ' : '→ ';
    const delta = raw.delta === null ? '' : L(` (${raw.delta > 0 ? '+' : ''}${num(raw.delta, 1)} hPa en 3 h)`, ` (${raw.delta > 0 ? '+' : ''}${num(raw.delta, 1)} hPa in 3 h)`);
    return this.tile(L('Pression', 'Pressure'), fmtConverted(p, 'pressure', prefs), `${arrow}${trendText(raw.label)}${delta}`);
  }
}

/** Spaces of a short readout made non-breaking, so a number is never parted from its unit. */
export function keepTogether(value: string): string {
  return value.replace(/ /g, '\u00a0');
}
