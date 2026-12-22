/**
 * « Aujourd’hui », first thing in the panel: the wind now on a tile of the map's own colour, sea,
 * rain and temperature beside it, the day in one sentence, the next 24 hours as a ribbon, when the
 * sailor's own limits are met, and the next tides, sunrise and sunset. No request of its own: it
 * reads what the forecast tab has loaded, and a value that is missing says so.
 */
import type { AppContext } from '../app';
import { placeTides } from '../data/tides';
import { beaufort, convert, formatNumber, formatValue, unitLabel, type UnitPrefs } from '../data/units';
import { clear, h, token } from '../ui/dom';
import { dayKey } from '../data/day';
import { cellColours } from './cell-colour';
import { formatDay } from './charts';
import { currentIndex, daySentence, nextTides, seaState, summaryScope, sunEvents, WET_MM, whenLabel } from './day-summary';
import type { MarineResponse } from './marine';
import { cleanSeries, localHour, tableSeries, type TableResponse, type TableSeries } from './table-model';
import { officialLink } from './official';
import { fromCompass } from './sailing';
import { approxClock, coefficientLabel, streamSentence } from './tide-view';
import { segmentAt, withRun, WAVE_MODEL, type Sources } from './sources';
import { findWindows, limitingFactorSummary, samplesFromResponses } from './window';

const HOUR = 3600;
const RIBBON_H = 24;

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

export interface TodayView {
  el: HTMLElement;
  update(d: TodayData): void;
  /** Redraw for the current clock, units and colours. */
  refresh(): void;
}

/** Keeps a number and its unit on one line. */
const glue = (s: string) => s.replace(/(\d) (h|mm|nd|km\/h|m\/s|mph|m|ft|in)(?![a-zà-ÿ])/g, '$1\u00a0$2');

const waiting = (chars: number) => h('span.skeleton.today__wait', { style: `width: ${chars}ch`, 'aria-hidden': 'true' });

