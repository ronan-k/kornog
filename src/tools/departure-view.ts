/**
 * The departure planner's result: one sentence naming the recommended departure or why there is
 * none, the limits it was judged on, the ten best departures, then every departure in time order.
 * A departure outside the limits is never called recommended. Each calculable row has a « Choisir »
 * button that hands its time back to the route tool.
 */
import { L, LOCALE } from '../i18n';
import { DEFAULT_UNITS, formatValue, type UnitPrefs } from '../data/units';
import { h, icon, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { formatDurationH } from './plan-view';
import { arrivalDoubt, WITHOUT_STREAM } from './arrival';
import { dayHm, hm, sameDay, weekdayHm } from './route-time';
import { windNumber, windText, windUnit, windWords } from './route-wind';
import { inTheDark, nightNote } from './routing/daylight';
import { gateMissed } from './routing/gates';
import { crossingText, streamReserve, streamRule, streamWords } from './routing/passages';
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
  /** What the tide at both ports adds to the departure recommended. */
  portNote?: (r: JudgedOk) => string | null;
  /** « Et si la prévision se trompe ? », under the limits it counts against. */
  futures?: HTMLElement | null;
}

/**
 * What to say of the track the departures are compared on, when « conseillé » could be read as « sûr »:
 * charted dangers near it, dangers that could not be checked, or a coast not known to be cleared.
 * Null when nothing is known against it, which is not a proof either.
 */
export function trackNote(report: { hazards: readonly unknown[]; unread: boolean; outside: boolean } | null, coastAvoided: boolean): string | null {
  const n = report?.hazards.length ?? 0;
  const why: string[] = [];
  if (n > 0) why.push(L(`${n} danger${n > 1 ? 's' : ''} connu${n > 1 ? 's' : ''} à proximité, détaillé${n > 1 ? 's' : ''} sous l’itinéraire`, `${n} known danger${n > 1 ? 's' : ''} nearby, described under the route`));
  if (!report || report.unread || report.outside) why.push(L('les dangers connus n’ont pas pu être contrôlés partout', 'known dangers could not be checked everywhere'));
  if (!coastAvoided) why.push(L('le trait de côte n’a pas pu être contourné ou contrôlé partout', 'the way round the coastline could not be found or checked everywhere'));
  return why.length ? L(`Tracé à vérifier avant de partir : ${why.join(' ; ')}.`, `Check the track before you leave: ${why.join('; ')}.`) : null;
}

const PERIOD = L('5 prochains jours', 'next 5 days');

/** Rows of the best-first table. */
const TOP = 10;

/** Arrival: the time alone on the departure's day, else with the day. */
const arrival = (r: JudgedOk) => (sameDay(r.etaMs, r.departureMs) ? hm : weekdayHm).format(r.etaMs);
const int0 = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

