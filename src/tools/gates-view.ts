/**
 * What the plan says of the passes ruled by the stream: one line each with the hour of passage and
 * whether it is right, one button for the departure that meets them all, and where the hours come from.
 */
import { L, LOCALE } from '../i18n';
import { DEFAULT_UNITS, KN_PER_MS, type UnitPrefs } from '../data/units';
import { streamSpeed } from '../panels/tide-view';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { BREACH_WORDS } from './departure-view';
import { windText } from './route-wind';
import type { JudgedOk } from './routing/departures';
import { NEAR_SLACK_KN, tideErrorMin, type GateCrossing } from './routing/gates';
import { ROUGH_STREAM_KN, ROUGH_WIND_KN, streamWords, type PassageCrossing } from './routing/passages';
import '../styles/route-gates.css';

const hm = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
const dayHm = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
const knots = (kn: number, units: UnitPrefs) => streamSpeed(kn / KN_PER_MS, units).replace(/\s/g, '\u00a0');

const over = (r: JudgedOk) => r.breaches.filter((b) => !b.endsWith('Unknown')).map((b) => BREACH_WORDS[b]).join(', ');
const rough = (p: PassageCrossing | undefined) => !!p && (p.against || p.across || p.windAgainst);

/** What the stream does there at that passage: a route may go through the same pass twice. */
export const passageOf = (c: GateCrossing, passages: readonly PassageCrossing[]): PassageCrossing | undefined =>
  passages.filter((x) => x.name === c.gate.name).sort((a, b) => Math.abs((a.fromMs + a.toMs) / 2 - c.atMs) - Math.abs((b.fromMs + b.toMs) / 2 - c.atMs))[0];

/** « Raz de Sein : vous y passez à 14:20, courant contre vous (3,1 nd). Passez entre 11:40 et 12:30. » */
export function gateText(c: GateCrossing, p: PassageCrossing | undefined, units: UnitPrefs = DEFAULT_UNITS, startMs = c.atMs): string {
  const name = c.gate.name;
  const time = (sameDay(c.atMs, startMs) ? hm : dayHm).format(c.atMs);
  // The stream holds the boat before it gets there: the hour is only the one planned
  const you = p?.held ? L('vous y seriez', 'you would pass') : L('vous y passez', 'you pass');
  const w = c.window;
  const from = w && (sameDay(w.fromMs, c.atMs) ? hm : dayHm).format(w.fromMs);
  const to = w && hm.format(w.toMs);
  const wind = p?.windAgainst ? L(' Mais vent prévu contre le courant : mer dure.', ' But forecast wind against the stream: rough sea.') : '';
  if (c.state === 'good') {
    const window = L(`(de ${from} à ${to})`, `(${from} to ${to})`);
    // The tide is right, the passage is not: said in the same breath
    if (p?.stream && (p.against || p.across)) {
      const trouble = p.against ? L(`courant contraire trop fort aux abords (${knots(p.stream.kn, units)})`, `the stream against you is too strong in the approaches (${knots(p.stream.kn, units)})`) : L(`courant de travers trop fort pour votre vitesse (${knots(p.stream.kn, units)})`, `the cross stream is too strong for your speed (${knots(p.stream.kn, units)})`);
      return L(`${name} : vous y passez à ${time}, à l’heure de la marée ${window}, mais ${trouble}.${wind}`, `${name}: you pass at ${time}, at the right time of tide ${window}, but ${trouble}.${wind}`);
    }
    const stream = !p?.stream ? L('Courant avec vous, force non connue de Kornog.', 'Stream with you, strength not known to Kornog.') : p.stream.way === 'slack' ? L('Courant faible.', 'Weak stream.') : L(`Courant ${streamWords(p.stream, units)}.`, `Stream ${streamWords(p.stream, units)}.`);
    return L(`${name} : vous y passez à ${time}, bonne heure de marée ${window}. ${stream}${wind}`, `${name}: you pass at ${time}, a good time of tide ${window}. ${stream}${wind}`);
  }
  const kn = p?.stream && (c.state !== 'against' || p.stream.way === 'against') && p.stream.way !== 'slack' ? ` (${knots(p.stream.kn, units)})` : '';
  const why = {
    against: L(`courant contre vous${kn}`, `stream against you${kn}`),
    late: L(`courant avec vous mais déjà fort${kn}`, `stream with you but already strong${kn}`),
    turn: L('trop près de la renverse pour être sûr du courant', 'too close to the turn to be sure of the stream'),
    tight: L('heure trop juste : quelques minutes d’écart suffiraient à la manquer', 'too fine a time: a few minutes’ difference would miss it')
  }[c.state];
  const what = w
    ? L(`Passez entre ${from} et ${to}.`, `Pass between ${from} and ${to}.`)
    : c.none === 'strong'
      ? L('Aucune heure sûre à ces marées : courant trop fort.', 'No sure time at these tides: stream too strong.')
      : L('Passage trop loin du départ pour garantir une heure : prévoyez une étape avant, ou refaites le calcul en approchant.', 'The pass is too far from the departure to give a sure time: plan a stop before it, or calculate again as you get closer.');
  return L(`${name} : ${you} à ${time}, ${why}. ${what}`, `${name}: ${you} at ${time}, ${why}. ${what}`) + (wind && L(' Vent prévu contre le courant : mer dure.', ' Forecast wind against the stream: rough sea.'));
}

