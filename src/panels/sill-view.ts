/**
 * « Vous passez de 09:40 à 15:10 »: the sill or the drying berth of a place, typed once from the
 * chart or the pilot book, then its hours in the tide tab and on the home card. The hours shown are
 * the cautious ones of tools/sill.ts; the port's own hours (gates, locks) are never known here.
 */
import { L, LOCALE } from '../i18n';
import type { AppContext } from '../app';
import { dayKey } from '../data/day';
import { enclosedWater, nearestPort } from '../data/tides';
import { convert, formatValue, toBase, unitLabel, type UnitPrefs } from '../data/units';
import { parseStoredObject, safeStorage } from '../state/storage';
import { loadSill, removeSill, saveSill, sillAt, type SillPassages, type SillSettings } from '../tools/sill';
import { clear, h, uid } from '../ui/dom';
import { formatDay } from './charts';
import { outside, TIDE_TABLES } from './tide-view';
import { nextDayStart } from './time-window';

interface Place {
  lat: number;
  lon: number;
}
type Context = Pick<AppContext, 'settings' | 'announce'>;
type Name = 'sill' | 'draught' | 'margin';
const NAMES: Name[] = ['sill', 'draught', 'margin'];

const HOUR = 3600;
/** Today and the two days after: those of the list of high and low waters. */
const DAYS = 3;
/** Where the anchor tool keeps the boat, metres as typed; only read. */
const ANCHOR_BOAT = 'kornog.anchor-boat.v1';
/** A usual margin in calm water, shown in its field for the sailor to change. */
const USUAL_MARGIN = 0.5;
/** Metres, as tools/sill.ts accepts them. */
const LIMITS: Record<Name, [number, number]> = { sill: [-10, 20], draught: [0.05, 10], margin: [0, 5] };

interface Passage {
  /** null: open since before now. */
  from: number | null;
  /** null: still open 12 h after the last day shown. */
  to: number | null;
  sure: boolean;
}
interface Answer {
  passages: Passage[];
  result: SillPassages;
  until: number;
}

/** The last answer worked out: the home card is drawn several times while it loads. */
let last: { key: string; answer: Answer | null } | null = null;

/** The passages of the days shown; null where no port tide is known. */
function answerFor(place: Place, s: SillSettings, now: number, zone: string): Answer | null {
  const from = Math.floor(now / 60) * 60;
  const key = JSON.stringify([place.lat, place.lon, s, from, zone]);
  if (last?.key === key) return last.answer;
  let until = from;
  for (let i = 0; i < DAYS; i++) until = nextDayStart(until, zone);
  const result = sillAt(place.lat, place.lon, s, from, until);
  let answer: Answer | null = null;
  if (result.status !== 'refused') {
    // The last passage may end the day after: its end is looked for further on
    const further = result.windows.some((w) => w.close.clipped) ? sillAt(place.lat, place.lon, s, from, until + 12 * HOUR) : result;
    const windows = further.status === 'refused' ? [] : further.windows.filter((w) => w.open.safe < until);
    const passages = [
      ...windows.map((w) => ({ at: w.open.safe, from: w.open.clipped ? null : w.open.safe, to: w.close.clipped ? null : w.close.safe, sure: true })),
      ...result.doubtful.map((d) => ({ at: d.from, from: d.from, to: d.to, sure: false }))
    ].sort((a, b) => a.at - b.at);
    answer = { passages, result, until };
  }
  last = { key, answer };
  return answer;
}

const clock = (t: number, zone: string) => new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone }).format(t * 1000);

/** '' today, « demain », else « ven. 25 ». */
function dayName(t: number, now: number, zone: string): string {
  const key = dayKey(t, zone);
  if (key === dayKey(now, zone)) return '';
  return key === dayKey(now + 24 * HOUR, zone) ? L('demain', 'tomorrow') : formatDay(t, zone);
}

/** « demain de 05:40 à 09:50 », « jusqu’à 21:10 ». */
function span(p: Passage, now: number, zone: string): string {
  const dayBefore = (t: number) => {
    const day = dayName(t, now, zone);
    return day ? `${day} ` : '';
  };
  const end = p.to === null ? '…' : clock(p.to, zone);
  if (p.from === null) return L(`jusqu’à ${p.to === null ? '' : dayBefore(p.to)}${end}`, `until ${p.to === null ? '' : dayBefore(p.to)}${end}`);
  return L(`${dayBefore(p.from)}de ${clock(p.from, zone)} à ${end}`, `${dayBefore(p.from)}from ${clock(p.from, zone)} to ${end}`);
}

