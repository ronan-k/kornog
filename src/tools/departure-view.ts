/**
 * The departure planner's result: one sentence naming the recommended departure or why there is
 * none, the limits it was judged on, the ten best departures, then every departure in time order.
 * A departure outside the limits is never called recommended. Each calculable row has a « Choisir »
 * button that hands its time back to the route tool.
 */
import { DEFAULT_UNITS, formatValue, type UnitPrefs } from '../data/units';
import { h, icon, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { formatDurationH } from './plan-view';
import { windNumber, windText, windUnit, windWords } from './route-wind';
import { inTheDark, nightNote } from './routing/daylight';
import { crossingText, streamRule, streamWords } from './routing/passages';
import { byPreference, type Breach, type DepartureLimits, type DepartureVerdict, type JudgedDeparture, type JudgedOk } from './routing/departures';

export interface DepartureViewInput extends DepartureVerdict {
  limits: DepartureLimits;
  /** False while the limits are only the default ones. */
  limitsChosen: boolean;
  /** False when no wave forecast could be had at all. */
  wavesKnown: boolean;
  /** The user's units, for the winds and the waves. */
  units?: UnitPrefs;
  /** The days compared, after « les » or « des ». */
  period?: string;
  onChoose: (departureMs: number) => void;
  onEditLimits: () => void;
  /** True when the route compared goes round the coast rather than straight between the user's points. */
  goesRound?: boolean;
  /** What is known against the track itself (see `trackNote`): a departure is never advised without it. */
  trackNote?: string | null;
}

/**
 * What to say of the track the departures are compared on, when « conseillé » could be read as « sûr »:
 * charted dangers near it, dangers that could not be checked, or a coast not known to be cleared.
 * Null when nothing is known against it, which is not a proof either.
 */
export function trackNote(report: { hazards: readonly unknown[]; unread: boolean; outside: boolean } | null, coastAvoided: boolean): string | null {
  const n = report?.hazards.length ?? 0;
  const why: string[] = [];
  if (n > 0) why.push(`${n} danger${n > 1 ? 's' : ''} connu${n > 1 ? 's' : ''} à proximité, détaillé${n > 1 ? 's' : ''} sous l’itinéraire`);
  if (!report || report.unread || report.outside) why.push('les dangers connus n’ont pas pu être contrôlés partout');
  if (!coastAvoided) why.push('le trait de côte n’a pas pu être contourné ou contrôlé partout');
  return why.length ? `Tracé à vérifier avant de partir : ${why.join(' ; ')}.` : null;
}

const PERIOD = '5 prochains jours';

/** Rows of the best-first table. */
const TOP = 10;

const dayHm = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const hm = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const dayShortHm = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
/** Arrival: the time alone on the departure's day, else with the day. */
const arrival = (r: JudgedOk) => (new Date(r.etaMs).toDateString() === new Date(r.departureMs).toDateString() ? hm : dayShortHm).format(r.etaMs);
const int0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });

