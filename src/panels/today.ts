/**
 * « Aujourd’hui », first thing in the panel: the wind now on a tile of the map's own colour, sea,
 * rain and temperature beside it, the day in one sentence, the next 24 hours as a ribbon, when the
 * sailor's own limits are met, and the next tides, sunrise and sunset. No request of its own: it
 * reads what the forecast tab has loaded, and a value that is missing says so.
 */
import { L, LOCALE } from '../i18n';
import type { AppContext } from '../app';
import { moonAt } from '../data/moon';
import { placeTides, wavesOutside } from '../data/tides';
import { beaufort, convert, formatNumber, formatValue, unitLabel, type UnitPrefs } from '../data/units';
import { clear, h, token } from '../ui/dom';
import { clockGap, dayKey } from '../data/day';
import { dayStart } from './time-window';
import { cellColours, spreadOver } from './cell-colour';
import { formatDay } from './charts';
import { currentIndex, daySentence, nextTides, seaState, summaryScope, sunEvents, WET_MM } from './day-summary';
import { dayOutlooks, daySamples, type DayOutlook } from './day-outlook';
import { daysAhead } from './days-ahead';
import { laterLine } from './later';
import type { MarineResponse } from './marine';
import { cleanSeries, localHour, tableSeries, type TableResponse, type TableSeries } from './table-model';
import { officialLink } from './official';
import { outingWords } from './outing';
import { fromCompass } from './sailing';
import { approxClock, coefficientLabel, streamSentence } from './tide-view';
import { segmentAt, withRun, WAVE_MODEL, type Sources } from './sources';
import { samplesFromResponses } from './window';

const HOUR = 3600;
const RIBBON_H = 24;
/** Days shown after today: far enough for the coming weekend from any day. */
const NEXT_DAYS = 6;

export interface TodayData {
  /** Wind and weather, whichever has arrived; null while nothing has. */
  forecast: TableResponse | null;
  sea: MarineResponse | null;
  /** The sea request has answered (with or without data). */
  seaSettled: boolean;
  /** Set when the sea request failed, which is not « no sea here ». */
  retrySea?: (() => void) | null;
  /** Temperature, rain and clouds are still on their way, or could not be loaded. */
  rest: 'ready' | 'pending' | 'failed';
  wind: 'ready' | 'pending' | 'failed';
  /** Models behind the numbers; undefined while they are looked for, null when unknown. */
  sources?: Sources | null;
}

export interface TodayOptions {
  /**
   * The home card: the present hour whatever the timeline is on, the wind three hours later in
   * place of the ribbon, no provenance, and the days after today above the sentence that tells the
   * hours left.
   */
  compact?: boolean;
  /** A day of « Jours suivants » is tapped; the timeline moves to it by default. */
  onDay?: (d: DayOutlook) => void;
  /** Opens the limits; the « Quand sortir ? » tab of the open place by default. */
  openLimits?: () => void;
  /** What changed since the last visit: right under the day's sentence, from the first drawing. */
  changes?: HTMLElement;
  /** Hours to pass the sill of this place, when its height has been typed: under the tides. */
  sill?: (zone: string) => HTMLElement | null;
  /** Kept with the sources: models behind the table and the curves. */
  provenance?: HTMLElement[];
}

export interface TodayView {
  el: HTMLElement;
  /** One line for the wind measured close by, right under the tile; it takes no room while empty. */
  observed: HTMLElement;
  update(d: TodayData): void;
  /** Redraw for the current clock, units and colours. */
  refresh(): void;
}

/** Keeps a number and its unit on one line. */
const glue = (s: string) => s.replace(/(\d) (h|mm|nd|kn|km\/h|m\/s|mph|m|ft|in)(?![a-zà-ÿ])/g, '$1\u00a0$2');

const waiting = (chars: number) => h('span.skeleton.today__wait', { style: `width: ${chars}ch`, 'aria-hidden': 'true' });

export function clockLabel(t: number, tz: string): string {
  return new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(t * 1000);
}