const waves = (m: number, units: UnitPrefs) => formatValue(m, 'waveHeight', units);
/** A number and its unit stay on one line. */
const glue = (s: string) => s.replace(/(\d) (?=(?:nœuds|nd|knots|kn|km\/h|m\/s|mph|Bft|m|ft|h)(?![a-zà-ÿ]))/g, '$1\u00a0');
const capital = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}`;
const calculable = (results: JudgedDeparture[]) => results.filter((r): r is JudgedOk => r.ok);

/** « vent moyen 5 à 12 nd, rafales 17 nd, vagues 0,8 m, de jour uniquement » */
export function limitsText(l: DepartureLimits, units: UnitPrefs): string {
  return glue(L(`vent moyen ${l.windMinKn ? `${windNumber(l.windMinKn, units)} à ` : ''}${windText(l.windMaxKn, units)}, rafales ${windText(l.gustMaxKn, units)}, vagues ${waves(l.waveMaxM, units)}, ${l.daylightOnly ? 'de jour uniquement' : 'nuit acceptée'}`, `mean wind ${l.windMinKn ? `${windNumber(l.windMinKn, units)} to ` : ''}${windText(l.windMaxKn, units)}, gusts ${windText(l.gustMaxKn, units)}, waves ${waves(l.waveMaxM, units)}, ${l.daylightOnly ? 'daylight only' : 'night accepted'}`));
}

const calmWhy = (limits: DepartureLimits, units: UnitPrefs) => L(`moins de ${windText(limits.windMinKn!, units)} sur la plus grande partie du trajet, moteur probable.`, `under ${windText(limits.windMinKn!, units)} most of the way, engine likely.`);

/** A passage inside the limits with too little wind for the sailor: possible, and said so; null when there is wind. */
export function calmText(r: JudgedOk, limits: DepartureLimits, units: UnitPrefs = DEFAULT_UNITS): string | null {
  return r.calm && !r.breaches.length ? glue(L(`Possible, mais trop calme : ${calmWhy(limits, units)}`, `Possible, but too calm: ${calmWhy(limits, units)}`)) : null;
}

/** What each departure meets: mean wind, gusts, waves, what is unknown being said. */
function conditions(r: JudgedOk, units: UnitPrefs): string {
  const gusts = r.maxGustKn === null ? L('rafales inconnues', 'gusts unknown') : L(`rafales jusqu’à ${windWords(r.maxGustKn, units)}${r.gustGaps > 0 ? ' (en partie inconnues)' : ''}`, `gusts up to ${windWords(r.maxGustKn, units)}${r.gustGaps > 0 ? ' (partly unknown)' : ''}`);
  const sea = r.maxWaveM === null ? L('vagues inconnues', 'waves unknown') : L(`vagues jusqu’à ${waves(r.maxWaveM, units)}${r.waveGaps > 0 ? ' (en partie inconnues)' : ''}`, `waves up to ${waves(r.maxWaveM, units)}${r.waveGaps > 0 ? ' (partly unknown)' : ''}`);
  return L(`Vent moyen jusqu’à ${windWords(r.maxWindKn, units)}, ${gusts}, ${sea}.`, `Mean wind up to ${windWords(r.maxWindKn, units)}, ${gusts}, ${sea}.`);
}

const inDoubt = (r: JudgedOk) => arrivalDoubt(r.passages, DEFAULT_UNITS);
const passage = (r: JudgedOk) => {
  const d = inDoubt(r);
  if (d) return L(`${dayHm.format(r.departureMs)} : ${d.short}, courant contraire ${d.where} ; ${formatDurationH(r.durationH)} de mer ${WITHOUT_STREAM}.`, `${dayHm.format(r.departureMs)}: ${d.short}, foul stream ${d.where}; ${formatDurationH(r.durationH)} at sea ${WITHOUT_STREAM}.`);
  return passageAt(r);
};
const passageAt = (r: JudgedOk) => L(`${dayHm.format(r.departureMs)} : arrivée ${dayHm.format(r.etaMs)}, ${formatDurationH(r.durationH)} de mer, ${nightNote(r.light, hm) ?? 'de jour'}.`, `${dayHm.format(r.departureMs)}: arrival ${dayHm.format(r.etaMs)}, ${formatDurationH(r.durationH)} at sea, ${nightNote(r.light, hm) ?? 'in daylight'}.`);

/** The lead sentence: the recommended departure, or that there is none and why. */
export function departureLead(v: DepartureVerdict, limits: DepartureLimits, units: UnitPrefs = DEFAULT_UNITS, period = PERIOD, track: string | null = null): string {
  const ok = calculable(v.results);
  if (!ok.length) return L(`Aucun départ n’est calculable sur les ${period} : voir la raison de chaque départ ci-dessous.`, `No departure can be calculated over the ${period}: see the reason for each departure below.`);
  if (v.recommended) {
    const reserve = streamReserve(v.recommended.passages);
    const calm = v.recommended.calm;
    const tooCalm = calm ? L(` Trop calme : ${calmWhy(limits, units)}`, ` Too calm: ${calmWhy(limits, units)}`) : '';
    return glue(L(`Départ ${calm ? 'possible' : 'conseillé'} ${passage(v.recommended)} ${conditions(v.recommended, units)}${tooCalm}${reserve && ` ${reserve}`}${track ? ` ${track}` : ''}`, `${calm ? 'Possible' : 'Recommended'} departure ${passage(v.recommended)} ${conditions(v.recommended, units)}${tooCalm}${reserve && ` ${reserve}`}${track ? ` ${track}` : ''}`));
  }
  return L(`Aucun départ conseillé sur les ${period}.`, `No departure recommended over the ${period}.`);
}

/** How many departures each limit rules out, the most frequent first. */
export function departureCounts(v: DepartureVerdict, limits: DepartureLimits, units: UnitPrefs = DEFAULT_UNITS): string {
  const ok = calculable(v.results);
  const why: Record<Breach, string> = {
    wind: L(`vent moyen au-dessus de ${windWords(limits.windMaxKn, units)}`, `mean wind above ${windWords(limits.windMaxKn, units)}`),
    gust: L(`rafales au-dessus de ${windWords(limits.gustMaxKn, units)}`, `gusts above ${windWords(limits.gustMaxKn, units)}`),
    wave: L(`vagues au-dessus de ${waves(limits.waveMaxM, units)}`, `waves above ${waves(limits.waveMaxM, units)}`),
    night: L('de nuit', 'at night'),
    stream: L('courant contraire dans un passage', 'foul stream in a narrow passage'),
    crossStream: L('courant de travers trop fort dans un passage', 'cross stream too strong in a narrow passage'),
    windAgainstStream: L('vent contre courant dans un passage', 'wind against stream in a narrow passage'),
    gate: L('mauvaise heure dans un passage à courant', 'wrong hour in a tidal passage'),
    gustUnknown: L('rafales inconnues', 'gusts unknown'),
    waveUnknown: L('vagues inconnues', 'waves unknown')
  };
  const count = (b: Breach) => ok.filter((r) => r.breaches.includes(b)).length;
  const reasons = (Object.keys(why) as Breach[])
    .map((b) => ({ b, n: count(b) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .map(({ b, n }, i) => L(`${why[b]} pour ${n}${i === 0 ? ` départ${n > 1 ? 's' : ''} sur ${ok.length}` : ''}`, `${why[b]} for ${n}${i === 0 ? ` of ${ok.length} departure${ok.length > 1 ? 's' : ''}` : ''}`));
  const failed = v.results.length - ok.length;
  return glue(L(`${capital(reasons.join(', '))}.${failed ? ` ${failed} départ${failed > 1 ? 's' : ''} non calculable${failed > 1 ? 's' : ''}.` : ''}`, `${capital(reasons.join(', '))}.${failed ? ` ${failed} departure${failed > 1 ? 's' : ''} could not be calculated.` : ''}`));
}

/** The departure closest to the limits when none respects them, each excess beside its limit. */
export function leastBadText(r: JudgedOk, limits: DepartureLimits, units: UnitPrefs = DEFAULT_UNITS): string {
  const reasons = breachReasons(r, limits, units);
  const narrows = r.passages.filter((p) => p.against || p.windAgainst || p.across).map((p) => crossingText(p, hm, units));
  return glue([L(`Le moins ${reasons.length ? 'éloigné des limites, mais hors limites' : 'mauvais, mais déconseillé'} : départ ${passage(r)}`, `The ${reasons.length ? 'closest to your limits, but outside them' : 'least bad, but not advised'}: departure ${passage(r)}`), reasons.length ? `${capital(reasons.join(', '))}.` : '', ...narrows].filter(Boolean).join(' '));
}

/**
 * The passage plan judged as the departure planner judges it: what is over the limits, each beside
 * its limit; null when the departure fits. Without it a plan read « fine » while « Tous les départs »
 * marked the same hour « hors limites : vagues » (persona re-test).
 */
export function planLimitsText(r: JudgedOk, limits: DepartureLimits, units: UnitPrefs = DEFAULT_UNITS): string | null {
  if (!r.breaches.length) return null;
  const reasons = breachReasons(r, limits, units);
  // A pass is named among the reasons, and told in full on its own line of the plan
  const named = (r.gates ?? []).filter(gateMissed).map((g) => g.gate.name);
  const narrows = r.passages.filter((p) => (p.against || p.windAgainst || p.across) && !named.includes(p.name)).map((p) => `${BREACH_WORDS[p.against ? 'stream' : p.across ? 'crossStream' : 'windAgainstStream']} (${p.name})`);
  const all = [...reasons, ...new Set(narrows)];
  const over = r.breaches.some((b) => b !== 'gustUnknown' && b !== 'waveUnknown');
  return glue([over ? L('Ce départ sort des limites :', 'This departure is outside the limits:') : L('Ce départ ne peut pas être vérifié contre les limites :', 'This departure cannot be checked against the limits:'), all.length ? `${all.join(', ')}.` : ''].filter(Boolean).join(' '));
}

function breachReasons(r: JudgedOk, limits: DepartureLimits, units: UnitPrefs): string[] {
  const beside = (what: string, value: string, limit: string) => (value === limit ? L(`${what} juste au-dessus de ${limit}`, `${what} just above ${limit}`) : L(`${what} ${value} pour ${limit} acceptés`, `${what} ${value} for a limit of ${limit}`));
  const said: Partial<Record<Breach, () => string>> = {
    wind: () => beside(L('vent moyen', 'mean wind'), windWords(r.maxWindKn, units), windWords(limits.windMaxKn, units)),
    gust: () => beside(L('rafales', 'gusts'), windWords(r.maxGustKn!, units), windWords(limits.gustMaxKn, units)),
    wave: () => beside(L('vagues', 'waves'), waves(r.maxWaveM!, units), waves(limits.waveMaxM, units)),
    // The limit itself: that the passage is in the dark, and from when, is told beside it
    night: () => L('navigation de jour seulement', 'daylight sailing only'),
    gate: () => { const names = [...new Set((r.gates ?? []).filter(gateMissed).map((g) => g.gate.name))].join(', '); return L(`mauvaise heure de passage (${names})`, `wrong hour of passage (${names})`); },
    gustUnknown: () => L('rafales inconnues sur tout ou partie du trajet', 'gusts unknown over all or part of the passage'),
    waveUnknown: () => L('vagues inconnues sur tout ou partie du trajet', 'waves unknown over all or part of the passage')
  };
  return r.breaches.flatMap((b) => said[b]?.() ?? []);
}

/** Each breach in a word or two. */
export const BREACH_WORDS: Record<Breach, string> = { wind: L('vent', 'wind'), gust: L('rafales', 'gusts'), wave: L('vagues', 'waves'), night: L('nuit', 'night'), stream: L('courant contraire', 'foul stream'), crossStream: L('courant de travers trop fort', 'cross stream too strong'), windAgainstStream: L('vent contre courant', 'wind against stream'), gate: L('heure du passage', 'hour of the passage'), gustUnknown: L('rafales inconnues', 'gusts unknown'), waveUnknown: L('vagues inconnues', 'waves unknown') };

function badge(r: JudgedOk, best: boolean): HTMLElement | null {
  if (best && !r.calm) return h('span.departures__badge.departures__badge--best', null, L('Recommandé', 'Recommended'));
  if (!r.breaches.length) return r.calm ? h('span.departures__badge', null, L('trop calme', 'too calm')) : null;
  // Nothing known to be over a limit, but something cannot be checked
  const unknownOnly = r.breaches.every((b) => b.endsWith('Unknown'));
  const overLimit = r.breaches.some((b) => b === 'wind' || b === 'gust' || b === 'wave' || b === 'night');
  return h('span.departures__badge.departures__badge--over', null, L(`${overLimit ? 'hors limites' : unknownOnly ? 'non vérifiable' : 'déconseillé'} : ${r.breaches.map((b) => BREACH_WORDS[b]).join(', ')}`, `${overLimit ? 'outside limits' : unknownOnly ? 'cannot be checked' : 'not advised'}: ${r.breaches.map((b) => BREACH_WORDS[b]).join(', ')}`));
}

const sub = (text: string) => h('span.departures__sub', null, text);

function row(r: JudgedDeparture, recommendedMs: number | null, units: UnitPrefs, onChoose: (ms: number) => void, track: string | null = null): HTMLElement {
  const when = dayHm.format(r.departureMs);
  if (!r.ok) {
    return h('tr.departures__row.departures__row--fail', null, h('th', { scope: 'row' }, when), h('td.departures__reason', { colspan: '2' }, L(`Non calculable : ${r.reason}`, `Cannot be calculated: ${r.reason}`)));
  }
  const best = r.departureMs === recommendedMs;
  const beating = Math.round(r.beatingShare * 100);
  return h(
    'tr',
    { class: `departures__row${best ? ' departures__row--best' : ''}${r.breaches.length ? ' departures__row--over' : ''}` },
    h('th', { scope: 'row' }, when, badge(r, best), best && track ? sub(L('tracé à vérifier', 'check the track')) : null, h('button.btn.departures__choose', { type: 'button', 'aria-label': L(`Choisir le départ ${when}`, `Choose the departure ${when}`), onclick: () => onChoose(r.departureMs) }, L('Choisir', 'Choose'))),
    h(
      'td',
      null,
      formatDurationH(r.durationH),
      ...(inDoubt(r) ? [sub(WITHOUT_STREAM), sub(inDoubt(r)!.short)] : [sub(L(`arr. ${arrival(r)}`, `arr. ${arrival(r)}`))]),
      inTheDark(r.light) ? sub(nightNote(r.light, hm)!) : null,
      ...r.passages.map((p) => sub(L(`${p.name} ${hm.format(p.fromMs)} : ${streamWords(p.stream, units)}`, `${p.name} ${hm.format(p.fromMs)}: ${streamWords(p.stream, units)}`))),
      beating > 0 ? sub(L(`${int0.format(beating)} % à louvoyer`, `${int0.format(beating)}% tacking`)) : null,
      r.motorH > 0.05 ? sub(L(`moteur ${formatDurationH(r.motorH)}`, `engine ${formatDurationH(r.motorH)}`)) : null
    ),
    h(
      'td',
      null,
      `${windNumber(r.maxWindKn, units)} / ${r.maxGustKn === null ? `— ${windUnit(units)}` : windText(r.maxGustKn, units)}`,
      r.gustGaps > 0 && r.maxGustKn !== null ? sub(L('rafales en partie inconnues', 'gusts partly unknown')) : null,
      sub(r.maxWaveM === null ? L('vagues inconnues', 'waves unknown') : L(`vagues ${waves(r.maxWaveM, units)}`, `waves ${waves(r.maxWaveM, units)}`)),
      r.waveGaps > 0 && r.maxWaveM !== null ? sub(L('en partie inconnues', 'partly unknown')) : null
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
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, L('Départ', 'Departure')), h('th', { scope: 'col' }, L('Durée, arrivée', 'Duration, arrival')), h('th', { scope: 'col', title: L('Vent moyen le plus fort / rafale la plus forte sur le trajet, et vagues les plus hautes', 'Strongest mean wind / strongest gust along the way, and highest waves') }, L('Vent / rafales, vagues', 'Wind / gusts, waves')))),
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
    h('h3.route__heading', { id: `${allId}-h` }, L('Meilleure heure de départ', 'Best time to leave')),
    h('p.departures__lead', { class: recommended ? undefined : 'departures__lead--none' }, recommended ? null : icon(ICONS.alert), h('span', null, departureLead(input, limits, units, period, track))),
    recommended && input.portNote?.(recommended) ? h('p.departures__least', null, input.portNote(recommended)) : null,
    recommended?.passages.length ? h('ul.departures__passages', null, ...recommended.passages.map((p) => h('li', null, crossingText(p, hm, units)))) : null,
    leastBad ? h('p.departures__least', null, leastBadText(leastBad, limits, units)) : null,
    // Without a least bad one, they are the only reason given
    recommended || !calculable(results).length ? null : h('details.departures__counts', { open: !leastBad }, h('summary', null, leastBad ? L('Pourquoi les autres non plus', 'Why not the others either') : L('Pourquoi', 'Why')), h('p', null, departureCounts(input, limits, units))),
    input.wavesKnown ? null : h('p.departures__least', null, L('La prévision de vagues n’a pas pu être obtenue : aucun départ ne peut être conseillé sans elle. Relancez la comparaison dans un moment.', 'The wave forecast could not be loaded: no departure can be recommended without it. Run the comparison again in a moment.')),
    h(
      'div.departures__limits',
      null,
      h('p', null, L(`${limitsChosen ? 'Vos limites' : 'Limites par défaut, pour un équipage habitué'} : ${limitsText(limits, units)}.${limitsChosen ? '' : ' Réglez les vôtres avant de vous y fier.'}`, `${limitsChosen ? 'Your limits' : 'Default limits, for an experienced crew'}: ${limitsText(limits, units)}.${limitsChosen ? '' : ' Set your own before you rely on them.'}`)),
      h('button.btn', { type: 'button', onclick: input.onEditLimits }, L('Modifier les limites', 'Change the limits'))
    ),
    top.length ? (input.futures ?? null) : null,
    top.length ? table(recommended ? L('Les départs dans vos limites d’abord, du plus court au plus long', 'Departures within your limits first, from shortest to longest') : L('Les départs les moins éloignés de vos limites', 'Departures closest to your limits'), top, recMs, units, onChoose, track) : null,
    h(
      'p.muted.small',
      null,
      L(`Trajet calculé aux polaires pour un départ à chaque heure pleine des ${period} (${input.goesRound ? 'route par vos étapes, déviée pour contourner la côte' : 'route directe par vos étapes'}). Les départs dans les limites passent d’abord, du plus court au plus long. Une valeur inconnue ne compte jamais comme bonne. La pluie et la visibilité ne sont pas prises en compte. Le courant de la prévision marine entre dans la durée quand il est disponible.${calculable(results).some((r) => r.passages.length) ? ` ${streamRule(units)}` : ''}`, `Passage calculated from the polars for a departure at every full hour of the ${period} (${input.goesRound ? 'route through your waypoints, taken round the coast' : 'direct route through your waypoints'}). Departures within the limits come first, from shortest to longest. An unknown value never counts as good. Rain and visibility are not taken into account. The current of the marine forecast is counted in the duration when there is one.${calculable(results).some((r) => r.passages.length) ? ` ${streamRule(units)}` : ''}`)
    ),
    h('details.departures__all', null, h('summary', null, L(`Tous les départs (${results.length}), dans l’ordre`, `All departures (${results.length}), in time order`)), table(L('Tous les départs dans l’ordre chronologique', 'All departures in time order'), results, recMs, units, onChoose, track))
  );
}
