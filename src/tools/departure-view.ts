/**
 * The departure planner's result: one sentence naming the recommended departure, how the score is
 * made, the ten best departures, then every departure in time order. Each calculable row has a
 * « Choisir » button that hands its time back to the route tool.
 */
import { DEFAULT_UNITS, type UnitPrefs } from '../data/units';
import { h, uid } from '../ui/dom';
import { formatDurationH } from './plan-view';
import { windNumber, windText, windUnit, windWords } from './route-wind';
import { COMFORT_WEIGHT, GUST_FACTOR, SPEED_WEIGHT, type DepartureScores, type ScoredDeparture } from './routing/departures';

export interface DepartureViewInput extends DepartureScores {
  /** Accepted wind, knots. */
  maxWindKn: number;
  /** The user's units, for the winds. */
  units?: UnitPrefs;
  /** The days compared, after « les » or « des ». */
  period?: string;
  onChoose: (departureMs: number) => void;
  /** True when the route compared goes round the coast rather than straight between the user's points. */
  goesRound?: boolean;
}

const PERIOD = '5 prochains jours';

/** Rows of the best-first table. */
const TOP = 10;

const dayHm = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const hm = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const dayShortHm = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
/** Arrival: the time alone on the departure's day, else with the day. */
const arrival = (r: Ok) => (new Date(r.etaMs).toDateString() === new Date(r.departureMs).toDateString() ? hm : dayShortHm).format(r.etaMs);
const int0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });

type Ok = Extract<ScoredDeparture, { ok: true }>;

/** The lead sentence: the recommended departure, or why there is none. */
export function departureLead(s: DepartureScores, maxWindKn: number, units: UnitPrefs = DEFAULT_UNITS, period = PERIOD): string {
  const ok = s.results.filter((r): r is Ok => r.ok);
  if (!ok.length) return `Aucun départ n’est calculable sur les ${period} : voir la raison de chaque départ ci-dessous.`;
  if (!s.recommended) return `Aucun départ ne reste sous votre limite de ${windWords(maxWindKn, units)} de vent (rafales jusqu’à ${windWords(maxWindKn * GUST_FACTOR, units)}) sur les ${period}.`;
  const r = s.recommended;
  const gusts = r.gustGaps > 0 ? ' Rafales inconnues sur une partie du trajet : vérifiez-les avant de partir.' : '';
  return `Départ conseillé ${dayHm.format(r.departureMs)} : arrivée ${dayHm.format(r.etaMs)}, ${formatDurationH(r.durationH)} de mer, vent jusqu’à ${windWords(r.maxWindKn, units)} (note ${r.score}/100).${gusts}`;
}

const wind = (r: Ok, units: UnitPrefs) => `${windNumber(r.maxWindKn, units)} / ${r.maxGustKn === null ? `— ${windUnit(units)}` : windText(r.maxGustKn, units)}`;

function row(r: ScoredDeparture, recommendedMs: number | null, units: UnitPrefs, onChoose: (ms: number) => void): HTMLElement {
  const when = dayHm.format(r.departureMs);
  if (!r.ok) {
    return h('tr.departures__row.departures__row--fail', null, h('th', { scope: 'row' }, when), h('td.departures__reason', { colspan: '4' }, `Non calculable : ${r.reason}`));
  }
  const best = r.departureMs === recommendedMs;
  const badges = [best ? h('span.departures__badge.departures__badge--best', null, 'Recommandé') : null, r.overLimit ? h('span.departures__badge.departures__badge--over', null, 'au-delà de votre limite') : null];
  return h(
    'tr',
    { class: `departures__row${best ? ' departures__row--best' : ''}${r.overLimit ? ' departures__row--over' : ''}` },
    h('th', { scope: 'row' }, when, ...badges, h('button.btn.departures__choose', { type: 'button', 'aria-label': `Choisir le départ ${when}`, onclick: () => onChoose(r.departureMs) }, 'Choisir')),
    h('td', null, formatDurationH(r.durationH), h('span.departures__sub', null, `arr. ${arrival(r)}`)),
    h('td', null, wind(r, units), r.gustGaps > 0 && r.maxGustKn !== null ? h('span.departures__sub', null, 'rafales en partie inconnues') : null),
    h('td', null, `${int0.format(r.beatingShare * 100)} %`, r.motorH > 0.05 ? h('span.departures__sub', null, `moteur ${formatDurationH(r.motorH)}`) : null),
    h('td.departures__score', null, String(r.score), h('span.departures__meter', { 'aria-hidden': 'true' }, h('span', { style: { width: `${r.score}%` } })))
  );
}

function table(caption: string, rows: ScoredDeparture[], recommendedMs: number | null, units: UnitPrefs, onChoose: (ms: number) => void): HTMLElement {
  return h(
    'div.plan__scroll.departures__scroll',
    null,
    h(
      'table.plan__table.departures__table',
      null,
      h('caption.sr-only', null, caption),
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', { scope: 'col' }, 'Départ'),
          h('th', { scope: 'col' }, 'Durée'),
          h('th', { scope: 'col', title: 'Vent moyen le plus fort / rafale la plus forte sur le trajet' }, 'Vent / raf.'),
          h('th', { scope: 'col', title: 'Part du temps passée à louvoyer au près' }, 'Près'),
          h('th', { scope: 'col' }, 'Note')
        )
      ),
      h('tbody', null, ...rows.map((r) => row(r, recommendedMs, units, onChoose)))
    )
  );
}

export function renderDepartures(input: DepartureViewInput): HTMLElement {
  const { results, recommended, maxWindKn, onChoose } = input;
  const units = input.units ?? DEFAULT_UNITS;
  const period = input.period ?? PERIOD;
  const recMs = recommended?.departureMs ?? null;
  const ok = results.filter((r): r is Ok => r.ok);
  // Best first; the recommended row leads even when a faster one is beyond the limit
  const ranked = ok.slice().sort((a, b) => (a.departureMs === recMs ? -1 : b.departureMs === recMs ? 1 : b.score - a.score || a.departureMs - b.departureMs));
  const top = ranked.slice(0, TOP);
  const allId = uid('departures-all');
  return h(
    'section.plan.departures',
    { 'aria-labelledby': `${allId}-h` },
    h('h3.route__heading', { id: `${allId}-h` }, 'Meilleure heure de départ'),
    h('p.departures__lead', null, departureLead(input, maxWindKn, units, period)),
    h(
      'p.muted.small',
      null,
      `Votre trajet est calculé aux polaires pour un départ à chaque heure pleine des ${period} (${input.goesRound ? 'route par vos étapes, déviée pour contourner la côte' : 'route directe par vos étapes'}). La note sur 100 compte pour ${SPEED_WEIGHT} points la rapidité (par rapport au départ le plus rapide) et pour ${COMFORT_WEIGHT} points le temps passé hors louvoyage. Un départ dont le vent dépasse ${windWords(maxWindKn, units)} ou les rafales ${windWords(maxWindKn * GUST_FACTOR, units)} n’est jamais conseillé.`
    ),
    top.length ? table('Les meilleurs départs, du mieux noté au moins bien noté', top, recMs, units, onChoose) : null,
    h('details.departures__all', null, h('summary', null, `Tous les départs (${results.length}), dans l’ordre`), table('Tous les départs dans l’ordre chronologique', results, recMs, units, onChoose))
  );
}