export function clockLabel(t: number, tz: string): string {
  return new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(t * 1000);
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

export function createToday(ctx: AppContext, place: { lat: number; lon: number }): TodayView {
  const day = h('section.today', { 'aria-label': 'Aujourd’hui' });
  // Under the fold of the half-height sheet: where the numbers come from, and the limits in figures
  const more = h('div.today-more');
  const el = h('div.today-block', null, day, more);
  let data: TodayData | null = null;

  const refresh = () => {
    if (!data) return;
    clear(day);
    clear(more);
    if (!data.forecast?.hourly?.time?.length) {
      day.append(h('div.today__now', { 'aria-busy': 'true' }, h('div.skeleton.today__tile'), h('div.today__facts', null, waiting(16), waiting(12), waiting(14))), h('p.today__sentence', null, waiting(40)));
      return;
    }
    draw(day, more, ctx, place, data, data.forecast);
  };
  return {
    el,
    refresh,
    update: (d) => {
      data = d;
      refresh();
    }
  };
}

function draw(el: HTMLElement, more: HTMLElement, ctx: AppContext, place: { lat: number; lon: number }, d: TodayData, forecast: TableResponse): void {
  const prefs = ctx.settings.get().units;
  const tz = forecast.timezone;
  const now = Date.now() / 1000;
  const s = tableSeries(forecast);
  const none: (number | null)[] = s.time.map(() => null);
  const wind = s.wind ?? none;
  // The hours ahead start from the present; the tile and the facts beside it follow the timeline
  const present = currentIndex(s.time, wind, now);
  const picked = pickedTime(ctx, s.time, wind, present);
  const at = picked ?? now;
  const i = picked === null ? present : currentIndex(s.time, wind, picked);

  el.append(h('div.today__now', null, windTile(ctx, s, i, d, tz, picked === null ? null : dayWord(picked, now, tz)), facts(s, i, d, prefs, at)));

  // The day in one sentence
  const scope = summaryScope(now, tz);
  if (d.wind === 'ready')
    el.append(
      h(
        'p.today__sentence',
        null,
        h('strong', null, `${scope.label === 'Aujourd’hui' ? 'D’ici minuit' : scope.label}. `),
        glue(daySentence({ time: s.time, wind, gust: s.gust ?? none, dir: s.dir ?? none, rain: d.rest === 'pending' ? null : (s.rain ?? none) }, now, tz, {
          speed: (v) => formatValue(v, 'speed', prefs),
          rain: (v) => formatValue(v, 'precipitation', prefs)
        }))
      )
    );
  if (present >= 0) el.append(ribbon(ctx, s, present, tz, picked === null ? -1 : i));
  const outing = d.sea && d.rest === 'ready' ? outingLine(ctx, forecast, d.sea, now, tz) : null;
  if (outing) el.append(outing);
  el.append(events(d, place, now, tz));
  const stream = d.sea ? streamSentence(place.lat, place.lon, now, tz, prefs) : null;
  if (stream) el.append(h('p.today__stream', null, glue(stream)));
  if (d.sea) el.append(caveat());
  if (outing) more.append(limitsLine(ctx));
  if (i >= 0) more.append(sourceLine(d, s.time[i]));
}

/** Which model gives the numbers of this hour, and its run. */
function sourceLine(d: TodayData, t: number): HTMLElement {
  const runs = d.sources?.runs ?? {};
  const seg = d.sources ? segmentAt(d.sources.segments, t) : null;
  const wind = seg ? withRun(seg.label, runs) : d.sources === undefined ? 'modèle en cours d’identification' : 'mélange automatique d’Open-Meteo, modèle non identifié';
  return h('p.today__source', null, `Vent et temps : ${wind}.${d.sea ? ` Vagues : ${withRun(WAVE_MODEL.label, runs)}.` : ''}`);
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
  if (day === dayKey(now, tz)) return 'Aujourd’hui';
  if (day === dayKey(now + 24 * HOUR, tz)) return 'Demain';
  const label = formatDay(t, tz);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** `pickedDay`: the day of the hour chosen on the timeline, null for the present hour. */
function windTile(ctx: AppContext, s: TableSeries, i: number, d: TodayData, tz: string, pickedDay: string | null): HTMLElement {
  const prefs = ctx.settings.get().units;
  if (i < 0) {
    if (d.wind === 'pending') return h('div.skeleton.today__tile');
    const none = pickedDay !== null ? 'Pas de vent prévu pour l’heure choisie sur la frise.' : 'Pas de vent prévu pour cette heure : la prévision en mémoire est trop ancienne.';
    return h('div.today__tile.today__tile--none', null, h('p', null, d.wind === 'failed' ? 'Le vent n’a pas pu être chargé.' : none));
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
      h('p.today__when', pickedDay === null ? null : { class: 'is-picked', title: 'Heure choisie sur la frise' }, `${pickedDay ?? 'Maintenant'}, ${localHour(s.time[i], tz)} h`),
      h('p.today__speed', null, h('strong', null, inBft ? `F${force}` : formatNumber(speed, 'speed', prefs)), inBft ? null : h('span', null, `${unitLabel('speed', prefs)}`), inBft ? null : h('span.today__force', { title: `Force ${force} Beaufort` }, `F${force}`)),
      h('p.today__gust', null, `rafales ${gust === null ? 'inconnues' : inBft ? `F${beaufort(gust)}` : formatNumber(gust, 'speed', prefs)}`),
      h('p.today__dir', null, dir === null ? 'direction inconnue' : `${fromCompass(dir)}, ${Math.round(dir)}°`)
    )
  );
}

function facts(s: TableSeries, i: number, d: TodayData, prefs: UnitPrefs, now: number): HTMLElement {
  const row = (label: string, value: (Node | string | null)[]) => h('div', null, h('dt', null, label), h('dd', null, value));
  const rest = (v: string | null, failed: string) => (d.rest === 'pending' ? waiting(6) : d.rest === 'failed' ? failed : (v ?? 'donnée manquante'));

  // Rain is the total of the hour before each value: the hour we are in ends at the next one
  const k = s.time.findIndex((t) => t > now);
  const rain = k < 0 ? null : (s.rain?.[k] ?? null);
  const temp = i < 0 ? null : (s.temp?.[i] ?? null);

  return h(
    'dl.today__facts',
    null,
    row('Mer', seaNow(d, prefs, now)),
    row('Pluie', [rest(rain === null ? null : rain < WET_MM ? 'aucune' : formatValue(rain, 'precipitation', prefs, true), 'non chargée')]),
    row('Air', [rest(temp === null ? null : formatValue(temp, 'temperature', prefs), 'non chargé')])
  );
}

function seaNow(d: TodayData, prefs: UnitPrefs, now: number): (Node | string | null)[] {
  if (!d.sea) return [!d.seaSettled ? waiting(8) : d.retrySea ? 'non chargée' : 'pas de données ici'];
  const time = (d.sea.hourly.time ?? []).map(Number);
  const get = (key: string) => cleanSeries(d.sea!.hourly[key]);
  const height = get('wave_height');
  const i = height ? currentIndex(time, height, now) : -1;
  if (!height || i < 0) return ['donnée manquante'];
  const v = height[i] as number;
  const period = get('wave_period')?.[i] ?? null;
  const dir = get('wave_direction')?.[i] ?? null;
  const more = [period === null ? null : `${Math.round(period)} s`, dir === null ? null : fromCompass(dir)].filter(Boolean).join(' ');
  return [h('strong', null, formatValue(v, 'waveHeight', prefs)), ` ${seaState(v)}`, more ? h('span.today__more', null, more) : null];
}

/** Next 24 hours: hour marks, wind and gusts on the wind palette, rain. The table below has the detail. */
function ribbon(ctx: AppContext, s: TableSeries, from: number, tz: string, picked = -1): HTMLElement {
  const prefs = ctx.settings.get().units;
  const mode = ctx.store.get().palette ?? 'default';
  const surface = token('--color-surface-solid') || '#ffffff';
  const idx = Array.from({ length: RIBBON_H }, (_, k) => from + k).filter((k) => k < s.time.length);
  const cell = (v: number | null | undefined) => {
    if (v === null || v === undefined) return h('span.ribbon__cell', null, '?');
    const c = cellColours('wind', mode, v, surface);
    return h('span.ribbon__cell', { style: `background: ${c.background}; color: ${c.color}` }, String(Math.round(convert(v, 'speed', prefs))));
  };
  const winds = idx.map((k) => s.wind?.[k]).filter((v): v is number => typeof v === 'number');
  const label = winds.length ? `Vent heure par heure sur ${idx.length} heures, de ${formatValue(Math.min(...winds), 'speed', prefs)} à ${formatValue(Math.max(...winds), 'speed', prefs)}. Le tableau plus bas donne chaque valeur.` : 'Vent heure par heure : données manquantes.';
  const row = (name: string, cells: HTMLElement[]) => h('div', { class: `ribbon__row ribbon__row--${name}` }, cells);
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
    row('wind', idx.map((k) => cell(s.wind?.[k]))),
    row('gust', idx.map((k) => cell(s.gust?.[k]))),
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

/** When the sea and the wind fit the limits set in the Fenêtre tab, in the next day and a half. */
function outingLine(ctx: AppContext, forecast: TableResponse, sea: MarineResponse, now: number, tz: string): HTMLElement | null {
  const settings = ctx.settings.get();
  const limits = settings.window;
  if (!limits) return null;
  const prefs = settings.units;
  const samples = samplesFromResponses(forecast, sea, now).filter((x) => x.t < now + 36 * HOUR);
  if (!samples.length) return null;
  const found = findWindows(samples, limits).windows.filter((w) => w.start < now + 24 * HOUR).sort((a, b) => a.start - b.start);
  let text: string;
  let verdict = 'Dans vos limites : ';
  if (found.length)
    text = found
      .slice(0, 2)
      .map((w) => `${w.start <= now ? 'maintenant' : whenLabel(w.start, now, tz)} à ${whenLabel(w.end, now, tz)}`)
      .join(', puis ');
  else {
    // At night nobody asks why: the reason is looked for in the hours that could have been sailed
    const usable = limits.daylightOnly ? samples.filter((x) => x.day) : samples;
    const { blockers } = findWindows(usable, limits);
    // Too little wind is a dull day, not a danger: said so only when nothing else is in the way
    verdict = blockers[0]?.factor === 'windMin' && blockers.every((b) => b.factor === 'windMin' || b.factor === 'night') ? 'Trop calme pour vous : ' : 'Hors de vos limites : ';
    text = limitingFactorSummary(blockers, limits, usable.length, {
      speed: (v) => formatValue(v, 'speed', prefs),
      wave: (v) => formatValue(v, 'waveHeight', prefs),
      rain: (v) => formatValue(v, 'precipitation', prefs, true)
    });
  }
  const open = () => {
    const point = ctx.store.get().point;
    if (point) ctx.store.update({ point: { ...point, tab: 'window' } });
  };
  return h(
    'p.today__outing',
    { class: found.length ? 'is-ok' : undefined },
    h('span', null, h('strong', null, verdict), glue(text.replace(/^Aucun créneau : /, ''))),
    h('button.today__limits', { type: 'button', onclick: open, title: 'Voir et changer vos limites de vent, de mer et de pluie' }, settings.windowChosen ? 'Mes limites' : 'Choisir mon niveau')
  );
}

/** What the lines above leave out: « in your limits » must not read as « safe ». */
function caveat(): HTMLElement {
  return h('p.today__caveat', null, 'Ni courant, ni brouillard, ni orage, ni équipage pris en compte. Lisez le ', officialLink('bulletin marine officiel'), '.');
}

function limitsLine(ctx: AppContext): HTMLElement {
  const { units: prefs, window: l, windowChosen } = ctx.settings.get();
  const speed = (v: number) => formatValue(v, 'speed', prefs);
  return h('p.today__my-limits', null, glue(`${windowChosen ? 'Vos limites' : 'Limites par défaut, pour un équipage habitué'} : vent ${formatNumber(l.windMin, 'speed', prefs)} à ${speed(l.windMax)}, rafales ${speed(l.gustMax)}, mer ${formatValue(l.waveMax, 'waveHeight', prefs)}.`));
}

function events(d: TodayData, place: { lat: number; lon: number }, now: number, tz: string): HTMLElement {
  const items: { t: number; label: string; kind: string; about?: boolean; more?: string | null }[] = [];
  const sun = sunEvents(now, 24, place.lat, place.lon);
  const rise = sun.find((e) => e.kind === 'rise');
  const set = sun.find((e) => e.kind === 'set');
  if (rise) items.push({ t: rise.t, label: 'Lever', kind: 'rise' });
  if (set) items.push({ t: set.t, label: 'Coucher', kind: 'set' });
  const tides = d.sea ? placeTides(place.lat, place.lon, (d.sea.hourly.time ?? []).map(Number), cleanSeries(d.sea.hourly.sea_level_height_msl), now, now + 26 * HOUR) : null;
  const tide = tides && tides.kind !== 'none' ? nextTides(tides.extremes, now) : null;
  if (tide?.high) items.push({ t: tide.high.t, label: 'Pleine mer', kind: 'high', about: true, more: coefficientLabel(place, tide.high.t) });
  if (tide?.low) items.push({ t: tide.low.t, label: 'Basse mer', kind: 'low', about: true });
  items.sort((a, b) => a.t - b.t);
  return h(
    'ul.today__events',
    { 'aria-label': tide ? 'Prochaines marées (heures approchées), lever et coucher du soleil' : 'Lever et coucher du soleil' },
    items.map((e) => h('li', { class: `is-${e.kind}` }, h('span', null, e.label), h('strong', null, e.about ? `~${approxClock(e.t, tz)}` : clockLabel(e.t, tz)), e.more ? h('span', null, e.more) : null)),
    sun.length ? null : h('li', null, h('span', null, 'Soleil'), h('strong', null, 'ni lever ni coucher'))
  );
}