/** Compass card with the arrow flying downwind, as on the map. The direction is also written out. */
function dial(from: number): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '-32 -32 64 64');
  svg.setAttribute('class', 'today__dial');
  svg.setAttribute('aria-hidden', 'true');
  const add = (name: string, attrs: Record<string, string | number>, text?: string) => {
    const el = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    if (text) el.textContent = text;
    svg.append(el);
  };
  add('circle', { r: 30, class: 'today__dial-ring' });
  for (let a = 0; a < 360; a += 30) if (a !== 0) add('line', { x1: 0, y1: -30, x2: 0, y2: a % 90 === 0 ? -24 : -27, transform: `rotate(${a})`, class: 'today__dial-tick' });
  add('text', { x: 0, y: -19, class: 'today__dial-n' }, 'N');
  add('path', { d: 'M0 17 L7.5 3 L2.4 5 L2.4 -17 L-2.4 -17 L-2.4 5 L-7.5 3 Z', transform: `rotate(${Math.round(from)})`, class: 'today__dial-arrow' });
  return svg;
}

export function createToday(ctx: AppContext, place: { lat: number; lon: number }, options: TodayOptions = {}): TodayView {
  const day = h('section.today', L({ 'aria-label': 'Aujourd’hui' }, { 'aria-label': 'Today' }));
  // Folded: where the numbers come from, and the limits in figures. Built once, so that a refresh
  // never closes it under the reader; the safety warning stays above, in the open
  const more = h('div.today-more__body');
  const fold = h('details.today-more', { hidden: true }, h('summary', null, L('Sources et limites', 'Sources and limits')), more, options.provenance ?? []);
  const el = h('div.today-block', null, day, options.compact ? null : fold);
  const observed = h('p.today__observed');
  let data: TodayData | null = null;

  const refresh = () => {
    if (!data) return;
    clear(day);
    clear(more);
    if (!data.forecast?.hourly?.time?.length) {
      day.append(h('div.today__now', { 'aria-busy': 'true' }, h('div.skeleton.today__tile'), h('div.today__facts', null, waiting(16), waiting(12), waiting(14))), h('p.today__sentence', null, waiting(40)));
      if (options.changes) day.append(options.changes);
      return;
    }
    draw(day, more, ctx, place, data, data.forecast, options);
    day.querySelector('.today__now')?.after(observed);
    fold.hidden = !more.childElementCount;
  };
  return {
    el,
    observed,
    refresh,
    update: (d) => {
      data = d;
      refresh();
    }
  };
}

