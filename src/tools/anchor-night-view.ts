/**
 * « Cette nuit au mouillage »: at most four lines on the wind, the shore upwind and the swell, and
 * what is not known. Distances to the drawn coast, never a judgement on the anchorage.
 */
import { L, LOCALE } from '../i18n';
import { compass, formatValue, type UnitPrefs } from '../data/units';
import { readWater } from '../map/water-tiles';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { loadCoast, MIN_DIRECTION_MS, nightSwell, nightWind, nightWindow, OPEN_M, shelter, type Coast, type NightWind, type Shelter, type Swell, type SwellSeries, type WindSeries } from './anchor-night';
import { haversine, type LatLon } from './geo';
import type { ReadTile } from './routing/land-tiles';

const MILE = 1852;
const nm = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const vowel = (deg: number) => /^[EO]/.test(compass(deg));
/** « du N », « d’O »; « au N », « à l’O ». */
const of = (deg: number) => L(vowel(deg) ? `d’${compass(deg)}` : `du ${compass(deg)}`, `from ${compass(deg)}`);
const toward = (deg: number) => L(vowel(deg) ? `à l’${compass(deg)}` : `au ${compass(deg)}`, `to ${compass(deg)}`);

export interface NightFacts {
  now: number;
  from: number;
  to: number;
  zone: string;
  units: UnitPrefs;
  forecast: 'pending' | 'failed' | 'ok';
  wind: NightWind | null;
  coast: 'pending' | Coast['state'];
  /** One per phase of the wind; null where the coast could not be read. */
  shelters: (Shelter | null)[];
  swell: Swell | null;
  /** `read` without a swell: it is unknown. Enclosed waters have none to speak of. */
  sea: 'pending' | 'read' | 'enclosed';
  /** When an old copy of the forecast is shown: when it was saved. */
  savedAt: number | null;
}

export interface NightText {
  period: string;
  lines: string[];
  caveat: string;
}

/** The distance to the drawn coast upwind, in words. */
function shore(s: Shelter): string {
  const open = OPEN_M / MILE;
  if (s.near === Infinity) return L(`ouvert sur plus de ${open} NM`, `open for more than ${open} NM`);
  const near = nm.format(s.near / MILE);
  const far = nm.format(s.far / MILE);
  let land: string;
  if (s.far !== Infinity && s.far < 0.1 * MILE) land = L(`côte à moins de ${nm.format(0.1)} NM au vent`, `land less than ${nm.format(0.1)} NM upwind`);
  else {
    const range = s.far === Infinity || near === far ? near : L(`${near} à ${far}`, `${near} to ${far}`);
    land = L(`côte à ${range} NM au vent`, `land ${range} NM upwind`);
  }
  return s.far === Infinity ? L(`${land} mais ouvert sur plus de ${open} NM tout à côté`, `${land} but open for more than ${open} NM close by`) : land;
}

/** Positive when the first leaves more open water than the second; an unknown side may be open. */
const moreOpen = (a: Shelter | null, b: Shelter | null) => {
  const [x, y] = [a, b].map((s) => (s ? [s.far, s.near] : [Infinity, -1]));
  return x[0] !== y[0] ? (x[0] > y[0] ? 1 : -1) : x[1] !== y[1] ? (x[1] > y[1] ? 1 : -1) : 0;
};

