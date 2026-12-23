/**
 * « Fiche de bord »: the plan on one sheet of paper, black on white, for the chart table. The same
 * node is shown in a dialog and laid out a second time for the printer, where its size follows the
 * width of the paper: what fits on A5 fits on A4, larger. No map, no request: it works offline.
 */
import { DEFAULT_UNITS, type UnitPrefs } from '../data/units';
import { L, LOCALE } from '../i18n';
import { POINT_OF_SAIL_LABEL } from '../panels/sailing';
import { dialogShell } from '../ui/dialogs';
import { h } from '../ui/dom';
import { WITHOUT_STREAM, type ArrivalDoubt } from './arrival';
import { boardLegs, boardTides, forecastEnd, rescueLine } from './board-data';
import { frenchWaters } from './french-waters';
import { KM_PER_NM, type LatLon } from './geo';
import { formatDm } from './mob';
import { formatDurationH, legFlags, type PlanWarning } from './plan-view';
import { windNumber, windUnit } from './route-wind';
import type { PlanLeg } from './routing/plan';
import '../styles/route-board.css';

export interface BoardInput {
  from: string;
  to: string;
  /** Its name as kept on this device; may be empty. */
  boatName: string;
  /** The profile the times are for. */
  boatModel: string;
  /** False while that profile is only the default one: it is then not given as the boat. */
  boatKnown?: boolean;
  legs: PlanLeg[];
  /** The name of a point of the table (« 2 »), when it has one. */
  nameOf: (label: string) => string | undefined;
  departureMs: number;
  etaMs: number;
  etaMarginMs: number;
  marginPct: number;
  distKm: number;
  /** Day or night, with the sun's times. */
  light: string;
  units?: UnitPrefs;
  /** The passes with a rule: hour, window, stream. At the wrong hour (danger), they go to the top. */
  gates: PlanWarning[];
  /** Set when a contrary stream takes the hour of arrival away. */
  doubt?: ArrivalDoubt | null;
  warnings: PlanWarning[];
  fetchedAt: number;
  stale: boolean;
  /** Models and runs, once told; null when they cannot be. */
  models: Promise<string | null>;
  nowMs: number;
}