function draw(el: HTMLElement, more: HTMLElement, ctx: AppContext, place: { lat: number; lon: number }, d: TodayData, forecast: TableResponse, options: TodayOptions): void {
  const prefs = ctx.settings.get().units;
  const tz = forecast.timezone;
  const now = Date.now() / 1000;
  const s = tableSeries(forecast);
  const none: (number | null)[] = s.time.map(() => null);
  const wind = s.wind ?? none;
  // The hours ahead start from the present; the tile and the facts beside it follow the timeline
  const present = currentIndex(s.time, wind, now);
  const picked = options.compact ? null : pickedTime(ctx, s.time, wind, present);
  const at = picked ?? now;
  const i = picked === null ? present : currentIndex(s.time, wind, picked);

  el.append(h('div.today__now', null, windTile(ctx, s, i, d, tz, picked === null ? null : dayWord(picked, now, tz)), facts(s, i, d, prefs, at, !!d.sea && !!wavesOutside(place.lat, place.lon))));

  const gap = clockGapWords(clockGap(tz, at));
  if (gap) el.append(h('p.today__outside', { 'data-testid': 'clock-gap' }, gap));

  // « Et dans trois heures ? » is answered on the card itself; the place panel has its hours
  const later = options.compact && d.wind === 'ready' ? laterLine(s, i, tz, prefs) : null;
  if (later) el.append(later);

  // The day in one sentence. Another day picked on the timeline: that day, named, from its midnight,
  // never today's sentence under a tile of Saturday (persona re-test)
  const focus = picked !== null && dayKey(picked, tz) !== dayKey(now, tz) ? dayStart(picked, tz) : null;
  const from = focus ?? now;
  const scope = summaryScope(now, tz);
  const label = focus !== null ? dayWord(focus, now, tz) : L(scope.label === 'Aujourd’hui' ? 'D’ici minuit' : scope.label, scope.label === 'Today' ? 'Until midnight' : scope.label);
  const sentence =
    d.wind !== 'ready'
      ? null
      : h(
        'p.today__sentence',
        null,
        h('strong', null, `${label}. `),
        glue(daySentence({ time: s.time, wind, gust: s.gust ?? none, dir: s.dir ?? none, rain: d.rest === 'pending' ? null : (s.rain ?? none) }, from, tz, {
          speed: (v) => formatValue(v, 'speed', prefs),
          rain: (v) => formatValue(v, 'precipitation', prefs)
        }))
      );
  const days = nextDays(ctx, place, d, forecast, options, at, now, tz);
  const outing = d.sea && d.rest === 'ready' ? outingLine(ctx, place, forecast, d.sea, now, tz, focus, options.openLimits) : null;
  // « Puis-je sortir ? » first, then the days, in the same order on the card and in the panel
  if (options.compact && options.changes) el.append(options.changes);
  if (outing) el.append(outing);
  if (days) el.append(days);
  if (sentence && !options.compact) el.append(sentence);
  if (options.changes && !options.compact) el.append(options.changes);
  el.append(events(d, place, now, tz));
  if (!options.compact) el.append(moonLine(place, now, tz));
  if (sentence && options.compact) el.append(sentence);
  const sill = options.sill?.(tz);
  if (sill) el.append(sill);
  const stream = d.sea && !options.compact ? streamSentence(place.lat, place.lon, now, tz, prefs) : null;
  if (stream) el.append(h('p.today__stream', null, glue(stream)));
  // The hours of the day on screen: the present and what follows, or the day picked from its midnight
  const first = focus === null ? present : s.time.findIndex((t) => t >= focus);
  if (first >= 0 && !options.compact) el.append(ribbon(ctx, s, first, tz, picked === null ? -1 : i));
  // On the small card the label says it; the panel says why
  const outside = d.sea && !options.compact && wavesOutside(place.lat, place.lon);
  if (outside) el.append(h('p.today__outside', null, outside));
  if (d.sea) el.append(caveat());
  if (outing) more.append(limitsLine(ctx));
  if (i >= 0) more.append(sourceLine(d, s.time[i]));
}

/** Which model gives the numbers of this hour, and its run. */
function sourceLine(d: TodayData, t: number): HTMLElement {
  const runs = d.sources?.runs ?? {};
  const seg = d.sources ? segmentAt(d.sources.segments, t) : null;
  const wind = seg ? withRun(seg.label, runs) : d.sources === undefined ? L('modèle en cours d’identification', 'identifying the model') : L('mélange automatique d’Open-Meteo, modèle non identifié', 'Open-Meteo automatic blend, model not identified');
  return h('p.today__source', null, L(`Vent et temps : ${wind}.${d.sea ? ` Vagues : ${withRun(WAVE_MODEL.label, runs)}.` : ''}`, `Wind and weather: ${wind}.${d.sea ? ` Waves: ${withRun(WAVE_MODEL.label, runs)}.` : ''}`));
}

/**
 * The hour chosen on the timeline, in seconds, when it is not the present one: the tile then shows
 * that hour, as the map does. null while the timeline is on « now » or on the step nearest to it.
 */
function pickedTime(ctx: AppContext, time: number[], wind: (number | null)[], present: number): number | null {
  const iso = ctx.store.get().time;
  const t = iso ? Date.parse(iso) / 1000 : NaN;
  if (!Number.isFinite(t)) return null;
  return currentIndex(time, wind, t) === present ? null : t;
}

