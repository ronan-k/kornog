/**
 * The passage plan as a sailor reads it: a summary header, then one row per leg (passage time,
 * true heading, distance, wind and gusts, wind angle with tack, point of sail, polar speed, flags)
 * with units in the header, and the list of assumptions behind it. On a narrow panel the
 * secondary columns fold into a detail line under the row.
 */
import { POINT_OF_SAIL_LABEL, type PointOfSail } from '../panels/sailing';
import { DEFAULT_UNITS, type UnitPrefs } from '../data/units';
import { h, uid } from '../ui/dom';
import { KM_PER_MILE, KM_PER_NM } from './geo';
import { windNumber, windText, windUnit } from './route-wind';
import { isDark, inTheDark, legNodes, lightSentence, passageLight } from './routing/daylight';
import { SIDE_LABEL, type PlanLeg, type PlanSummary } from './routing/plan';

/** Something to know before leaving, shown at the head of the plan. */
export interface PlanWarning {
  text: string;
  danger?: boolean;
}

export interface PlanViewInput {
  legs: PlanLeg[];
  summary: PlanSummary;
  assumptions: { label: string; value: string }[];
  distUnit: 'NM' | 'km' | 'mi';
  /** The user's units: winds follow them, boat speeds stay in knots. */
  units?: UnitPrefs;
  /** The boat the times are for. */
  boat?: string;
  /** Whether the passage spans several days (then the day is shown). */
  multiDay: boolean;
  /** Streams in the narrows, dangers near the route: in the order given. */
  warnings?: PlanWarning[];
  /** Called with a leg when its row is chosen, with null when it is chosen again. */
  onSelect: (leg: PlanLeg | null) => void;
}

const hm = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const dayHm = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const dayOnly = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric' });
const kn1 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const int0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });

export function formatDurationH(hours: number): string {
  const totalMin = Math.round(hours * 60);
  const d = Math.floor(totalMin / 1440);
  const hh = Math.floor((totalMin % 1440) / 60);
  const mm = totalMin % 60;
  if (d > 0) return `${d} j ${hh} h`;
  if (hh > 0) return `${hh} h ${String(mm).padStart(2, '0')}`;
  return `${mm} min`;
}

const SAIL_ORDER: PointOfSail[] = ['debout', 'pres', 'travers', 'largue', 'arriere'];

function distNumber(km: number, unit: PlanViewInput['distUnit']): string {
  const v = km / (unit === 'NM' ? KM_PER_NM : unit === 'mi' ? KM_PER_MILE : 1);
  return new Intl.NumberFormat('fr-FR', { minimumFractionDigits: v < 10 ? 2 : 1, maximumFractionDigits: v < 10 ? 2 : 1 }).format(v);
}

/** The flags of a leg in words: tacking, gybing, engine. */
export function legFlags(l: PlanLeg): string[] {
  const out: string[] = [];
  if (l.mode === 'tack' || l.maneuvers.tacks > 0) out.push(l.maneuvers.tacks > 1 ? `louvoyage (${l.maneuvers.tacks} virements)` : l.mode === 'tack' ? 'louvoyage' : 'virement');
  if (l.mode === 'gybe' || l.maneuvers.gybes > 0) out.push(l.maneuvers.gybes > 1 ? `empannages (${l.maneuvers.gybes})` : 'empannage');
  if (l.motor) out.push('moteur');
  return out;
}

const statTile = (label: string, value: string, sub?: string) => h('div.plan__stat', null, h('dt', null, label), h('dd', null, value, sub ? h('span.plan__sub', null, sub) : null));

/** Day or night, with the sun's times there: a passage that ends after sunset must say so. */
function lightNode(legs: PlanLeg[], s: PlanSummary): HTMLElement | null {
  if (!legs.length) return null;
  const light = passageLight(legNodes(legs));
  const late = !light.arrivalDark && s.marginPct > 0 && isDark(legs[legs.length - 1].to, s.etaMarginMs);
  const night = inTheDark(light) || late;
  return h('p.plan__light', { class: night ? 'plan__light--night' : undefined }, `${lightSentence(light, hm)}${late ? ' Avec la marge, l’arrivée se ferait de nuit.' : ''}`);
}

