/**
 * An ocean crossing as a sailor reads it: how long it may take and the period of arrival, the canals
 * it goes through, until when its wind is forecast, then folded the forecast day by day. No hour of
 * arrival anywhere: past the forecast there is none to give.
 */
import { convert, formatValue, unitLabel, type UnitPrefs } from '../data/units';
import { L, LOCALE } from '../i18n';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { formatNauticalMiles, KM_PER_NM } from './geo';
import type { OceanDay, OceanEstimate, OceanRun, Pace, Period } from './ocean-plan';
import { dayHm, dayMonth, dayOnly } from './route-time';
import { windNumber, windText, windUnit } from './route-wind';
import type { DepartureLimits } from './routing/departures';
import { canalSentence, type OceanPassage } from './routing/ocean-passages';

const DAY = 86_400_000;
const kn1 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const int0 = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

export interface OceanTold {
  departureMs: number;
  totalKm: number;
  estimate: OceanEstimate;
  /** null when the departure is past the forecast. */
  run: OceanRun | null;
  sureUntilMs: number;
  pace: Pace;
  /** The boat of the polar; null at a speed the sailor typed. */
  boat: string | null;
  /** Canals and straits on the way, with the distance to each, km. */
  passages: { passage: OceanPassage; km: number }[];
  limits: DepartureLimits;
  /** Whether the sailor chose them. */
  ownLimits: boolean;
  wavesKnown: boolean;
  units: UnitPrefs;
}

/** « 57 à 82 jours » */
export function durationText(departureMs: number, end: Period): string {
  const [lo, hi] = [Math.max(1, Math.round((end.fromMs - departureMs) / DAY)), Math.max(1, Math.round((end.toMs - departureMs) / DAY))];
  return lo === hi ? L(`environ ${lo} jour${lo > 1 ? 's' : ''}`, `about ${lo} day${lo > 1 ? 's' : ''}`) : L(`${lo} à ${hi} jours`, `${lo} to ${hi} days`);
}

/** « vers le 26 févr. » */
export const aboutText = (p: Period): string => L(`vers le ${dayMonth.format(p.ms)}`, `around ${dayMonth.format(p.ms)}`);

/** « entre le 14 et le 28 févr. »; empty when it is one day. */
export function betweenText(p: Period): string {
  const [a, b] = [dayMonth.format(p.fromMs), dayMonth.format(p.toMs)];
  return a === b ? '' : L(`entre le ${a} et le ${b}`, `between ${a} and ${b}`);
}

const paceText = (p: Pace) => L(`${kn1.format(p.kn)}\u00a0nd de moyenne (entre ${kn1.format(p.lowKn)} et ${kn1.format(p.highKn)})`, `an average of ${kn1.format(p.kn)}\u00a0kn (between ${kn1.format(p.lowKn)} and ${kn1.format(p.highKn)})`);

/** Until when the wind is forecast, and what the rest stands on. */
export function weatherText(t: Pick<OceanTold, 'run' | 'sureUntilMs' | 'pace'>): string {
  const { run, sureUntilMs, pace } = t;
  if (!run) return L(`Départ au-delà de la prévision : durée estimée à ${paceText(pace)}, sans aucune météo.`, `Departure past the forecast: duration estimated at ${paceText(pace)}, without any weather.`);
  const trend = run.endMs > sureUntilMs + DAY / 2 ? L(` (simple tendance après le ${dayMonth.format(sureUntilMs)})`, ` (only a trend after ${dayMonth.format(sureUntilMs)})`) : '';
  if (run.arrived) return L(`Calculé avec le vent prévu${trend}.`, `Worked out with the forecast wind${trend}.`);
  return L(`Vent prévu jusqu’au ${dayMonth.format(run.endMs)}${trend}. Ensuite, plus de prévision : durée estimée à ${paceText(pace)}.`, `Wind forecast until ${dayMonth.format(run.endMs)}${trend}. After that there is no forecast: duration estimated at ${paceText(pace)}.`);
}

/** The first day of the forecast outside the sailor's limits; day or night is no question on a crossing. */
export function overText(t: Pick<OceanTold, 'run' | 'limits' | 'ownLimits' | 'units'>): string | null {
  const { limits, units } = t;
  const waves = (m: number) => formatValue(m, 'waveHeight', units);
  for (const d of t.run?.days ?? []) {
    const why = [
      d.maxWindKn > limits.windMaxKn && L(`vent ${windText(d.maxWindKn, units)}`, `wind ${windText(d.maxWindKn, units)}`),
      d.maxGustKn !== null && d.maxGustKn > limits.gustMaxKn && L(`rafales ${windText(d.maxGustKn, units)}`, `gusts ${windText(d.maxGustKn, units)}`),
      d.maxWaveM !== null && d.maxWaveM > limits.waveMaxM && L(`vagues ${waves(d.maxWaveM)}`, `waves ${waves(d.maxWaveM)}`)
    ].filter((x) => !!x);
    if (why.length) return L(`Hors ${t.ownLimits ? 'de vos limites' : 'des limites par défaut'} dès le ${dayOnly.format(d.startMs)} : ${why.join(', ')}.`, `Outside ${t.ownLimits ? 'your' : 'the default'} limits from ${dayOnly.format(d.startMs)}: ${why.join(', ')}.`);
  }
  return null;
}