const waves = (m: number, units: UnitPrefs) => formatValue(m, 'waveHeight', units);
/** A number and its unit stay on one line. */
const glue = (s: string) => s.replace(/(\d) (?=(?:nœuds|nd|km\/h|m\/s|mph|Bft|m|ft|h)(?![a-zà-ÿ]))/g, '$1\u00a0');
const capital = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}`;
const calculable = (results: JudgedDeparture[]) => results.filter((r): r is JudgedOk => r.ok);

/** « vent moyen 12 nd, rafales 17 nd, vagues 0,8 m, de jour uniquement » */
export function limitsText(l: DepartureLimits, units: UnitPrefs): string {
  return glue(`vent moyen ${windText(l.windMaxKn, units)}, rafales ${windText(l.gustMaxKn, units)}, vagues ${waves(l.waveMaxM, units)}, ${l.daylightOnly ? 'de jour uniquement' : 'nuit acceptée'}`);
}

/** What each departure meets: mean wind, gusts, waves, what is unknown being said. */
function conditions(r: JudgedOk, units: UnitPrefs): string {
  const gusts = r.maxGustKn === null ? 'rafales inconnues' : `rafales jusqu’à ${windWords(r.maxGustKn, units)}${r.gustGaps > 0 ? ' (en partie inconnues)' : ''}`;
  const sea = r.maxWaveM === null ? 'vagues inconnues' : `vagues jusqu’à ${waves(r.maxWaveM, units)}${r.waveGaps > 0 ? ' (en partie inconnues)' : ''}`;
  return `Vent moyen jusqu’à ${windWords(r.maxWindKn, units)}, ${gusts}, ${sea}.`;
}

const passage = (r: JudgedOk) => `${dayHm.format(r.departureMs)} : arrivée ${dayHm.format(r.etaMs)}, ${formatDurationH(r.durationH)} de mer, ${nightNote(r.light, hm) ?? 'de jour'}.`;

/** The lead sentence: the recommended departure, or that there is none and why. */
export function departureLead(v: DepartureVerdict, limits: DepartureLimits, units: UnitPrefs = DEFAULT_UNITS, period = PERIOD, track: string | null = null): string {
  const ok = calculable(v.results);
  if (!ok.length) return `Aucun départ n’est calculable sur les ${period} : voir la raison de chaque départ ci-dessous.`;
  if (v.recommended) {
    const unknown = v.recommended.passages.filter((p) => !p.stream).map((p) => p.name);
    return glue(`Départ conseillé ${passage(v.recommended)} ${conditions(v.recommended, units)}${unknown.length ? ` Sous réserve du courant, non connu de Kornog : ${unknown.join(', ')}.` : ''}${track ? ` ${track}` : ''}`);
  }
  const why: Record<Breach, string> = {
    wind: `vent moyen au-dessus de ${windWords(limits.windMaxKn, units)}`,
    gust: `rafales au-dessus de ${windWords(limits.gustMaxKn, units)}`,
    wave: `vagues au-dessus de ${waves(limits.waveMaxM, units)}`,
    night: 'de nuit',
    stream: 'courant contraire dans un passage',
    crossStream: 'courant de travers trop fort dans un passage',
    windAgainstStream: 'vent contre courant dans un passage',
    gustUnknown: 'rafales inconnues',
    waveUnknown: 'vagues inconnues'
  };
  const count = (b: Breach) => ok.filter((r) => r.breaches.includes(b)).length;
  const reasons = (Object.keys(why) as Breach[])
    .map((b) => ({ b, n: count(b) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .map(({ b, n }, i) => `${why[b]} pour ${n}${i === 0 ? ` départ${n > 1 ? 's' : ''} sur ${ok.length}` : ''}`);
  const failed = v.results.length - ok.length;
  return glue(`Aucun départ conseillé sur les ${period}. ${capital(reasons.join(', '))}.${failed ? ` ${failed} départ${failed > 1 ? 's' : ''} non calculable${failed > 1 ? 's' : ''}.` : ''}`);
}

/** The departure closest to the limits when none respects them, each excess beside its limit. */
export function leastBadText(r: JudgedOk, limits: DepartureLimits, units: UnitPrefs = DEFAULT_UNITS): string {
  const beside = (what: string, value: string, limit: string) => (value === limit ? `${what} juste au-dessus de ${limit}` : `${what} ${value} pour ${limit} acceptés`);
  const said: Partial<Record<Breach, () => string>> = {
    wind: () => beside('vent moyen', windWords(r.maxWindKn, units), windWords(limits.windMaxKn, units)),
    gust: () => beside('rafales', windWords(r.maxGustKn!, units), windWords(limits.gustMaxKn, units)),
    wave: () => beside('vagues', waves(r.maxWaveM!, units), waves(limits.waveMaxM, units)),
    night: () => 'de nuit alors que vous naviguez de jour uniquement',
    gustUnknown: () => 'rafales inconnues sur tout ou partie du trajet',
    waveUnknown: () => 'vagues inconnues sur tout ou partie du trajet'
  };
  const reasons = r.breaches.flatMap((b) => said[b]?.() ?? []);
  const narrows = r.passages.filter((p) => p.against || p.windAgainst || p.across).map((p) => crossingText(p, hm, units));
  return glue([`Le moins ${reasons.length ? 'éloigné des limites, mais hors limites' : 'mauvais, mais déconseillé'} : départ ${passage(r)}`, reasons.length ? `${capital(reasons.join(', '))}.` : '', ...narrows].filter(Boolean).join(' '));
}

const SHORT: Record<Breach, string> = { wind: 'vent', gust: 'rafales', wave: 'vagues', night: 'nuit', stream: 'courant contraire', crossStream: 'courant de travers trop fort', windAgainstStream: 'vent contre courant', gustUnknown: 'rafales inconnues', waveUnknown: 'vagues inconnues' };

function badge(r: JudgedOk, best: boolean): HTMLElement | null {
  if (best) return h('span.departures__badge.departures__badge--best', null, 'Recommandé');
  if (!r.breaches.length) return null;
  // Nothing known to be over a limit, but something cannot be checked
  const unknownOnly = r.breaches.every((b) => b.endsWith('Unknown'));
  const overLimit = r.breaches.some((b) => b === 'wind' || b === 'gust' || b === 'wave' || b === 'night');
  return h('span.departures__badge.departures__badge--over', null, `${overLimit ? 'hors limites' : unknownOnly ? 'non vérifiable' : 'déconseillé'} : ${r.breaches.map((b) => SHORT[b]).join(', ')}`);
}

const sub = (text: string) => h('span.departures__sub', null, text);

function row(r: JudgedDeparture, recommendedMs: number | null, units: UnitPrefs, onChoose: (ms: number) => void, track: string | null = null): HTMLElement {
  const when = dayHm.format(r.departureMs);
  if (!r.ok) {
    return h('tr.departures__row.departures__row--fail', null, h('th', { scope: 'row' }, when), h('td.departures__reason', { colspan: '2' }, `Non calculable : ${r.reason}`));
  }
  const best = r.departureMs === recommendedMs;
  const beating = Math.round(r.beatingShare * 100);
  return h(
    'tr',
    { class: `departures__row${best ? ' departures__row--best' : ''}${r.breaches.length ? ' departures__row--over' : ''}` },
    h('th', { scope: 'row' }, when, badge(r, best), best && track ? sub('tracé à vérifier') : null, h('button.btn.departures__choose', { type: 'button', 'aria-label': `Choisir le départ ${when}`, onclick: () => onChoose(r.departureMs) }, 'Choisir')),
    h(
      'td',
      null,
      formatDurationH(r.durationH),
      sub(`arr. ${arrival(r)}`),
      inTheDark(r.light) ? sub(nightNote(r.light, hm)!) : null,
      ...r.passages.map((p) => sub(`${p.name} ${hm.format(p.fromMs)} : ${streamWords(p.stream, units)}`)),
      beating > 0 ? sub(`${int0.format(beating)} % à louvoyer`) : null,
      r.motorH > 0.05 ? sub(`moteur ${formatDurationH(r.motorH)}`) : null
    ),
    h(
      'td',
      null,
      `${windNumber(r.maxWindKn, units)} / ${r.maxGustKn === null ? `— ${windUnit(units)}` : windText(r.maxGustKn, units)}`,
      r.gustGaps > 0 && r.maxGustKn !== null ? sub('rafales en partie inconnues') : null,
      sub(r.maxWaveM === null ? 'vagues inconnues' : `vagues ${waves(r.maxWaveM, units)}`),
      r.waveGaps > 0 && r.maxWaveM !== null ? sub('en partie inconnues') : null
    )
  );
}

function table(caption: string, rows: JudgedDeparture[], recommendedMs: number | null, units: UnitPrefs, onChoose: (ms: number) => void, track: string | null = null): HTMLElement {
  return h(
    'div.plan__scroll.departures__scroll',
    null,
    h(
      'table.plan__table.departures__table',
      null,
      h('caption.sr-only', null, caption),
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Départ'), h('th', { scope: 'col' }, 'Durée, arrivée'), h('th', { scope: 'col', title: 'Vent moyen le plus fort / rafale la plus forte sur le trajet, et vagues les plus hautes' }, 'Vent / rafales, vagues'))),
      h('tbody', null, ...rows.map((r) => row(r, recommendedMs, units, onChoose, track)))
    )
  );
}

export function renderDepartures(input: DepartureViewInput): HTMLElement {
  const { results, recommended, leastBad, limits, limitsChosen, onChoose } = input;
  const units = input.units ?? DEFAULT_UNITS;
  const period = input.period ?? PERIOD;
  const recMs = recommended?.departureMs ?? null;
  const track = input.trackNote ?? null;
  const top = calculable(results).sort(byPreference).slice(0, TOP);
  const allId = uid('departures-all');
  return h(
    'section.plan.departures',
    { 'aria-labelledby': `${allId}-h` },
    h('h3.route__heading', { id: `${allId}-h` }, 'Meilleure heure de départ'),
    h('p.departures__lead', { class: recommended ? undefined : 'departures__lead--none' }, recommended ? null : icon(ICONS.alert), h('span', null, departureLead(input, limits, units, period, track))),
    recommended?.passages.length ? h('ul.departures__passages', null, ...recommended.passages.map((p) => h('li', null, crossingText(p, hm, units)))) : null,
    leastBad ? h('p.departures__least', null, leastBadText(leastBad, limits, units)) : null,
    input.wavesKnown ? null : h('p.departures__least', null, 'La prévision de vagues n’a pas pu être obtenue : aucun départ ne peut être conseillé sans elle. Relancez la comparaison dans un moment.'),
    h(
      'div.departures__limits',
      null,
      h('p', null, `${limitsChosen ? 'Vos limites' : 'Limites par défaut, pour un équipage habitué'} : ${limitsText(limits, units)}.${limitsChosen ? '' : ' Réglez les vôtres avant de vous y fier.'}`),
      h('button.btn', { type: 'button', onclick: input.onEditLimits }, 'Modifier les limites')
    ),
    top.length ? table(recommended ? 'Les départs dans vos limites d’abord, du plus court au plus long' : 'Les départs les moins éloignés de vos limites', top, recMs, units, onChoose, track) : null,
    h(
      'p.muted.small',
      null,
      `Trajet calculé aux polaires pour un départ à chaque heure pleine des ${period} (${input.goesRound ? 'route par vos étapes, déviée pour contourner la côte' : 'route directe par vos étapes'}). Les départs dans les limites passent d’abord, du plus court au plus long. Une valeur inconnue ne compte jamais comme bonne. La pluie et la visibilité ne sont pas prises en compte. ${calculable(results).some((r) => r.passages.length) ? streamRule(units) : 'Le courant n’entre pas dans la durée.'}`
    ),
    h('details.departures__all', null, h('summary', null, `Tous les départs (${results.length}), dans l’ordre`), table('Tous les départs dans l’ordre chronologique', results, recMs, units, onChoose, track))
  );
}