/** All day long, never, or too close to say: in full, with the figures. */
function withoutHours(a: Answer, s: SillSettings, zone: string, units: UnitPrefs): string {
  const m = (v: number) => formatValue(v, 'waveHeight', units);
  const day = formatDay(a.until - HOUR, zone);
  const { result: r } = a;
  if (r.status === 'always') {
    const under = r.lowest - r.errors.heightM - s.sill - s.draught;
    return L(`Vous passez à toute heure d’ici ${day} au soir : même au plus bas, il reste au moins ${m(under)} sous la quille.`, `You can pass at any time until the evening of ${day}: even at the lowest, at least ${m(under)} is left under the keel.`);
  }
  if (r.status === 'doubtful') return L(`Aucun passage sûr d’ici ${day} au soir : il faut ${m(r.threshold)} d’eau au-dessus du zéro des cartes, la marée prévue monte à ${m(r.highest)}, trop juste avec son erreur.`, `No safe passage until the evening of ${day}: it takes ${m(r.threshold)} of water above chart datum, the predicted tide rises to ${m(r.highest)}, too close given its error.`);
  return L(`Vous ne passez pas d’ici ${day} au soir : il faut ${m(r.threshold)} d’eau au-dessus du zéro des cartes, la marée prévue monte à ${m(r.highest)} au plus.`, `You cannot pass until the evening of ${day}: it takes ${m(r.threshold)} of water above chart datum, the predicted tide rises to ${m(r.highest)} at most.`);
}

/** The first safe passage in words, or why there is none; `first` is that passage. */
function firstAnswer(a: Answer, s: SillSettings, now: number, zone: string, units: UnitPrefs): { text: string; first: Passage | null } {
  const first = a.passages.find((p) => p.sure) ?? null;
  if (!first || a.result.status === 'always') return { text: withoutHours(a, s, zone, units), first: null };
  return { text: L(`Vous passez ${span(first, now, zone)}.`, `You can pass ${span(first, now, zone)}.`), first };
}

/** The line of the home card; null until a height has been typed for this place. */
export function sillLine(ctx: Pick<AppContext, 'settings'>, place: Place, zone: string): HTMLElement | null {
  const s = loadSill(place.lat, place.lon);
  const now = Date.now() / 1000;
  const a = s && answerFor(place, s, now, zone);
  if (!s || !a) return null;
  const { text, first } = firstAnswer(a, s, now, zone, ctx.settings.get().units);
  const next = first && a.passages.find((p) => p.sure && p !== first);
  const sentence = text.charAt(0).toLowerCase() + text.slice(1);
  return h(
    'p.today__sill',
    null,
    h('strong', null, L('Seuil : ', 'Sill: ')),
    next ? `${sentence.slice(0, -1)}${L(', puis ', ', then ')}${span(next, now, zone)}.` : sentence,
    h('span.today__sill-note', null, L(' Calcul sur la marée prévue, erreur comptée : à vérifier avec l’annuaire du Shom et les horaires du port.', ' Worked out from the predicted tide, its error included: check the Shom tide tables and the port’s own hours.'))
  );
}

const plain = (v: number) => new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2, useGrouping: false }).format(v);

function anchorDraught(): number | null {
  try {
    const v = parseStoredObject(safeStorage()?.getItem(ANCHOR_BOAT)).draught;
    const n = typeof v === 'string' && v.trim() ? Number(v.replace(',', '.').replace(/\s|m$/gi, '')) : NaN;
    return n >= LIMITS.draught[0] && n <= LIMITS.draught[1] ? n : null;
  } catch {
    return null;
  }
}

function mistakes(name: Name, unit: string, lo: string, hi: string): { empty: string; letters: string; range: string } {
  if (name === 'sill')
    return {
      empty: L('Indiquez la hauteur du seuil ou du fond.', 'Enter the height of the sill or of the bottom.'),
      letters: L('Indiquez la hauteur du seuil en chiffres.', 'Enter the height of the sill in figures.'),
      range: L(`La hauteur va de ${lo} à ${hi} ${unit}.`, `The height goes from ${lo} to ${hi} ${unit}.`)
    };
  if (name === 'draught')
    return {
      empty: L('Indiquez le tirant d’eau.', 'Enter the draught.'),
      letters: L('Indiquez le tirant d’eau en chiffres.', 'Enter the draught in figures.'),
      range: L(`Le tirant d’eau va de ${lo} à ${hi} ${unit}.`, `The draught goes from ${lo} to ${hi} ${unit}.`)
    };
  return {
    empty: L('Indiquez la marge sous la quille, 0 si vous n’en voulez pas.', 'Enter the margin under the keel, 0 for none.'),
    letters: L('Indiquez la marge en chiffres.', 'Enter the margin in figures.'),
    range: L(`La marge va de ${lo} à ${hi} ${unit}.`, `The margin goes from ${lo} to ${hi} ${unit}.`)
  };
}