export function renderPlan(input: PlanViewInput): HTMLElement {
  const { legs, summary: s, distUnit } = input;
  const units = input.units ?? DEFAULT_UNITS;

  /* Header */
  const stats = h(
    'dl.plan__stats',
    null,
    statTile('Distance', `${distNumber(s.distKm, distUnit)} ${distUnit}`),
    statTile('Départ', dayHm.format(s.departureMs)),
    statTile('Arrivée (ETA)', dayHm.format(s.etaMs)),
    s.marginPct > 0 ? statTile(`Arrivée avec marge de ${int0.format(s.marginPct)} %`, dayHm.format(s.etaMarginMs)) : null,
    statTile('Durée', formatDurationH(s.durationH), input.boat),
    statTile('Vitesse moyenne', `${kn1.format(s.avgKn)} nd`),
    statTile(s.maxGustKn !== null ? 'Vent / rafales max' : 'Vent max', s.maxGustKn !== null ? `${windNumber(s.maxTwsKn, units)} / ${windText(s.maxGustKn, units)}` : windText(s.maxTwsKn, units)),
    s.worst ? statTile('Tronçon le plus dur', `n° ${s.worst.index + 1}`, `${s.worst.gust ? 'rafales ' : ''}${windText(s.worst.windKn, units)}, ${POINT_OF_SAIL_LABEL[s.worst.pointOfSail]}`) : null
  );

  const shares = SAIL_ORDER.map((pos) => s.shares.find((x) => x.pos === pos)).filter((x): x is NonNullable<typeof x> => !!x);
  const bar = h(
    'div.plan__bar',
    { role: 'img', 'aria-label': `Répartition des allures : ${shares.map((x) => `${x.pct} % ${POINT_OF_SAIL_LABEL[x.pos]}`).join(', ')}` },
    ...shares.map((x) => h('span', { class: `plan__seg plan__seg--${SAIL_ORDER.indexOf(x.pos) + 1}`, style: { flexGrow: String(x.pct) } }))
  );
  const legend = h('ul.plan__legend', null, ...shares.map((x) => h('li', null, h('span', { class: `plan__swatch plan__seg--${SAIL_ORDER.indexOf(x.pos) + 1}`, 'aria-hidden': 'true' }), `${x.pct} % ${POINT_OF_SAIL_LABEL[x.pos]}`)));

  const facts: string[] = [];
  if (s.tacks + s.gybes > 0) facts.push(`${s.tacks} virement${s.tacks > 1 ? 's' : ''}, ${s.gybes} empannage${s.gybes > 1 ? 's' : ''}, ${Math.max(1, Math.round(s.lostS / 60))} min perdues`);
  if (s.motorH > 0) facts.push(`${formatDurationH(s.motorH)} au moteur`);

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

  const bodies = legs.map((l) => {
    const flags = legFlags(l);
    const detailId = uid('plan-detail');
    const goBtn = h('button.plan__go', { type: 'button', 'aria-pressed': 'false', 'aria-label': `Tronçon ${l.index + 1}, arrivée au point ${l.toName ?? l.index + 2} : afficher sur la carte et à l’heure de passage`, title: 'Afficher ce tronçon sur la carte et à son heure de passage' }, `→${l.toName ?? l.index + 2}`);
    const more = h('button.plan__more', { type: 'button', 'aria-expanded': 'false', 'aria-controls': detailId, 'aria-label': `Détails du tronçon ${l.index + 1}` }, '+');
    const row = h(
      'tr.plan__row',
      null,
      h('th', { scope: 'row' }, goBtn),
      h('td.plan__time', null, ...(input.multiDay ? [h('span.plan__day', null, dayOnly.format(l.endMs)), hm.format(l.endMs)] : [hm.format(l.endMs)])),
      h('td', null, `${int0.format(l.headingDeg)}`),
      h('td', null, distNumber(l.distKm, distUnit)),
      h('td', null, l.gustKn !== null ? `${windNumber(l.twsKn, units)}/${windNumber(l.gustKn, units)}` : windNumber(l.twsKn, units)),
      h('td', null, `${int0.format(l.twa)}`, h('span.plan__tack', { title: `${SIDE_LABEL[l.side]} amures` }, l.side === 'babord' ? 'Bb' : 'Tb', h('span.sr-only', null, ` (${SIDE_LABEL[l.side]} amures)`))),
      h('td.plan__sec.plan__sail', null, POINT_OF_SAIL_LABEL[l.pointOfSail]),
      h('td.plan__sec', null, kn1.format(l.boatKn)),
      h('td.plan__sec.plan__flags', null, ...flags.map((f) => h('span', { class: `plan__flag plan__flag--${f.startsWith('moteur') ? 'motor' : 'sail'}` }, f)), flags.length ? null : '—'),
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
          h('div', null, h('dt', null, 'Allure'), h('dd', null, `${POINT_OF_SAIL_LABEL[l.pointOfSail]}, ${SIDE_LABEL[l.side]} amures`)),
          h('div', null, h('dt', null, 'Vitesse polaire (nd)'), h('dd', null, `${kn1.format(l.boatKn)}${l.mode !== 'direct' ? `, VMG ${kn1.format(l.alongKn)}` : ''}`)),
          h('div', null, h('dt', null, 'Durée'), h('dd', null, formatDurationH(l.durationH))),
          h('div', null, h('dt', null, 'Particularités'), h('dd', null, flags.length ? flags.join(', ') : 'aucune'))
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
    h('caption.sr-only', null, 'Plan de passage tronçon par tronçon'),
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        h('th', { scope: 'col' }, 'Vers'),
        h('th', { scope: 'col' }, 'Passage'),
        h('th', { scope: 'col' }, 'Cap vrai (°)'),
        h('th', { scope: 'col' }, `Dist. (${distUnit})`),
        h('th', { scope: 'col' }, `Vent moy. / raf. (${windUnit(units)})`),
        h('th', { scope: 'col' }, 'Angle (°) amures'),
        h('th.plan__sec', { scope: 'col' }, 'Allure'),
        h('th.plan__sec', { scope: 'col' }, 'Vit. polaire (nd)'),
        h('th.plan__sec', { scope: 'col' }, 'Particularités'),
        h('th.plan__sec', { scope: 'col' }, 'Durée'),
        h('th.plan__more-cell', { scope: 'col' }, h('span.sr-only', null, 'Détails'))
      )
    ),
    ...bodies
  );

  const assumptionList = h(
    'details.plan__assumptions',
    null,
    h('summary', null, 'Hypothèses de ce calcul'),
    h('dl.plan__dl.plan__dl--stack', null, ...input.assumptions.map((a) => h('div', null, h('dt', null, a.label), h('dd', null, a.value))))
  );

  return h(
    'div.plan',
    null,
    lightNode(legs, s),
    input.warnings?.length ? h('ul.plan__warnings', { 'aria-label': 'À savoir avant de partir' }, ...input.warnings.map((w) => h('li', { class: w.danger ? 'plan__warning--danger' : undefined }, w.text))) : null,
    stats,
    h('div.plan__sail', null, h('p.plan__caption.small', null, 'Allures (part du temps de navigation)'), bar, legend, facts.length ? h('p.small.muted', null, facts.join(' · ')) : null),
    h('div.plan__scroll', null, table),
    h('p.plan__key.muted.small', null, 'Cap vrai : cap par rapport au nord géographique. Bb : bâbord amures, Tb : tribord amures. Vent : moyenne sur le tronçon, puis rafale la plus forte ; le vent le plus fort du trajet est en tête du plan. « Vers » : touchez un tronçon pour le voir sur la carte et placer la frise à son heure de passage.'),
    assumptionList
  );
}