export interface GatesInput {
  gates: GateCrossing[];
  passages: PassageCrossing[];
  units?: UnitPrefs;
  /** Departure of the plan, to give the day when it is another one. */
  startMs?: number;
  onLeave: (departureMs: number) => void;
}
export interface GatesView {
  root: HTMLElement;
  /** A departure that meets the passes better is worth seeking. */
  wanted: boolean;
  /** Shows the departure found, or that there is none, and returns it in words; `planned`: the departure of the plan. */
  offer: (found: JudgedOk | null, planned: number) => string;
}

/** Null when the route goes through no pass with a rule: nothing is added to the plan. */
export function renderGates(input: GatesInput): GatesView | null {
  const { gates, passages, onLeave } = input;
  if (!gates.length) return null;
  const units = input.units ?? DEFAULT_UNITS;
  const items = gates.map((c) => {
    const p = passageOf(c, passages);
    const fine = c.state === 'good' && !rough(p);
    return { fine, node: h('li.gates__item', { class: fine ? undefined : 'gates__item--change' }, icon(fine ? ICONS.check : ICONS.alert), h('span', null, gateText(c, p, units, input.startMs))) };
  });
  const answer = h('div.gates__answer', { hidden: true });
  const error = Math.max(...gates.map((c) => tideErrorMin(c.gate)));
  const sources = [...new Map(gates.flatMap((c) => c.gate.sources).map((s) => [s.url, s])).values()];
  const root = h(
    'div.gates',
    { role: 'group', 'aria-label': L('Passages à courant', 'Tidal passages'), 'data-testid': 'route-gates' },
    h('ul.gates__list', null, ...items.map((x) => x.node)),
    answer,
    h('p.gates__note', null, L('Marée prédite : vérifiez dans les documents officiels.', 'Predicted tide: check the official documents.')),
    h(
      'details.gates__more',
      null,
      h('summary', null, L('D’où viennent ces heures', 'Where these times come from')),
      h('p', null, L(`La fenêtre s’ouvre quand le courant a tourné selon toutes les sources ci-dessous, et se ferme avant qu’il ne tourne selon la première d’entre elles. On en retire l’erreur de la marée prédite (${error} min, sans l’effet du vent ni de la pression) et celle de votre heure de passage (10 % du temps de route, 5 min au moins).${gates.some((c) => c.gate.nearSlack) ? ` Aux raz, elle s’arrête dès que le courant peut dépasser ${knots(NEAR_SLACK_KN, units)}.` : ''}`, `The window opens once the stream has turned according to every source below, and closes before it turns according to the first of them. The error of the predicted tide (${error} min, without the effect of wind and pressure) and that of your time of passage (10% of the time under way, at least 5 min) are taken off.${gates.some((c) => c.gate.nearSlack) ? ` In the races, it ends as soon as the stream may exceed ${knots(NEAR_SLACK_KN, units)}.` : ''}`)),
      h('p', null, L(`Vent contre courant : signalé quand le vent prévu atteint ${windText(ROUGH_WIND_KN, units)} contre ${knots(ROUGH_STREAM_KN, units)} de courant. La houle n’est pas jugée ici.`, `Wind against stream: reported when the forecast wind reaches ${windText(ROUGH_WIND_KN, units)} against ${knots(ROUGH_STREAM_KN, units)} of stream. The swell is not judged here.`)),
      h('ul.gates__sources', null, ...sources.map((s) => h('li', null, h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.name))))
    )
  );
  return {
    root,
    wanted: items.some((x) => !x.fine),
    offer: (found, planned) => {
      answer.hidden = false;
      if (!found) {
        answer.replaceChildren(h('p', null, L('Aucun départ proche ne passe à la bonne heure.', 'No departure close to yours passes at the right time.')));
        return answer.textContent!;
      }
      const when = (sameDay(found.departureMs, planned) ? hm : dayHm).format(found.departureMs);
      const unknown = found.breaches.every((b) => b.endsWith('Unknown'));
      answer.replaceChildren(
        h('button.btn', { type: 'button', 'data-testid': 'route-gates-leave', onclick: () => onLeave(found.departureMs) }, sameDay(found.departureMs, planned) ? L(`Partir à ${when}`, `Leave at ${when}`) : L(`Partir ${when}`, `Leave ${when}`)),
        ...(found.breaches.length ? [h('p', null, unknown ? L('À la bonne heure, mais la météo de ce départ n’est pas toute connue.', 'At the right time, but the weather of that departure is not all known.') : L(`À la bonne heure, mais hors de vos limites : ${over(found)}.`, `At the right time, but outside your limits: ${over(found)}.`))] : [])
      );
      return L(`${gates[0].gate.name}, bonne heure proposée : ${[...answer.children].map((x) => x.textContent).join('. ')}`, `${gates[0].gate.name}, right time offered: ${[...answer.children].map((x) => x.textContent).join('. ')}`);
    }
  };
}