const hm = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
const dayHm = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const dateLong = new Intl.DateTimeFormat(LOCALE, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const stamp = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const zoneName = new Intl.DateTimeFormat(LOCALE, { timeZoneName: 'shortOffset' });
const dec1 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
const zoneOf = (ms: number) => zoneName.formatToParts(ms).find((p) => p.type === 'timeZoneName')!.value;
const tied = (s: string) => s.replace(/\s/g, '\u00a0');

function tidesNode(input: BoardInput): HTMLElement | null {
  const { legs } = input;
  const ends = ([
    [L('Départ', 'Departure'), legs[0].from, input.departureMs],
    [L('Arrivée', 'Arrival'), legs[legs.length - 1].to, input.etaMs]
  ] as [string, LatLon, number][]).slice(0, input.doubt ? 1 : 2);
  const lines = ends.flatMap(([label, p, t]) => {
    const tides = boardTides(p, t);
    if (!tides) return [];
    const list = tides.list.map((e) => `${e.kind === 'high' ? L('PM', 'HW') : L('BM', 'LW')}\u00a0${tied((sameDay(e.t * 1000, t) ? hm : dayHm).format(e.t * 1000))} (${dec1.format(e.h)}\u00a0m)`);
    return [h('li', null, h('strong', null, L(`${label}, marée de ${tides.port} : `, `${label}, tide at ${tides.port}: `)), `${list.join(' · ')} ${L(`(±\u00a0${tides.minutes}\u00a0min)`, `(±\u00a0${tides.minutes}\u00a0min)`)}`)];
  });
  return lines.length ? h('section.board__tides', null, h('h3', null, L('Marée prédite', 'Predicted tide')), h('ul', null, ...lines)) : null;
}

/** The roles are written out: on a phone the rows are laid out as grids, which would hide them. */
function legsNode(input: BoardInput): HTMLElement {
  const units = input.units ?? DEFAULT_UNITS;
  const legs = boardLegs(input.legs);
  const several = !sameDay(input.departureMs, input.etaMs);
  const time = (ms: number) => h('td.board__time', { role: 'cell' }, input.doubt && ms > input.doubt.fromMs ? '—' : (several ? dayHm : hm).format(ms));
  const place = (label: string, p: LatLon) => {
    const name = input.nameOf(label);
    const at = formatDm(p.lat, p.lon);
    // No map on paper: a turn without a name is found by its position
    return h('th', { scope: 'row', role: 'rowheader' }, h('span.board__no', null, label), ' ', name ?? h('span.board__at', null, `${tied(at.lat)} ${tied(at.lon)}`));
  };
  const heads = [L('Point', 'Point'), L('Heure', 'Time'), L('Route vraie', 'True course'), 'NM', L(`Vent/\u200braf. (${windUnit(units)})`, `Wind/\u200bgust (${windUnit(units)})`), L('Allure', 'Point of sail')];
  return h(
    'table.board__legs',
    { role: 'table' },
    h('caption.sr-only', null, L('Tronçons, avec l’heure à chaque point', 'Legs, with the time at each point')),
    h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' }, ...heads.map((t) => h('th', { scope: 'col', role: 'columnheader' }, t)))),
    h(
      'tbody',
      { role: 'rowgroup' },
      h('tr', { role: 'row' }, place('1', legs[0].from), time(input.departureMs), h('td', { colSpan: 4, role: 'cell' })),
      ...legs.map((l) =>
        h(
          'tr',
          { role: 'row' },
          place(l.toName ?? String(l.index + 2), l.to),
          time(l.endMs),
          h('td', { role: 'cell' }, `${String(Math.round(l.headingDeg) % 360).padStart(3, '0')}°`),
          h('td', { role: 'cell' }, dec1.format(l.distKm / KM_PER_NM)),
          h('td', { role: 'cell' }, `${windNumber(l.twsKn, units)}/${l.gustKn === null ? '?' : windNumber(l.gustKn, units)}`),
          h('td', { role: 'cell' }, [`${POINT_OF_SAIL_LABEL[l.pointOfSail]}, ${l.side === 'babord' ? L('Bb', 'port') : L('Tb', 'stbd')}`, ...legFlags(l)].join(', '))
        )
      )
    )
  );
}

/** The sheet itself. Every name goes in as text, never as HTML. */
export function renderBoard(input: BoardInput): HTMLElement {
  const { departureMs, etaMs, legs } = input;
  const end = forecastEnd(input.fetchedAt, departureMs, input.nowMs);
  const model = h('span', null, L('modèle et run non connus', 'model and run not known'));
  void input.models.then((m) => {
    if (m) model.textContent = m;
  });
  const fact = (label: string, value: string, sub?: string) => h('div', null, h('dt', null, label), h('dd', null, value, sub ? h('span', null, sub) : null));
  const arrival = sameDay(departureMs, etaMs) ? hm : dayHm;
  const why = end.why === 'before' ? L('donc avant votre départ', 'so before you leave') : end.why === 'past' ? L('heure déjà dépassée : recalculez la route', 'that time has passed: calculate the route again') : null;
  const { doubt, boatKnown = true } = input;
  const boat = !boatKnown ? input.boatName : input.boatName ? `${input.boatName} (${input.boatModel})` : input.boatModel;
  const wrong = input.gates.filter((g) => g.danger).map((g) => g.text);
  const passes = input.gates.filter((g) => !g.danger);
  // What makes this passage unwise is read before its hours
  const top = [...wrong, ...(doubt ? [doubt.text] : [])];
  return h(
    'article.board',
    null,
    h('header', null, h('h2', null, `${input.from} → ${input.to}`), h('p', null, `${dateLong.format(departureMs)}${boat ? ` · ${boat}` : ''}`)),
    top.length ? h('section.board__passes.board__first', null, h('h3', null, L('Passages à courant', 'Tidal passages')), h('ul', null, ...top.map((t) => h('li.board__danger', null, t)))) : null,
    h(
      'dl.board__facts',
      null,
      fact(L('Départ', 'Departure'), hm.format(departureMs)),
      doubt ? fact(L('Arrivée', 'Arrival'), '—', doubt.short) : fact(L('Arrivée', 'Arrival'), arrival.format(etaMs), input.marginPct > 0 ? L(`${arrival.format(input.etaMarginMs)} avec marge`, `${arrival.format(input.etaMarginMs)} with margin`) : undefined),
      fact(L('Durée', 'Duration'), formatDurationH((etaMs - departureMs) / 3_600_000), doubt ? WITHOUT_STREAM : undefined),
      fact('Distance', `${dec1.format(input.distKm / KM_PER_NM)}\u00a0NM`)
    ),
    h('div.board__call', null, h('p.board__expiry', null, L('Prévision à renouveler après ', 'Renew the forecast after '), h('strong', null, tied(dayHm.format(end.ms))), why ? h('span', null, ` (${why})`) : null),
    h('p.board__rescue', null, rescueLine(frenchWaters([legs[0].from, ...legs.map((l) => l.to)])))),
    legsNode(input),
    boardLegs(legs).length < legs.length ? h('p.board__model', null, L('Petits virages le long de la côte réunis, à 90 m au plus du tracé ; tracé complet dans l’app et le GPX.', 'Small turns along the coast are joined, within 90 m of the track; full track in the app and the GPX.')) : null,
    h('p.board__light', null, input.light),
    passes.length ? h('section.board__passes', null, h('h3', null, L('Passages à courant', 'Tidal passages')), h('ul', null, ...passes.map((g) => h('li', null, g.text)))) : null,
    tidesNode(input),
    input.warnings.length ? h('section.board__warnings', null, h('h3', null, L('À savoir', 'To know')), h('ul', null, ...input.warnings.map((w) => h('li', { class: w.danger ? 'board__danger' : undefined }, w.text)))) : null,
    boatKnown ? null : h('p.board__model', null, L(`Durées calculées pour un profil par défaut (${input.boatModel}) : aucun bateau n’a été choisi.`, `Durations calculated for a default profile (${input.boatModel}): no boat was chosen.`)),
    h(
      'p.board__model',
      null,
      L('Vent : ', 'Wind: '),
      model,
      L(`, récupéré le ${stamp.format(input.fetchedAt)}${input.stale ? ' (copie hors ligne)' : ''}. Heures : ${zoneOf(departureMs)}. Kornog, aide à la préparation : vérifiez dans les documents officiels.`, `, fetched on ${stamp.format(input.fetchedAt)}${input.stale ? ' (offline copy)' : ''}. Times: ${zoneOf(departureMs)}. Kornog, a planning aid: check the official documents.`)
    )
  );
}

/** Size of the text, in hundredths of the width of the paper: from about 13 pt down to 7.5 pt on A5, 18 to 11 on A4. */
const LARGEST = 3.4;
const SMALLEST = 2;
/** Height over width of what the margins leave on A5 and A4, with a little to spare. */
const PAGE_RATIO = 1.43;

/** The largest size whose height, for a sheet 1000 wide, stays on one page. */
export function fitSize(heightAt: (size: number) => number): number {
  for (let k = LARGEST; k > SMALLEST; k -= 0.05) if (heightAt(k) <= 1000 * PAGE_RATIO) return Math.round(k * 100) / 100;
  return SMALLEST;
}

export function openBoard(input: BoardInput, back: HTMLElement | null): void {
  const paper = renderBoard(input);
  const frame = h('div.board-print', { 'aria-hidden': 'true' }, paper);
  const size = (k: number) => paper.style.setProperty('--board-size', String(k));
  const note = h('p', null);
  const fit = () => {
    const heightAt = (k: number) => {
      size(k);
      return paper.offsetHeight;
    };
    const k = fitSize(heightAt);
    note.textContent = heightAt(k) <= 1000 * PAGE_RATIO ? L('Une page, en A5 ou en A4.', 'One page, on A5 or A4.') : L('Route longue : plusieurs pages, pour rester lisible.', 'Long route: several pages, so that it stays readable.');
  };
  const print = h('button.btn.btn--primary', { type: 'button', onclick: () => { fit(); window.print(); } }, L('Imprimer ou enregistrer en PDF', 'Print or save as PDF'));
  const dialog = dialogShell(L('Fiche de bord', 'Passage sheet'), h('div.board-actions', null, print, note), renderBoard(input));
  dialog.classList.add('board-dialog');
  // Escape closes the dialog, not the tool under it
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') e.stopPropagation();
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    frame.remove();
    document.documentElement.classList.remove('has-board');
    if (back?.isConnected) back.focus({ preventScroll: true });
  });
  document.body.append(dialog, frame);
  document.documentElement.classList.add('has-board');
  dialog.showModal();
  fit();
  // The names of the models take more room than « not known »
  void input.models.then(() => frame.isConnected && fit());
}