/** « Aujourd’hui », « Demain », else the day itself (« jeu. 24 »). */
function dayWord(t: number, now: number, tz: string): string {
  const day = dayKey(t, tz);
  if (day === dayKey(now, tz)) return L('Aujourd’hui', 'Today');
  if (day === dayKey(now + 24 * HOUR, tz)) return L('Demain', 'Tomorrow');
  const label = formatDay(t, tz);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** The panel keeps the clock of the place, the timeline the one of the device: said when they differ. */
export function clockGapWords(minutes: number): string | null {
  if (!minutes) return null;
  const abs = Math.abs(minutes);
  const [hours, rest] = [Math.floor(abs / 60), abs % 60];
  const span = `${hours}\u00a0h${rest ? `\u00a0${String(rest).padStart(2, '0')}` : ''}`;
  return L(`Heures du lieu : ${span} de ${minutes < 0 ? 'moins' : 'plus'} que sur la frise.`, `Local times here: ${span} ${minutes < 0 ? 'behind' : 'ahead of'} the timeline.`);
}

/** `pickedDay`: the day of the hour chosen on the timeline, null for the present hour. */
function windTile(ctx: AppContext, s: TableSeries, i: number, d: TodayData, tz: string, pickedDay: string | null): HTMLElement {
  const prefs = ctx.settings.get().units;
  if (i < 0) {
    if (d.wind === 'pending') return h('div.skeleton.today__tile');
    const none = pickedDay !== null ? L('Pas de vent prévu pour l’heure choisie sur la frise.', 'No wind forecast for the hour chosen on the timeline.') : L('Pas de vent prévu pour cette heure : la prévision en mémoire est trop ancienne.', 'No wind forecast for this hour: the stored forecast is too old.');
    return h('div.today__tile.today__tile--none', null, h('p', null, d.wind === 'failed' ? L('Le vent n’a pas pu être chargé.', 'The wind could not be loaded.') : none));
  }
  const speed = s.wind![i] as number;
  const gust = s.gust?.[i] ?? null;
  const dir = s.dir?.[i] ?? null;
  const c = cellColours('wind', ctx.store.get().palette ?? 'default', speed, token('--color-surface-solid') || '#ffffff');
  const force = beaufort(speed);
  const inBft = prefs.speed === 'bft';
  return h(
    'div.today__tile',
    { style: `background: ${c.background}; color: ${c.color}` },
    dir === null ? null : dial(dir),
    h(
      'div.today__wind',
      null,
      h('p.today__when', pickedDay === null ? null : { class: 'is-picked', title: L('Heure choisie sur la frise', 'Hour chosen on the timeline') }, L(`${pickedDay ?? 'Maintenant'}, ${localHour(s.time[i], tz)} h`, `${pickedDay ?? 'Now'}, ${String(localHour(s.time[i], tz)).padStart(2, '0')}:00`)),
      h('p.today__speed', null, h('strong', null, inBft ? `F${force}` : formatNumber(speed, 'speed', prefs)), inBft ? null : h('span', null, `${unitLabel('speed', prefs)}`), inBft ? null : h('span.today__force', { title: `Force ${force} Beaufort` }, `F${force}`)),
      h('p.today__gust', null, L(`rafales ${gust === null ? 'inconnues' : inBft ? `F${beaufort(gust)}` : formatNumber(gust, 'speed', prefs)}`, `gusts ${gust === null ? 'unknown' : inBft ? `F${beaufort(gust)}` : formatNumber(gust, 'speed', prefs)}`)),
      h('p.today__dir', null, dir === null ? L('direction inconnue', 'direction unknown') : `${fromCompass(dir)}, ${Math.round(dir)}°`)
    )
  );
}

function facts(s: TableSeries, i: number, d: TodayData, prefs: UnitPrefs, now: number, outside: boolean): HTMLElement {
  const row = (label: string, value: (Node | string | null)[]) => h('div', null, h('dt', null, label), h('dd', null, value));
  const rest = (v: string | null, failed: string) => (d.rest === 'pending' ? waiting(6) : d.rest === 'failed' ? failed : (v ?? L('donnée manquante', 'no data')));

  // Rain is the total of the hour before each value: the hour we are in ends at the next one
  const k = s.time.findIndex((t) => t > now);
  const rain = k < 0 ? null : (s.rain?.[k] ?? null);
  const temp = i < 0 ? null : (s.temp?.[i] ?? null);

  return h(
    'dl.today__facts',
    null,
    row(outside ? L('Au large', 'Outside') : L('Mer', 'Sea'), seaNow(d, prefs, now)),
    row(L('Pluie', 'Rain'), [rest(rain === null ? null : rain < WET_MM ? L('aucune', 'none') : formatValue(rain, 'precipitation', prefs, true), L('non chargée', 'not loaded'))]),
    row('Air', [rest(temp === null ? null : formatValue(temp, 'temperature', prefs), L('non chargé', 'not loaded'))])
  );
}

function seaNow(d: TodayData, prefs: UnitPrefs, now: number): (Node | string | null)[] {
  if (!d.sea) return [!d.seaSettled ? waiting(8) : d.retrySea ? L('non chargée', 'not loaded') : L('pas de données ici', 'no data here')];
  const time = (d.sea.hourly.time ?? []).map(Number);
  const get = (key: string) => cleanSeries(d.sea!.hourly[key]);
  const height = get('wave_height');
  const i = height ? currentIndex(time, height, now) : -1;
  if (!height || i < 0) return [L('donnée manquante', 'no data')];
  const v = height[i] as number;
  const period = get('wave_period')?.[i] ?? null;
  const dir = get('wave_direction')?.[i] ?? null;
  const more = [period === null ? null : `${Math.round(period)} s`, dir === null ? null : fromCompass(dir)].filter(Boolean).join(' ');
  return [h('strong', null, formatValue(v, 'waveHeight', prefs)), ` ${seaState(v)}`, more ? h('span.today__more', null, more) : null];
}

/** 24 hours: hour marks, wind and gusts on the wind palette, rain. The table below has the detail. */
function ribbon(ctx: AppContext, s: TableSeries, from: number, tz: string, picked = -1): HTMLElement {
  const prefs = ctx.settings.get().units;
  const mode = ctx.store.get().palette ?? 'default';
  const surface = token('--color-surface-solid') || '#ffffff';
  const idx = Array.from({ length: RIBBON_H }, (_, k) => from + k).filter((k) => k < s.time.length);
  const row = (name: string, cells: HTMLElement[]) => h('div', { class: `ribbon__row ribbon__row--${name}` }, cells);
  const speeds = (series: (number | null)[] | null) => {
    const spread = spreadOver('wind', idx.map((k) => series?.[k]));
    return idx.map((k) => cell(series?.[k], spread));
  };
  const cell = (v: number | null | undefined, spread: (v: number) => number) => {
    if (v === null || v === undefined) return h('span.ribbon__cell', null, '?');
    const c = cellColours('wind', mode, spread(v), surface);
    return h('span.ribbon__cell', { style: `background: ${c.background}; color: ${c.color}` }, String(Math.round(convert(v, 'speed', prefs))));
  };
  const winds = idx.map((k) => s.wind?.[k]).filter((v): v is number => typeof v === 'number');
  const label = winds.length ? L(`Vent heure par heure sur ${idx.length} heures, de ${formatValue(Math.min(...winds), 'speed', prefs)} à ${formatValue(Math.max(...winds), 'speed', prefs)}. Le tableau plus bas donne chaque valeur.`, `Wind hour by hour over ${idx.length} hours, from ${formatValue(Math.min(...winds), 'speed', prefs)} to ${formatValue(Math.max(...winds), 'speed', prefs)}. The table below gives every value.`) : L('Vent heure par heure : données manquantes.', 'Wind hour by hour: data missing.');
  return h(
    'div.ribbon',
    { role: 'img', 'aria-label': label },
    row(
      'hours',
      idx.map((k) => {
        const hour = localHour(s.time[k], tz);
        return h('span.ribbon__hour', { class: [s.isDay?.[k] === 0 ? 'is-night' : '', k === picked ? 'is-picked' : ''].filter(Boolean).join(' ') || undefined }, hour % 3 === 0 ? h('span', null, String(hour)) : null);
      })
    ),
    row('wind', speeds(s.wind)),
    row('gust', speeds(s.gust)),
    s.rain
      ? row(
          'rain',
          idx.map((k) => {
            const v = s.rain![k];
            return h('span.ribbon__rain', v !== null && v >= WET_MM ? { style: `--h: ${Math.round(Math.min(1, 0.25 + v / 4) * 100)}%` } : null);
          })
        )
      : null
  );
}

/** Whether an outing fits the limits set in the « Quand sortir ? » tab, today or on the day it names. */
function outingLine(ctx: AppContext, place: { lat: number; lon: number }, forecast: TableResponse, sea: MarineResponse, now: number, tz: string, focus: number | null = null, openLimits?: () => void): HTMLElement | null {
  const { window: limits, windowChosen: mine, units: prefs } = ctx.settings.get();
  if (!limits) return null;
  // `focus`: the midnight of another day picked on the timeline; that day only, and it says which
  const words = outingWords(samplesFromResponses(forecast, sea, now), limits, {
    now,
    day: focus === null ? null : { start: focus, name: dayWord(focus, now, tz) },
    tz,
    mine,
    format: {
      speed: (v) => formatValue(v, 'speed', prefs),
      wave: (v) => formatValue(v, 'waveHeight', prefs),
      outside: !!wavesOutside(place.lat, place.lon),
      rain: (v) => formatValue(v, 'precipitation', prefs, true)
    }
  });
  if (!words) return null;
  const open = openLimits ?? (() => {
    const point = ctx.store.get().point;
    if (point) ctx.store.update({ point: { ...point, tab: 'window' } });
  });
  return h(
    'p.today__outing',
    { class: words.ok ? 'is-ok' : undefined },
    h('span', null, h('strong', null, glue(words.verdict)), glue(words.text)),
    h('button.today__limits', { type: 'button', onclick: open, title: L('Voir et changer vos limites de vent, de mer et de pluie', 'See and change your wind, sea and rain limits') }, mine ? L('Mes limites', 'My limits') : L('Choisir mes limites', 'Set my limits'))
  );
}

/** « Jours suivants », once wind, rain and sea have answered: a word is never shown before its reasons are known. */
function nextDays(ctx: AppContext, place: { lat: number; lon: number }, d: TodayData, forecast: TableResponse, options: TodayOptions, at: number, now: number, tz: string): HTMLElement | null {
  if (d.wind !== 'ready' || d.rest === 'pending' || !d.seaSettled) return null;
  const { units: prefs, window: limits } = ctx.settings.get();
  const today = dayKey(now, tz);
  const days = dayOutlooks(daySamples(forecast, d.sea, place, now), limits, tz).filter((x) => x.wind && !(options.compact && x.day === today));
  if (!days.length) return null;
  const onPick = options.onDay ?? ((x: DayOutlook) => ctx.store.update({ time: x.day === today ? null : new Date(x.at * 1000).toISOString() }));
  return daysAhead(days.slice(0, options.compact ? NEXT_DAYS : NEXT_DAYS + 1), { prefs, today, picked: options.compact ? undefined : dayKey(at, tz), judged: !!d.sea && d.rest === 'ready', onPick });
}

/** What the lines above leave out: « in your limits » must not read as « safe ». */
function caveat(): HTMLElement {
  return h('p.today__caveat', null, L('Ni courant, ni brouillard, ni orage, ni équipage pris en compte. Lisez le ', 'Current, fog, thunderstorms and crew are not taken into account. Read the '), officialLink(L('bulletin marine officiel', 'official shipping forecast')), '.');
}

function limitsLine(ctx: AppContext): HTMLElement {
  const { units: prefs, window: l, windowChosen } = ctx.settings.get();
  const speed = (v: number) => formatValue(v, 'speed', prefs);
  return h('p.today__my-limits', null, glue(L(`${windowChosen ? 'Vos limites' : 'Limites par défaut, pour un équipage habitué'} : vent ${formatNumber(l.windMin, 'speed', prefs)} à ${speed(l.windMax)}, rafales ${speed(l.gustMax)}, mer ${formatValue(l.waveMax, 'waveHeight', prefs)}.`, `${windowChosen ? 'Your limits' : 'Default limits, for an experienced crew'}: wind ${formatNumber(l.windMin, 'speed', prefs)} to ${speed(l.windMax)}, gusts ${speed(l.gustMax)}, sea ${formatValue(l.waveMax, 'waveHeight', prefs)}.`)));
}

/** « Lune : premier quartier, éclairée à 52 %, lever 12:03, coucher 02:14. » */
function moonLine(place: { lat: number; lon: number }, now: number, tz: string): HTMLElement {
  const moon = moonAt(place.lat, place.lon, now);
  const times = [
    moon.rise !== null ? { t: moon.rise, text: L(`lever ${clockLabel(moon.rise, tz)}`, `rises ${clockLabel(moon.rise, tz)}`) } : null,
    moon.set !== null ? { t: moon.set, text: L(`coucher ${clockLabel(moon.set, tz)}`, `sets ${clockLabel(moon.set, tz)}`) } : null
  ].filter((x) => x !== null).sort((a, b) => a.t - b.t).map((x) => x.text);
  return h('p.today__moon', null, glue([L(`Lune\u00a0: ${moon.name}, éclairée à ${moon.lit}\u00a0%`, `Moon: ${moon.name}, ${moon.lit}% lit`), ...times].join(', ') + '.'));
}

function events(d: TodayData, place: { lat: number; lon: number }, now: number, tz: string): HTMLElement {
  const items: { t: number; label: string; kind: string; about?: boolean; more?: string | null }[] = [];
  const sun = sunEvents(now, 24, place.lat, place.lon);
  const rise = sun.find((e) => e.kind === 'rise');
  const set = sun.find((e) => e.kind === 'set');
  if (rise) items.push({ t: rise.t, label: L('Lever', 'Sunrise'), kind: 'rise' });
  if (set) items.push({ t: set.t, label: L('Coucher', 'Sunset'), kind: 'set' });
  const tides = d.sea ? placeTides(place.lat, place.lon, (d.sea.hourly.time ?? []).map(Number), cleanSeries(d.sea.hourly.sea_level_height_msl), now, now + 26 * HOUR) : null;
  const tide = tides && tides.kind !== 'none' ? nextTides(tides.extremes, now) : null;
  if (tide?.high) items.push({ t: tide.high.t, label: L('Pleine mer', 'High water'), kind: 'high', about: true, more: coefficientLabel(place, tide.high.t) });
  if (tide?.low) items.push({ t: tide.low.t, label: L('Basse mer', 'Low water'), kind: 'low', about: true });
  items.sort((a, b) => a.t - b.t);
  return h(
    'ul.today__events',
    { 'aria-label': tide ? L('Prochaines marées (heures approchées), lever et coucher du soleil', 'Next tides (approximate times), sunrise and sunset') : L('Lever et coucher du soleil', 'Sunrise and sunset') },
    items.map((e) => h('li', { class: `is-${e.kind}` }, h('span', null, e.label), h('strong', null, e.about ? `~${approxClock(e.t, tz)}` : clockLabel(e.t, tz)), e.more ? h('span', { title: L(undefined, 'Tidal coefficient, French scale from 20 to 120') }, e.more) : null)),
    sun.length ? null : h('li', null, h('span', null, L('Soleil', 'Sun')), h('strong', null, L('ni lever ni coucher', 'neither rises nor sets')))
  );
}