const tile = (label: string, value: string, sub?: string, lead = false) => h('div.plan__stat', { class: lead ? 'plan__stat--lead' : undefined }, h('dt', null, label), h('dd', null, value, sub ? h('span.plan__sub', null, sub) : null));

function daysTable(t: OceanTold): HTMLElement {
  const { units } = t;
  const cell = (v: string | null) => h('td', null, v ?? '—');
  const row = (d: OceanDay) => h('tr', null, h('th', { scope: 'row' }, dayOnly.format(d.startMs)), cell(int0.format(d.km / KM_PER_NM)), cell(`${windNumber(d.maxWindKn, units)} / ${d.maxGustKn === null ? '—' : windNumber(d.maxGustKn, units)}`), cell(d.maxWaveM === null ? null : kn1.format(convert(d.maxWaveM, 'waveHeight', units))));
  const days = t.run!.days;
  const sure = days.filter((d) => d.startMs < t.sureUntilMs);
  const trend = days.slice(sure.length);
  return h(
    'div.route__table',
    null,
    h(
      'table.data-table',
      null,
      h('caption.sr-only', null, L('Prévision jour par jour le long de la route', 'Forecast day by day along the route')),
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, L('Jour', 'Day')), h('th', { scope: 'col' }, 'NM'), h('th', { scope: 'col' }, L(`Vent / raf. (${windUnit(units)})`, `Wind / gusts (${windUnit(units)})`)), h('th', { scope: 'col' }, L(`Mer (${unitLabel('waveHeight', units)})`, `Sea (${unitLabel('waveHeight', units)})`)))),
      h('tbody', null, ...sure.map(row)),
      trend.length ? h('tbody.ocean__trend', null, h('tr', null, h('th', { scope: 'rowgroup', colspan: '4' }, L('Tendance seulement', 'Only a trend'))), ...trend.map(row)) : null
    )
  );
}

export function renderOcean(t: OceanTold, notes: Node[] = []): HTMLElement {
  const { end } = t.estimate;
  const over = overText(t);
  const canals = t.passages.filter((p) => p.passage.canal);
  const straits = t.passages.filter((p) => !p.passage.canal);
  const list = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} ${L('puis', 'then')} ${names[names.length - 1]}` : names[0]);
  const waits = t.run && t.run.calmH >= 6 ? L(` Sans vent pour avancer : ${Math.round(t.run.calmH)} h, comptées à l’arrêt.`, ` Without wind to make way: ${Math.round(t.run.calmH)} h, counted as stopped.`) : '';
  return h(
    'div.plan.ocean',
    { 'data-testid': 'route-ocean' },
    h('dl.plan__stats', null, tile(L('Départ', 'Departure'), dayHm.format(t.departureMs), undefined, true), tile(L('Arrivée', 'Arrival'), aboutText(end), betweenText(end) || undefined, true), tile(L('Durée', 'Duration'), durationText(t.departureMs, end), t.boat ?? undefined), tile('Distance', formatNauticalMiles(t.totalKm))),
    ...canals.map(({ passage, km }) => h('p.ocean__canal', null, icon(ICONS.info), h('span', null, canalSentence(passage, aboutText(t.estimate.at(km))), L(' L’attente n’est pas comptée.', ' The wait is not counted.')))),
    straits.length ? h('p.ocean__line', null, L(`Passe par ${list(straits.map((s) => s.passage.name))}.`, `Goes through ${list(straits.map((s) => s.passage.name))}.`)) : null,
    h('p.ocean__line', null, weatherText(t), waits),
    over ? h('p.ocean__line.ocean__over', null, over) : null,
    t.run?.days.length ? h('details.plan__legs', null, h('summary', null, L('Prévision jour par jour', 'Forecast day by day')), daysTable(t), t.wavesKnown ? null : h('p.small', null, L('Vagues non connues.', 'Waves not known.'))) : null,
    notes.length ? h('details.plan__legs', null, h('summary', null, L('Limites du tracé', 'Limits of the track')), ...notes) : null,
    h('p.route__caution', { role: 'note' }, icon(ICONS.info), L('Aide à la préparation, pas une route à suivre : ni courants, ni saisons, ni fonds, ni zones interdites. À vérifier avec cartes, instructions nautiques et météo du large.', 'A planning aid, not a track to follow: no currents, seasons, depths or restricted areas. Check with charts, sailing directions and offshore weather.'))
  );
}