export interface SillCard {
  el: HTMLElement;
  /** (Re)writes the answer; what is being typed stays. */
  draw(zone: string): void;
}

export function createSillCard(ctx: Context, place: Place): SillCard {
  const answer = h('div.sill__result');
  const summary = h('summary');
  const body = h('div.sill__body');
  const fold = h('details.sill__fold', null, summary, body);
  const el = h('section.sill', L({ 'aria-label': 'Seuil et échouage' }, { 'aria-label': 'Sill and drying berth' }), answer, fold);
  const known = !enclosedWater(place.lat, place.lon) && !!nearestPort(place.lat, place.lon);
  /** Kept here too: with a blocked storage the sill lasts for the visit. */
  let current = known ? loadSill(place.lat, place.lon) : null;
  let zone = 'UTC';
  let formUnit: string | null = null;

  const drawAnswer = () => {
    clear(answer);
    const { units } = ctx.settings.get();
    const s = current;
    const m = (v: number) => `${plain(convert(v, 'waveHeight', units))}\u00a0${unitLabel('waveHeight', units)}`;
    summary.textContent = s
      ? L(`Seuil ${m(s.sill)}, tirant d’eau ${m(s.draught)}, marge ${m(s.margin)} : modifier`, `Sill ${m(s.sill)}, draught ${m(s.draught)}, margin ${m(s.margin)}: change`)
      : L('Passer un seuil ou flotter à l’échouage : à quelle heure ?', 'Passing a sill or floating off a drying berth: at what time?');
    const now = Date.now() / 1000;
    const a = s && answerFor(place, s, now, zone);
    if (!s || !a) return;
    const { text, first } = firstAnswer(a, s, now, zone, units);
    const days = new Map<string, string[]>();
    if (a.result.status !== 'always')
      for (const p of a.passages) {
        if (p === first) continue;
        const from = p.from ?? now;
        const day = formatDay(from, zone);
        const hours = `${clock(from, zone)} ${L('à', 'to')} ${p.to === null ? '…' : clock(p.to, zone)}${p.sure ? '' : L(' (trop juste)', ' (too close)')}`;
        days.set(day, [...(days.get(day) ?? []), hours]);
      }
    const { errors, port } = a.result;
    answer.append(h('h3.chart__title', { tabindex: '-1' }, L('Seuil et échouage', 'Sill and drying berth')), h('p.sill__answer', null, text));
    if (days.size)
      answer.append(
        h(
          'ul.sill__days',
          L({ 'aria-label': 'Passages suivants' }, { 'aria-label': 'Next passages' }),
          [...days].map(([day, list]) => h('li', null, h('span.sill__day', null, day), ' ', h('span', null, list.join(', '))))
        )
      );
    answer.append(
      h('p.small.muted', null, L(`Ces heures comptent déjà l’erreur de la marée du port : ${Math.round(errors.heightM * 100)}\u00a0cm et ${errors.minutes}\u00a0min.`, `These times already include the error of the port’s tide: ${Math.round(errors.heightM * 100)}\u00a0cm and ${errors.minutes}\u00a0min.`)),
      h(
        'p.small.muted',
        null,
        L(`Calcul sur la marée prévue à ${port!.name}, sans le vent ni la pression. À vérifier avec l’`, `Worked out from the tide predicted at ${port!.name}, without wind or pressure. Check it against the `),
        outside(TIDE_TABLES, L('annuaire des marées du Shom', 'official Shom tide tables')),
        L(' et auprès du port : Kornog ne connaît ni les portes ni les heures d’écluse.', ' and with the port: Kornog knows neither the gates nor the lock hours.')
      )
    );
  };

  const drawForm = () => {
    const { units } = ctx.settings.get();
    const unit = unitLabel('waveHeight', units);
    // What is typed stays, unless the unit beside it has changed
    if (formUnit === unit) return;
    formUnit = unit;
    clear(body);
    if (!known) {
      const r = sillAt(place.lat, place.lon, { sill: 0, draught: 1, margin: 0 }, 0, HOUR);
      body.append(h('p.small', null, r.status === 'refused' ? r.why : ''));
      return;
    }
    const saved = current;
    const borrowed = saved ? null : anchorDraught();
    const inputs = {} as Record<Name, HTMLInputElement>;
    const errors = {} as Record<Name, HTMLElement>;
    const field = (name: Name, label: string, value: number | null, hint: string | null) => {
      const id = uid('sill');
      errors[name] = h('span.sill__error', { id: `${id}-error`, hidden: true });
      inputs[name] = h('input.input.sill__input', {
        id,
        name,
        type: 'text',
        inputmode: 'decimal',
        autocomplete: 'off',
        value: value === null ? '' : plain(convert(value, 'waveHeight', units)),
        'aria-describedby': `${hint ? `${id}-hint ` : ''}${id}-error`
      });
      return h('div.field', null, h('label', { for: id }, label), hint ? h('span.small', { id: `${id}-hint` }, hint) : null, h('span.field__row', null, inputs[name], h('span.field__unit', null, unit)), errors[name]);
    };
    // Phones have no minus sign on their number keyboard
    const below = h('input', { type: 'checkbox', name: 'below' });
    below.checked = !!saved && saved.sill < 0;

    /** Metres, or what is wrong. */
    const read = (name: Name): number | string => {
      const [min, max] = LIMITS[name];
      const shown = (v: number) => plain(convert(v, 'waveHeight', units));
      const say = mistakes(name, unit, shown(min), shown(max));
      const typed = inputs[name].value.replace(/\s/g, '').replace(/(m|ft)$/i, '').replace(',', '.').replace(/[−–]/g, '-');
      if (!typed) return say.empty;
      if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(typed)) return say.letters;
      const v = Number(typed);
      const metres = toBase(name === 'sill' && below.checked ? -Math.abs(v) : v, 'waveHeight', units);
      return metres < min || metres > max ? say.range : metres;
    };
    const forget = h('button.btn.btn--quiet', { type: 'button', hidden: !saved }, L('Oublier ce seuil', 'Forget this sill'));
    forget.addEventListener('click', () => {
      removeSill(place.lat, place.lon);
      current = null;
      formUnit = null;
      drawForm();
      drawAnswer();
      summary.focus();
      ctx.announce(L('Seuil oublié.', 'Sill forgotten.'));
    });
    const submit = (e: Event) => {
      e.preventDefault();
      const values = NAMES.map(read);
      let wrong: Name | null = null;
      NAMES.forEach((name, i) => {
        const v = values[i];
        const bad = typeof v === 'string';
        errors[name].hidden = !bad;
        errors[name].textContent = bad ? v : '';
        if (bad) inputs[name].setAttribute('aria-invalid', 'true');
        else inputs[name].removeAttribute('aria-invalid');
        if (bad) wrong ??= name;
      });
      if (wrong) return inputs[wrong as Name].focus();
      const [sill, draught, margin] = values as number[];
      current = { sill, draught, margin };
      saveSill(place.lat, place.lon, current);
      drawAnswer();
      forget.hidden = false;
      fold.open = false;
      // The hours stand above the fold that has just closed: the eye and the focus go there
      answer.querySelector('h3')?.focus();
      ctx.announce(answer.querySelector('.sill__answer')?.textContent ?? '');
    };
    body.append(
      h(
        'form.sill__form',
        { novalidate: true, onsubmit: submit },
        field('sill', L('Hauteur du seuil ou du fond qui découvre', 'Height of the sill or of the drying bottom'), saved ? Math.abs(saved.sill) : null, L('Au-dessus du zéro des cartes, lue sur la carte ou dans le guide nautique.', 'Above chart datum, read on the chart or in the pilot book.')),
        h('label.sill__below', null, below, h('span', null, L('Sous le zéro des cartes : ne découvre jamais', 'Below chart datum: never dries'))),
        field('draught', L('Tirant d’eau', 'Draught'), saved?.draught ?? borrowed, borrowed === null ? null : L('Valeur reprise de l’outil Mouillage.', 'Value taken from the anchor tool.')),
        field('margin', L('Marge sous la quille', 'Margin under the keel'), saved?.margin ?? USUAL_MARGIN, L('Plus s’il y a du clapot ou de la houle.', 'More in chop or swell.')),
        h('div.sill__actions', null, h('button.btn.btn--primary', { type: 'submit' }, L('Calculer mes heures', 'Work out my times')), forget)
      )
    );
  };

  return {
    el,
    draw: (tz) => {
      zone = tz;
      drawForm();
      drawAnswer();
    }
  };
}
