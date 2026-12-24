/**
 * The passage plan as a sailor reads it: first what decides (the hours with their tide, the passes,
 * the warnings), then, folded, one row per leg, the small turns joined as on the sheet (passage time,
 * true heading, distance, wind and gusts, wind angle with tack, point of sail, polar speed, flags)
 * with units in the header, and the list of assumptions behind it. On a narrow panel the
 * secondary columns fold into a detail line under the row.
 */
import { L, LOCALE } from '../i18n';
import { POINT_OF_SAIL_LABEL, type PointOfSail } from '../panels/sailing';
import { DEFAULT_UNITS, formatValue, type UnitPrefs } from '../data/units';
import { h, icon, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import type { DepartureOk } from './routing/departures';
import { KM_PER_MILE, KM_PER_NM } from './geo';
import { lightInDoubt, WITHOUT_STREAM, type ArrivalDoubt } from './arrival';
import { boardLegs, JOINED_NOTE } from './board-data';
import { arrivalLocal, dayHm, dayOnly, hm } from './route-time';
import { windNumber, windText, windUnit } from './route-wind';
import { isDark, inTheDark, legNodes, lightSentence, passageLight } from './routing/daylight';
import { SIDE_LABEL, type PlanLeg, type PlanSummary } from './routing/plan';

/** Something to know before leaving, shown at the head of the plan. */
export interface PlanWarning {
  text: string;
  danger?: boolean;
  /** Where the figures come from or what they leave out: folded with the limits of the calculation. */
  note?: boolean;
}

export interface PlanViewInput {
  legs: PlanLeg[];
  summary: PlanSummary;
  /** `key` marks a row that can be filled in later (data-key on its line). */
  assumptions: { label: string; value: string; key?: string }[];
  distUnit: 'NM' | 'km' | 'mi';
  /** The user's units: winds follow them, boat speeds stay in knots. */
  units?: UnitPrefs;
  /** The boat the times are for. */
  boat?: string;
  /** Whether the passage spans several days (then the day is shown). */
  multiDay: boolean;
  /** What else limits the calculation, in the closing fold. */
  notes?: Node[];
  /** Judged against the sailor's limits, shown first. */
  verdict?: Node | null;
  /** Getting in or out of the ports, where the tide has something to say. */
  access?: HTMLElement[];
  /** Set when a contrary stream takes the hour of arrival away. */
  doubt?: ArrivalDoubt | null;
  /** The tide at both ends, under their hours. */
  tides?: { departure: string | null; arrival: string | null };
  /** The passes ruled by the stream, right under the verdict. */
  gates?: Node | null;
  /** What the departure planner knows of this passage: the sea, the tacking, the engine. */
  conditions?: DepartureOk | null;
  /** The name of a point of the table (« 2 »), when the user's point has one. */
  placeOf?: (label: string) => string | undefined;
  /** Streams in the narrows, dangers near the route: in the order given. */
  warnings?: PlanWarning[];
  /** Called with a leg when its row is chosen, with null when it is chosen again. */
  onSelect: (leg: PlanLeg | null) => void;
}

const kn1 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const int0 = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

export function formatDurationH(hours: number): string {
  const totalMin = Math.round(hours * 60);
  const d = Math.floor(totalMin / 1440);
  const hh = Math.floor((totalMin % 1440) / 60);
  const mm = totalMin % 60;
  if (d > 0) return L(`${d} j ${hh} h`, `${d} d ${hh} h`);
  if (hh > 0) return L(`${hh} h ${String(mm).padStart(2, '0')}`, mm ? `${hh} h ${mm} min` : `${hh} h`);
  return `${mm} min`;
}

const SAIL_ORDER: PointOfSail[] = ['debout', 'pres', 'travers', 'largue', 'arriere'];

function distNumber(km: number, unit: PlanViewInput['distUnit']): string {
  const v = km / (unit === 'NM' ? KM_PER_NM : unit === 'mi' ? KM_PER_MILE : 1);
  return new Intl.NumberFormat(LOCALE, { minimumFractionDigits: v < 10 ? 2 : 1, maximumFractionDigits: v < 10 ? 2 : 1 }).format(v);
}

const ENGINE = L('moteur', 'engine');

/** The flags of a leg in words: tacking, gybing, engine. */
export function legFlags(l: PlanLeg): string[] {
  const out: string[] = [];
  if (l.mode === 'tack' || l.maneuvers.tacks > 0) out.push(l.maneuvers.tacks > 1 ? L(`louvoyage (${l.maneuvers.tacks} virements)`, `tacking (${l.maneuvers.tacks} tacks)`) : l.mode === 'tack' ? L('louvoyage', 'tacking') : L('virement', 'tack'));
  if (l.mode === 'gybe' || l.maneuvers.gybes > 0) out.push(l.maneuvers.gybes > 1 ? L(`empannages (${l.maneuvers.gybes})`, `gybes (${l.maneuvers.gybes})`) : L('empannage', 'gybe'));
  if (l.motor) out.push(ENGINE);
  return out;
}

const statTile = (label: string, value: string, sub?: string, lead = false) => h('div.plan__stat', { class: lead ? 'plan__stat--lead' : undefined }, h('dt', null, label), h('dd', null, value, sub ? h('span.plan__sub', null, sub) : null));

/** Day or night, with the sun's times there: a passage that ends after sunset must say so. */
function lightNode(legs: PlanLeg[], s: PlanSummary, doubt?: ArrivalDoubt | null): HTMLElement | null {
  if (!legs.length) return null;
  const light = passageLight(legNodes(legs));
  const unsure = lightInDoubt(light, doubt);
  if (unsure) return h('p.plan__light', null, unsure);
  const late = !doubt && !light.arrivalDark && s.marginPct > 0 && isDark(legs[legs.length - 1].to, s.etaMarginMs);
  const night = inTheDark(light) || late;
  return h('p.plan__light', { class: night ? 'plan__light--night' : undefined }, `${lightSentence(light, hm)}${late ? L(' Avec la marge, l’arrivée se ferait de nuit.', ' With the margin, you would arrive at night.') : ''}`);
}

export function renderPlan(input: PlanViewInput): HTMLElement {
  const { legs, summary: s, distUnit } = input;
  const units = input.units ?? DEFAULT_UNITS;
  const c = input.conditions;
  const doubt = input.doubt ?? null;
  /** No hour once a contrary stream has made them all doubtful. */
  const at = (ms: number, text: string) => (doubt && ms > doubt.fromMs ? '—' : text);

  const rows = boardLegs(legs);

  /* Header */
  const lead = h(
    'dl.plan__stats',
    null,
    statTile(L('Départ', 'Departure'), dayHm.format(s.departureMs), input.tides?.departure ?? undefined, true),
    doubt ? statTile(L('Arrivée', 'Arrival'), doubt.blocked ? L('impossible à cette heure', 'not possible at that time') : L('non fiable', 'not reliable'), doubt.told ? undefined : L(`courant contraire ${doubt.where}`, `foul stream ${doubt.where}`), true) : statTile(L('Arrivée (ETA)', 'Arrival (ETA)'), dayHm.format(s.etaMs), [arrivalLocal(s.etaMs), input.tides?.arrival].filter(Boolean).join(' · ') || undefined, true),
    s.marginPct > 0 && !doubt ? statTile(L(`Arrivée avec marge de ${int0.format(s.marginPct)} %`, `Arrival with ${int0.format(s.marginPct)}% margin`), dayHm.format(s.etaMarginMs)) : null
  );
  const brief = [
    `${formatDurationH(s.durationH)}${doubt ? ` ${WITHOUT_STREAM}` : ''}`,
    `${distNumber(s.distKm, distUnit)} ${distUnit}`,
    L(`vent jusqu’à ${windText(s.maxTwsKn, units)}`, `wind up to ${windText(s.maxTwsKn, units)}`),
    s.maxGustKn !== null && L(`rafales ${windText(s.maxGustKn, units)}`, `gusts ${windText(s.maxGustKn, units)}`),
    c && (c.maxWaveM === null ? L('mer inconnue', 'sea unknown') : L(`vagues jusqu’à ${formatValue(c.maxWaveM, 'waveHeight', units)}${c.waveGaps > 0 ? ' (en partie inconnues)' : ''}`, `waves up to ${formatValue(c.maxWaveM, 'waveHeight', units)}${c.waveGaps > 0 ? ' (partly unknown)' : ''}`))
  ].filter((x) => !!x).join(' · ');
  const stats = h(
    'dl.plan__stats',
    null,
    statTile(L('Durée', 'Duration'), formatDurationH(s.durationH), [doubt ? WITHOUT_STREAM : '', input.boat ?? ''].filter(Boolean).join(' · ') || undefined),
    statTile(L('Distance', 'Distance'), `${distNumber(s.distKm, distUnit)} ${distUnit}`),
    statTile(L('Vitesse moyenne', 'Average speed'), L(`${kn1.format(s.avgKn)} nd`, `${kn1.format(s.avgKn)} kn`)),
    statTile(s.maxGustKn !== null ? L('Vent / rafales max', 'Max wind / gusts') : L('Vent max', 'Max wind'), s.maxGustKn !== null ? `${windNumber(s.maxTwsKn, units)} / ${windText(s.maxGustKn, units)}` : windText(s.maxTwsKn, units)),
    c ? statTile(L('Mer', 'Sea'), c.maxWaveM === null ? L('inconnue', 'unknown') : L(`jusqu’à ${formatValue(c.maxWaveM, 'waveHeight', units)}`, `up to ${formatValue(c.maxWaveM, 'waveHeight', units)}`), c.maxWaveM !== null && c.waveGaps > 0 ? L('en partie inconnue', 'partly unknown') : undefined) : null,
    c ? statTile(L('À louvoyer', 'Tacking'), L(`${int0.format(c.beatingShare * 100)} % du temps`, `${int0.format(c.beatingShare * 100)}% of the time`)) : null,
    c ? statTile(L('Au moteur', 'Under engine'), c.motorH > 0.05 && s.durationH > 0 ? L(`${int0.format((100 * c.motorH) / s.durationH)} % du temps`, `${int0.format((100 * c.motorH) / s.durationH)}% of the time`) : L('non', 'no'), c.motorH > 0.05 ? formatDurationH(c.motorH) : undefined) : null,
    s.worst ? statTile(L('Tronçon le plus dur', 'Hardest leg'), `→${rows.find((l) => l.index >= s.worst!.index)?.toName ?? s.worst.index + 2}`, `${s.worst.gust ? L('rafales ', 'gusts ') : ''}${windText(s.worst.windKn, units)}, ${POINT_OF_SAIL_LABEL[s.worst.pointOfSail]}`) : null
  );

  const shares = SAIL_ORDER.map((pos) => s.shares.find((x) => x.pos === pos)).filter((x): x is NonNullable<typeof x> => !!x);
  const bar = h(
    'div.plan__bar',
    { role: 'img', 'aria-label': L(`Répartition des allures : ${shares.map((x) => `${x.pct} % ${POINT_OF_SAIL_LABEL[x.pos]}`).join(', ')}`, `Share of each point of sail: ${shares.map((x) => `${x.pct}% ${POINT_OF_SAIL_LABEL[x.pos]}`).join(', ')}`) },
    ...shares.map((x) => h('span', { class: `plan__seg plan__seg--${SAIL_ORDER.indexOf(x.pos) + 1}`, style: { flexGrow: String(x.pct) } }))
  );
  const legend = h('ul.plan__legend', null, ...shares.map((x) => h('li', null, h('span', { class: `plan__swatch plan__seg--${SAIL_ORDER.indexOf(x.pos) + 1}`, 'aria-hidden': 'true' }), L(`${x.pct} % ${POINT_OF_SAIL_LABEL[x.pos]}`, `${x.pct}% ${POINT_OF_SAIL_LABEL[x.pos]}`))));

  const facts: string[] = [];
  if (s.tacks + s.gybes > 0) facts.push(L(`${s.tacks} virement${s.tacks > 1 ? 's' : ''}, ${s.gybes} empannage${s.gybes > 1 ? 's' : ''}, ${Math.max(1, Math.round(s.lostS / 60))} min perdues`, `${s.tacks} tack${s.tacks === 1 ? '' : 's'}, ${s.gybes} gybe${s.gybes === 1 ? '' : 's'}, ${Math.max(1, Math.round(s.lostS / 60))} min lost`));
  if (s.motorH > 0) facts.push(L(`${formatDurationH(s.motorH)} au moteur`, `${formatDurationH(s.motorH)} under engine`));

  /* Legs */
  const tableId = uid('plan-table');
  let selected: { btn: HTMLElement; row: HTMLElement } | null = null;
  const select = (leg: PlanLeg, btn: HTMLElement, row: HTMLElement) => {
    const was = selected?.btn === btn;
    if (selected) {
      selected.btn.setAttribute('aria-pressed', 'false');
      selected.row.removeAttribute('data-selected');
    }
    selected = null;
    if (was) return input.onSelect(null);
    btn.setAttribute('aria-pressed', 'true');
    row.setAttribute('data-selected', '');
    selected = { btn, row };
    input.onSelect(leg);
  };

  const bodies = rows.map((l, i) => {
    const flags = legFlags(l);
    const detailId = uid('plan-detail');
    const goBtn = h('button.plan__go', { type: 'button', 'aria-pressed': 'false', 'aria-label': L(`Tronçon ${i + 1}, arrivée au point ${l.toName ?? l.index + 2} : afficher sur la carte et à l’heure de passage`, `Leg ${i + 1}, arrival at waypoint ${l.toName ?? l.index + 2}: show on the map at the time you pass`), title: L('Afficher ce tronçon sur la carte et à son heure de passage', 'Show this leg on the map at the time you pass') }, `→${l.toName ?? l.index + 2}`);
    const more = h('button.plan__more', { type: 'button', 'aria-expanded': 'false', 'aria-controls': detailId, 'aria-label': L(`Détails du tronçon ${i + 1}`, `Details of leg ${i + 1}`) }, '+');
    const row = h(
      'tr.plan__row',
      null,
      h('th', { scope: 'row' }, goBtn, input.placeOf?.(l.toName ?? String(l.index + 2)) ? h('span.plan__place', null, input.placeOf(l.toName ?? String(l.index + 2))) : null),
      h('td.plan__time', null, ...(input.multiDay ? [h('span.plan__day', null, at(l.endMs, dayOnly.format(l.endMs))), at(l.endMs, hm.format(l.endMs))] : [at(l.endMs, hm.format(l.endMs))])),
      h('td', null, `${int0.format(l.headingDeg)}`),
      h('td', null, distNumber(l.distKm, distUnit)),
      h('td', null, l.gustKn !== null ? `${windNumber(l.twsKn, units)}/${windNumber(l.gustKn, units)}` : windNumber(l.twsKn, units)),
      h('td', null, `${int0.format(l.twa)}`, h('span.plan__tack', { title: L(`${SIDE_LABEL[l.side]} amures`, `${SIDE_LABEL[l.side]} tack`) }, l.side === 'babord' ? L('Bb', 'Port') : L('Tb', 'Stbd'), h('span.sr-only', null, L(` (${SIDE_LABEL[l.side]} amures)`, ` (${SIDE_LABEL[l.side]} tack)`)))),
      h('td.plan__sec.plan__sail', null, POINT_OF_SAIL_LABEL[l.pointOfSail]),
      h('td.plan__sec', null, kn1.format(l.boatKn)),
      h('td.plan__sec.plan__flags', null, ...flags.map((f) => h('span', { class: `plan__flag plan__flag--${f === ENGINE ? 'motor' : 'sail'}` }, f)), flags.length ? null : '—'),
      h('td.plan__sec', null, formatDurationH(l.durationH)),
      h('td.plan__more-cell', null, more)
    );
    const detail = h(
      'tr.plan__detail',
      { id: detailId, hidden: true },
      h(
        'td',
        { colSpan: 11 },
        h(
          'dl.plan__dl',
          null,
          h('div', null, h('dt', null, L('Allure', 'Point of sail')), h('dd', null, L(`${POINT_OF_SAIL_LABEL[l.pointOfSail]}, ${SIDE_LABEL[l.side]} amures`, `${POINT_OF_SAIL_LABEL[l.pointOfSail]}, ${SIDE_LABEL[l.side]} tack`))),
          h('div', null, h('dt', null, L('Vitesse polaire (nd)', 'Polar speed (kn)')), h('dd', null, `${kn1.format(l.boatKn)}${l.mode !== 'direct' ? `, VMG ${kn1.format(l.alongKn)}` : ''}`)),
          h('div', null, h('dt', null, L('Durée', 'Duration')), h('dd', null, formatDurationH(l.durationH))),
          h('div', null, h('dt', null, L('Particularités', 'Notes')), h('dd', null, flags.length ? flags.join(', ') : L('aucune', 'none')))
        )
      )
    );
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = detail.hidden;
      detail.hidden = !open;
      more.setAttribute('aria-expanded', String(open));
      more.textContent = open ? '−' : '+';
    });
    goBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      select(l, goBtn, row);
    });
    row.addEventListener('click', () => select(l, goBtn, row));
    return h('tbody.plan__leg', null, row, detail);
  });

  const table = h(
    'table.plan__table',
    { id: tableId },
    h('caption.sr-only', null, L('Plan de passage tronçon par tronçon', 'Passage plan, leg by leg')),
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        h('th', { scope: 'col' }, L('Vers', 'To')),
        h('th', { scope: 'col' }, L('Passage', 'Time')),
        h('th', { scope: 'col' }, L('Route vraie (°)', 'True course (°)')),
        h('th', { scope: 'col' }, `Dist. (${distUnit})`),
        h('th', { scope: 'col' }, L(`Vent moy. / raf. (${windUnit(units)})`, `Mean wind / gust (${windUnit(units)})`)),
        h('th', { scope: 'col' }, L('Angle (°) amures', 'Angle (°), tack')),
        h('th.plan__sec', { scope: 'col' }, L('Allure', 'Point of sail')),
        h('th.plan__sec', { scope: 'col' }, L('Vit. polaire (nd)', 'Polar speed (kn)')),
        h('th.plan__sec', { scope: 'col' }, L('Particularités', 'Notes')),
        h('th.plan__sec', { scope: 'col' }, L('Durée', 'Duration')),
        h('th.plan__more-cell', { scope: 'col' }, h('span.sr-only', null, L('Détails', 'Details')))
      )
    ),
    ...bodies
  );

  const list = (items: PlanWarning[], label: string) => (items.length ? h('ul.plan__warnings', { 'aria-label': label }, ...items.map((w) => h('li', { class: w.danger ? 'plan__warning--danger' : undefined }, w.text))) : null);
  const warnings = input.warnings ?? [];

  const assumptionList = h(
    'details.plan__assumptions',
    null,
    h('summary', null, L('Limites de ce calcul', 'Limits of this calculation')),
    list(warnings.filter((w) => !w.danger && w.note), L('Limites de ces contrôles', 'Limits of these checks')),
    ...(input.notes ?? []),
    h('h4', null, L('Hypothèses', 'Assumptions')),
    h('dl.plan__dl.plan__dl--stack', null, ...input.assumptions.map((a) => h('div', a.key ? { 'data-key': a.key } : null, h('dt', null, a.label), h('dd', null, a.value))))
  );

  return h(
    'div.plan',
    null,
    lead,
    doubt && !doubt.told ? h('p.arrival-doubt', { 'data-testid': 'route-arrival-doubt' }, icon(ICONS.alert), h('span', null, doubt.text)) : null,
    ...(input.access ?? []),
    // The hours of a pass come before the weather: they are asked for, whatever the waves
    input.gates ?? null,
    list(warnings.filter((w) => w.danger), L('À savoir avant de partir', 'What to know before you leave')),
    input.verdict ?? null,
    lightNode(legs, s, doubt),
    h('p.plan__brief', null, brief),
    h(
      'details.plan__legs',
      null,
      h('summary', null, L(`Détail des tronçons (${rows.length})`, `Leg by leg (${rows.length})`)),
      stats,
      h('div.plan__scroll', null, table),
      rows.length < legs.length ? h('p.plan__key.muted.small', null, JOINED_NOTE) : null,
      h('div.plan__sail', null, h('p.plan__caption.small', null, L('Allures (part du temps de navigation)', 'Points of sail (share of the time under way)')), bar, legend, facts.length ? h('p.small.muted', null, facts.join(' · ')) : null),
      h('p.plan__key.muted.small', null, L('Route vraie : direction du tronçon par rapport au nord géographique ; au louvoyage, ce n’est pas le cap à tenir. Bb : bâbord amures, Tb : tribord amures. Vent : moyenne sur le tronçon, puis rafale la plus forte ; le vent le plus fort du trajet est en tête du plan. « Vers » : touchez un tronçon pour le voir sur la carte et placer la frise à son heure de passage.', 'True course: direction of the leg from geographic north; when beating, not the heading to steer. Port: port tack, Stbd: starboard tack. Wind: average over the leg, then the strongest gust; the strongest wind of the passage is at the top of the plan. “To”: tap a leg to see it on the map and set the timeline to the time you pass.'))
    ),
    list(warnings.filter((w) => !w.danger && !w.note), L('Bon à savoir', 'Good to know')),
    assumptionList
  );
}