export function nightText(f: NightFacts): NightText {
  const day = (t: number) => new Intl.DateTimeFormat('en-CA', { timeZone: f.zone }).format(t * 1000);
  const clock = (t: number) => {
    const [hh, mm] = new Intl.DateTimeFormat('en-GB', { timeZone: f.zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(t * 1000).split(':');
    return L(`${Number(hh)} h${mm === '00' ? '' : ` ${mm}`}`, `${hh}:${mm}`);
  };
  const speed = (ms: number) => formatValue(ms, 'speed', f.units);
  const around = (t: number) => L(`vers ${clock(t)}`, `around ${clock(t)}`);

  const start = f.from <= f.now ? L('maintenant', 'now') : clock(f.from);
  const tomorrow = day(f.to) !== day(f.now);
  let period = L(`De ${start} à ${tomorrow ? 'demain ' : ''}${clock(f.to)}`, `From ${start} to ${clock(f.to)}${tomorrow ? ' tomorrow' : ''}`);
  if (f.savedAt !== null) {
    const when = `${day(f.savedAt) === day(f.now) ? '' : `${new Intl.DateTimeFormat(LOCALE, { timeZone: f.zone, weekday: 'short' }).format(f.savedAt * 1000)} `}${clock(f.savedAt)}`;
    period += L(` · prévision enregistrée à ${when}, pas à jour`, ` · forecast saved at ${when}, not up to date`);
  }

  const lines: string[] = [];
  const w = f.wind;
  let shored = false;
  if (f.forecast === 'pending') lines.push(L('Lecture du vent prévu…', 'Reading the forecast wind…'));
  else if (f.forecast === 'failed') lines.push(L('Pas de prévision (réseau ?) : rien à dire sur la nuit.', 'No forecast (network?): nothing to say about the night.'));
  else if (!w) lines.push(L('La prévision ne donne pas le vent de cette nuit ici.', 'The forecast does not give tonight’s wind here.'));
  else {
    const light = w.phases.length === 0;
    const gusts = w.gust ? L(`, rafales ${speed(w.gust.ms)} ${around(w.gust.t)}`, `, gusts ${speed(w.gust.ms)} ${around(w.gust.t)}`) : L(', rafales inconnues', ', gusts unknown');
    const from = w.mean.dir === null ? '' : ` ${of(w.mean.dir)}`;
    lines.push(light
      ? L(`Vent faible : ${speed(w.mean.ms)} au plus${gusts}.`, `Light wind: ${speed(w.mean.ms)} at most${gusts}.`)
      : L(`Vent${from} jusqu’à ${speed(w.mean.ms)} ${around(w.mean.t)}${gusts}.`, `Wind${from} up to ${speed(w.mean.ms)} ${around(w.mean.t)}${gusts}.`));
    if (light) {
      const limit = speed(MIN_DIRECTION_MS);
      lines.push(L(`Sous ${limit} de vent moyen, sa direction est trop incertaine pour parler d’abri.`, `Under ${limit} of mean wind, its direction is too uncertain to speak of shelter.`));
    } else {
      const [first, ...shifts] = w.phases;
      /** The shore of a phase, null when the coast is not known. */
      const side = (i: number) => (f.coast === 'ok' ? (f.shelters[i] ?? null) : null);
      const here = side(0);
      if (f.coast === 'pending') lines.push(L('Lecture de la côte…', 'Reading the coastline…'));
      else if (here) {
        shored = true;
        lines.push(L(`Par vent ${of(first.dir)} : ${shore(here)}.`, `With wind ${of(first.dir)}: ${shore(here)}.`));
      } else if (f.coast === 'ok') lines.push(L(`Par vent ${of(first.dir)} : côte non lue, abri inconnu.`, `With wind ${of(first.dir)}: coast not read, shelter unknown.`));
      else lines.push(f.coast === 'on-land' ? L('Point sur la terre : abri inconnu.', 'Point on land: shelter unknown.') : L('Côte non lue : abri inconnu.', 'Coast not read: shelter unknown.'));
      const hidden = L('abri inconnu', 'shelter unknown');
      const turns = L('Il passe', 'It shifts');
      if (shifts.length === 1) {
        const s = side(1);
        if (s) shored = true;
        lines.push(`${turns} ${toward(shifts[0].dir)} ${around(shifts[0].t)}${s || f.coast === 'ok' ? L(` : de ce côté, ${s ? shore(s) : hidden}`, `: on that side, ${s ? shore(s) : hidden}`) : ''}.`);
      } else if (shifts.length > 1) {
        // The first, and the most open of the others
        const worst = shifts.map((_, i) => i).slice(1).reduce((best, i) => (moreOpen(side(i + 1), side(best + 1)) > 0 ? i : best), 1);
        const part = (i: number) => {
          const s = side(i + 1);
          if (s) shored = true;
          return `${toward(shifts[i].dir)} ${around(shifts[i].t)}${s || f.coast === 'ok' ? ` (${s ? shore(s) : hidden})` : ''}`;
        };
        const more = shifts.length > 2 ? L(' Il tourne aussi entre-temps ou après.', ' It also turns in between or later.') : '';
        lines.push(`${turns} ${part(0)}, ${L('puis', 'then')} ${part(worst)}.${more}`);
      } else if (w.complete) lines.push(L('Pas de bascule de 45° ou plus prévue.', 'No shift of 45° or more forecast.'));
    }
    if (!w.complete) lines.push(L('Prévision incomplète pour la nuit.', 'The forecast does not cover the whole night.'));
  }
  if (f.swell && f.forecast !== 'pending') {
    const s = f.swell;
    const parts = [formatValue(s.m, 'waveHeight', f.units), s.period === null ? null : `${Math.round(s.period)} s`, s.dir === null ? null : of(s.dir), around(s.t), s.gap ? L('inconnue une partie de la nuit', 'unknown for part of the night') : null].filter(Boolean).join(', ');
    lines.push(L(`Houle au large : ${parts}.`, `Swell offshore: ${parts}.`));
  } else if (f.forecast === 'ok' && f.sea !== 'enclosed') lines.push(f.sea === 'pending' ? L('Lecture de la houle…', 'Reading the swell…') : L('Houle inconnue : pas de prévision de mer.', 'Swell unknown: no sea forecast.'));

  const caveat = shored
    ? L('Côte approximative. Inconnus : fond, tenue, houle qui contourne une pointe, rafales locales. La prévision peut se tromper.', 'Approximate coastline. Not known: depth, holding, swell wrapping round a headland, local gusts. The forecast can be wrong.')
    : L('Inconnus : fond, tenue, rafales locales. La prévision peut se tromper.', 'Not known: depth, holding, local gusts. The forecast can be wrong.');
  return { period, lines: lines.map(unbroken), caveat };
}

/** A figure stays with its unit, and French keeps the colon with its word. */
const unbroken = (line: string) => line.replace(/(\d) (h|nd|kn|M|NM|m|ft|s)(?![\p{L}])/gu, '$1\u00a0$2').replace(/ :/g, '\u00a0:');

/* ------------------------------------------------------------------ the block */

export interface NightInput {
  /** Where the boat will lie; null hides the block. */
  at: LatLon | null;
  zone: string;
  units: UnitPrefs;
  forecast: NightFacts['forecast'];
  wind: WindSeries | null;
  swell: SwellSeries | null;
  sea: NightFacts['sea'];
  savedAt: number | null;
}

/** The boat swings and the GPS wanders by less than this: same shore. */
const SAME_SPOT_KM = 0.1;

const liveTile: ReadTile = async (z, x, y, signal) => (await readWater(z, x, y, signal))?.shapes ?? null;

export function createNightBlock(redraw: () => void, readTile: ReadTile = liveTile) {
  const period = h('p.scope__note');
  const lines = h('div.scope__night-lines');
  const caveat = h('p.scope__note');
  const title = h('h3', { tabindex: '-1' }, L('Cette nuit au mouillage', 'Tonight at anchor'));
  const el = h('section.scope__night', { hidden: true, 'data-testid': 'scope-night' }, title, period, lines, caveat);
  /** The block sits under the form: this line, under the answer, says it is there. */
  const gist = h('span');
  const jump = h('button.btn.btn--quiet.scope__night-jump', { type: 'button', hidden: true, 'data-testid': 'scope-night-jump', onclick: () => {
    el.scrollIntoView?.({ block: 'start' });
    title.focus({ preventScroll: true });
  } }, gist, icon(ICONS.chevron));

  let coast: { at: LatLon; dirs: string; value: 'pending' | Coast } | null = null;

  /** The coastline upwind, read once per spot and set of directions. */
  function coastAt(at: LatLon, dirs: number[]) {
    const key = [...new Set(dirs.map((d) => Math.round(d / 5) * 5))].sort((a, b) => a - b).join(' ');
    if (coast && coast.dirs === key && haversine(coast.at, at) < SAME_SPOT_KM) return coast;
    const asked: NonNullable<typeof coast> = (coast = { at, dirs: key, value: 'pending' });
    void loadCoast(at, dirs, readTile)
      .catch((): Coast => ({ state: 'unreadable' }))
      .then((c) => {
        asked.value = c;
        if (coast === asked) redraw();
      });
    return asked;
  }

  const say = (node: HTMLElement, text: string) => {
    if (node.textContent !== text) node.textContent = text;
  };

  function update(i: NightInput): void {
    el.hidden = jump.hidden = !i.at;
    if (!i.at) return;
    const now = Math.floor(Date.now() / 1000);
    const win = nightWindow(now, i.at.lat, i.at.lon, i.zone);
    const wind = i.forecast === 'ok' ? nightWind(i.wind, win.from, win.to) : null;
    const dirs = wind?.phases.flatMap((p) => p.dirs) ?? [];
    const asked = dirs.length ? coastAt(i.at, dirs) : null;
    const read = asked?.value;
    const t = nightText({
      now,
      ...win,
      zone: i.zone,
      units: i.units,
      forecast: i.forecast,
      wind,
      coast: read === undefined ? 'unreadable' : read === 'pending' ? 'pending' : read.state,
      // Measured from the spot the coast was read for
      shelters: typeof read === 'object' && read.state === 'ok' ? wind!.phases.map((p) => shelter(read.grid, asked!.at, p.dirs)) : [],
      swell: nightSwell(i.swell, win.from, win.to),
      sea: i.sea,
      savedAt: i.savedAt
    });
    const gust = wind?.gust ? formatValue(wind.gust.ms, 'speed', i.units) : null;
    // Before dawn this night is nearly over, and the stay counts the next one too
    const ending = win.from === now && win.to - now < 6 * 3600;
    say(gist, unbroken(gust ? (ending ? L(`D’ici 9 h : rafales ${gust}`, `Until 9 am: gusts ${gust}`) : L(`Cette nuit : rafales ${gust}`, `Tonight: gusts ${gust}`)) : L('Cette nuit au mouillage', 'Tonight at anchor')));
    say(period, t.period);
    say(caveat, t.caveat);
    if (lines.textContent !== t.lines.join('')) lines.replaceChildren(...t.lines.map((l) => h('p', null, l)));
  }
  /** A coast that could not be read is asked again. */
  const reopen = () => {
    if (typeof coast?.value === 'object' && coast.value.state === 'unreadable') coast = null;
  };
  return { el, jump, update, reopen };
}
