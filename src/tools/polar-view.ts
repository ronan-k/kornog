/**
 * The active polar made visible and editable: a half-circle diagram with the best-VMG angles, a
 * table whose cells a professional can edit, and the settings for professionals (rendements, ris,
 * manoeuvres, moteur, marge). Everything persists through the callbacks of the route tool.
 *
 * Forms: every field has a real label and a short hint, accepts a decimal comma or stray spaces,
 * is checked when its value is committed (change), keeps what was typed and says what is wrong
 * next to the field; an optional field left empty switches its rule off.
 */
import { L, LOCALE } from '../i18n';
import { DEFAULT_UNITS, type UnitPrefs } from '../data/units';
import { clear, h, uid } from '../ui/dom';
import { livedOn } from './lived-apply';
import {
  adjustPolar,
  bestVmg,
  isEdited,
  MAX_EFFICIENCY,
  MIN_EFFICIENCY,
  polarSpeed,
  profilePolar,
  resetPolarEdits,
  setPolarCell,
  tablePolar,
  type Polar,
  type PolarPrefs
} from './polars';
import { limitFromInput, limitShown, windText, windUnit } from './route-wind';
import { MAX_MAX_WIND_KN, MIN_MAX_WIND_KN } from './routing/departures';

const SVG = 'http://www.w3.org/2000/svg';
const frNum = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });

/** A wind of the table in the user's unit; with Beaufort the knots stay beside it, as two columns can share a force. */
const tableWind = (kn: number, units: UnitPrefs) => (units.speed === 'kt' ? L(`${frNum.format(kn)} nd`, `${frNum.format(kn)} kn`) : units.speed === 'bft' ? L(`${windText(kn, units)} (${frNum.format(kn)} nd)`, `${windText(kn, units)} (${frNum.format(kn)} kn)`) : windText(kn, units));

function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...kids: (SVGElement | string)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const kid of kids) el.append(kid);
  return el;
}

/** Up to five wind speeds of the table, evenly spread, for the curves. */
export function curveWinds(polar: Polar): number[] {
  const n = polar.tws.length;
  if (n <= 5) return polar.tws.slice();
  const picks = new Set<number>();
  for (let k = 0; k < 5; k++) picks.add(Math.round((k * (n - 1)) / 4));
  return [...picks].map((i) => polar.tws[i]);
}

/** A round ring spacing (knots) giving about four to six rings up to `max`. */
export function ringStep(max: number): number {
  for (const step of [1, 2, 5, 10]) if (max / step <= 6) return step;
  return 20;
}

export interface DiagramInfo {
  svg: SVGSVGElement;
  /** Text read by assistive technology and shown under the diagram. */
  vmgText: string;
}

/** The half-circle polar diagram for a wind speed highlighted among the curves. */
export function polarDiagram(polar: Polar, selectedTws: number, units: UnitPrefs = DEFAULT_UNITS): DiagramInfo {
  const winds = curveWinds(polar);
  const W = 200;
  const H = 340;
  const cx = 18;
  const cy = 170;
  const R = 150;
  let maxKn = 0;
  for (const w of winds) for (let a = 0; a <= 180; a += 5) maxKn = Math.max(maxKn, polarSpeed(polar, a, w));
  const step = ringStep(maxKn || 1);
  const top = Math.max(step, Math.ceil(maxKn / step) * step);
  const rOf = (kn: number) => (kn / top) * R;
  const at = (twa: number, r: number) => {
    const t = (twa * Math.PI) / 180;
    return [cx + r * Math.sin(t), cy - r * Math.cos(t)] as const;
  };

  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'polar__svg', role: 'img', focusable: 'false' });
  // No-go wedge: below the smallest angle of the table
  const first = polar.twa[0];
  if (first > 0) {
    const [x1, y1] = at(0, R);
    const [x2, y2] = at(first, R);
    svg.append(s('path', { d: `M${cx} ${cy} L${x1} ${y1} A${R} ${R} 0 0 1 ${x2} ${y2} Z`, class: 'polar__nogo' }));
  }
  for (let kn = step; kn <= top + 1e-9; kn += step) {
    const [ex, ey] = at(180, rOf(kn));
    const [sx, sy] = at(0, rOf(kn));
    svg.append(s('path', { d: `M${sx} ${sy} A${rOf(kn)} ${rOf(kn)} 0 0 1 ${ex} ${ey}`, class: 'polar__ring' }));
    svg.append(s('text', { x: cx + 3, y: cy - rOf(kn) + 10, class: 'polar__tick' }, `${kn}`));
  }
  for (const a of [0, 45, 90, 135, 180]) {
    const [x, y] = at(a, R);
    svg.append(s('line', { x1: cx, y1: cy, x2: x, y2: y, class: 'polar__spoke' }));
    const [lx, ly] = at(a, R + 12);
    svg.append(s('text', { x: lx + (a === 0 || a === 180 ? 0 : 2), y: ly + 4, class: 'polar__angle', 'text-anchor': a === 0 || a === 180 ? 'middle' : 'start' }, `${a}°`));
  }
  const selectedIndex = Math.max(0, winds.indexOf(selectedTws));
  winds.forEach((w, i) => {
    const pts: string[] = [];
    for (let a = 0; a <= 180; a += 2) {
      const [x, y] = at(a, rOf(polarSpeed(polar, a, w)));
      pts.push(`${i === 0 && a === 0 ? 'M' : a === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`);
    }
    svg.append(s('path', { d: pts.join(' '), class: `polar__curve polar__curve--${(i % 5) + 1}${i === selectedIndex ? ' polar__curve--on' : ''}` }));
  });
  const v = bestVmg(polar, winds[selectedIndex]);
  const mark = (twa: number, kn: number, kind: 'up' | 'down') => {
    const [x, y] = at(twa, rOf(kn));
    svg.append(kind === 'up' ? s('circle', { cx: x, cy: y, r: 5, class: 'polar__vmg' }) : s('rect', { x: x - 5, y: y - 5, width: 10, height: 10, class: 'polar__vmg' }));
  };
  if (v.upwind.vmg > 0) mark(v.upwind.twa, v.upwind.speed, 'up');
  if (v.downwind.vmg > 0) mark(v.downwind.twa, v.downwind.speed, 'down');
  svg.append(s('text', { x: cx, y: 10, class: 'polar__angle', 'text-anchor': 'middle' }, L('Vent ↓', 'Wind ↓')));
  const w = winds[selectedIndex];
  const vmgText = L(`À ${tableWind(w, units)} de vent : au près, meilleur cap à ${frNum.format(v.upwind.twa)}° du vent, ${frNum.format(v.upwind.speed)} nd, VMG ${frNum.format(v.upwind.vmg)} nd ; au portant, ${frNum.format(v.downwind.twa)}° du vent, ${frNum.format(v.downwind.speed)} nd, VMG ${frNum.format(v.downwind.vmg)} nd. Aucune vitesse sous ${frNum.format(polar.twa[0])}° du vent.`, `In ${tableWind(w, units)} of wind: upwind, best angle ${frNum.format(v.upwind.twa)}° to the wind, ${frNum.format(v.upwind.speed)} kn, VMG ${frNum.format(v.upwind.vmg)} kn; downwind, ${frNum.format(v.downwind.twa)}° to the wind, ${frNum.format(v.downwind.speed)} kn, VMG ${frNum.format(v.downwind.vmg)} kn. No speed below ${frNum.format(polar.twa[0])}° to the wind.`);
  svg.setAttribute('aria-label', L(`Polaire ${polar.label}, vitesses en nœuds selon l’angle au vent de 0 à 180°. ${vmgText}`, `Polar ${polar.label}, speeds in knots by wind angle from 0 to 180°. ${vmgText}`));
  return { svg, vmgText };
}

/* ------------------------------------------------------------------ fields */

/** Parse « 1 234,5 », « 12.5 » or « 12 kn »-like input into a number; NaN when it is not one. */
export function parseNumber(raw: string): number {
  const t = raw.replace(/\s| /g, '').replace(',', '.').replace(/(nd|kn|%|°|s)$/i, '');
  return t === '' || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? NaN : Number(t);
}

export interface FieldSpec {
  label: string;
  hint?: string;
  min: number;
  max: number;
  /** Unit shown after the field, also in the error. */
  unit: string;
  /** Empty means « off » (the value is null). */
  optional?: boolean;
  value: number | null;
  /** Value the field starts from when it was off. */
  onCommit: (v: number | null) => void;
}

/** Why a typed value is refused, in the field's own words; null when it is fine. */
export function fieldError(spec: Pick<FieldSpec, 'label' | 'min' | 'max' | 'unit' | 'optional'>, raw: string): string | null {
  const name = spec.label.charAt(0).toLowerCase() + spec.label.slice(1);
  if (raw.trim() === '') return spec.optional ? null : L(`Entrez ${name}.`, `Enter a value: ${name}.`);
  const v = parseNumber(raw);
  if (!Number.isFinite(v)) return L(`${spec.label} doit être un nombre.`, `${spec.label}: enter a number.`);
  if (v < spec.min || v > spec.max) return L(`${spec.label} doit être compris entre ${frNum.format(spec.min)} et ${frNum.format(spec.max)} ${spec.unit}.`, `${spec.label}: enter a value between ${frNum.format(spec.min)} and ${frNum.format(spec.max)}${/^[%°]$/.test(spec.unit) ? '' : ' '}${spec.unit}.`);
  return null;
}

export function numberField(spec: FieldSpec): HTMLElement {
  const id = uid('pro');
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  const input = h('input.input.pro__input', {
    id,
    type: 'text',
    inputmode: 'decimal',
    autocomplete: 'off',
    spellcheck: false,
    value: spec.value === null ? '' : frNum.format(spec.value).replace(/ | /g, ''),
    'aria-describedby': spec.hint ? `${hintId} ${errId}` : errId
  });
  const err = h('p.pro__error.small', { id: errId, hidden: true });
  const commit = () => {
    const message = fieldError(spec, input.value);
    err.textContent = message ?? '';
    err.hidden = message === null;
    input.toggleAttribute('aria-invalid', message !== null);
    if (message !== null) return;
    spec.onCommit(input.value.trim() === '' ? null : parseNumber(input.value));
  };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    }
  });
  return h(
    'div.field.pro__field',
    null,
    h('label', { for: id }, spec.label, ' ', h('span.muted.small', null, `(${spec.unit}${spec.optional ? L(', facultatif', ', optional') : ''})`)),
    spec.hint ? h('span.muted.small', { id: hintId }, spec.hint) : null,
    input,
    err
  );
}

/* ------------------------------------------------------------------ the panel */

export interface PolarPanelDeps {
  getPrefs(): PolarPrefs;
  /** `cell` and `reset` change the table, `setting` only a rule. The caller saves and clears the result. */
  update(next: PolarPrefs, kind: 'cell' | 'reset' | 'setting'): void;
  /** Units on screen: winds follow them, boat speeds stay in knots. */
  units?(): UnitPrefs;
}

export function createPolarPanel(deps: PolarPanelDeps): { root: HTMLElement; refresh: () => void } {
  const root = h('details.polar', null);
  let view: 'diagram' | 'table' = 'diagram';
  let selTws: number | null = null;

  const prefs = () => deps.getPrefs();
  const units = () => deps.units?.() ?? DEFAULT_UNITS;
  const polarNow = () => adjustPolar(tablePolar(prefs()), prefs().minTwa);

  const diagramHost = h('div.polar__diagram');
  const tableHost = h('div.polar__table-host');
  const settingsHost = h('div.polar__settings');
  const resetBtn = h('button.btn', { type: 'button', onclick: () => {
    deps.update(resetPolarEdits(prefs()), 'reset');
    refresh();
  } }, L('Rétablir la polaire du profil', 'Restore the profile’s polar'));
  const status = h('p.muted.small.polar__status', { 'aria-live': 'polite' });

  const viewButtons = (['diagram', 'table'] as const).map((v) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(v === view), tabindex: v === view ? '0' : '-1', onclick: () => select(v) }, v === 'diagram' ? L('Diagramme', 'Diagram') : L('Tableau', 'Table')));
  const viewGroup = h('div.segmented.polar__views', { role: 'radiogroup', 'aria-label': L('Affichage de la polaire', 'Polar display') }, ...viewButtons);
  viewGroup.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    select(view === 'diagram' ? 'table' : 'diagram', true);
  });
  function select(v: 'diagram' | 'table', focus = false) {
    view = v;
    viewButtons.forEach((b, i) => {
      const on = (i === 0 ? 'diagram' : 'table') === v;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (focus && on) b.focus();
    });
    diagramHost.hidden = v !== 'diagram';
    tableHost.hidden = v !== 'table';
  }

  function renderDiagram() {
    clear(diagramHost);
    const polar = polarNow();
    const winds = curveWinds(polar);
    if (selTws === null || !winds.includes(selTws)) selTws = winds.reduce((best, w) => (Math.abs(w - 12) < Math.abs(best - 12) ? w : best), winds[0]);
    const info = polarDiagram(polar, selTws, units());
    const selId = uid('polar-tws');
    const sel = h('select.input', { id: selId }, ...winds.map((w) => h('option', { value: String(w), selected: w === selTws }, tableWind(w, units()))));
    sel.addEventListener('change', () => {
      selTws = Number(sel.value);
      renderDiagram();
      sel.focus();
    });
    const legend = h(
      'ul.polar__legend',
      null,
      ...winds.map((w, i) => h('li', null, h('span', { class: `polar__swatch polar__swatch--${(i % 5) + 1}`, 'aria-hidden': 'true' }), tableWind(w, units())))
    );
    diagramHost.append(
      h(
        'div.polar__figure',
        null,
        info.svg,
        h(
          'div.polar__side',
          null,
          h('label.field', { for: selId }, L('Vent mis en avant', 'Highlighted wind'), sel),
          legend,
          h('p.polar__keys.small', null, h('span', { class: 'polar__key polar__key--up', 'aria-hidden': 'true' }), L(' meilleur VMG au près', ' best VMG upwind'), h('br'), h('span', { class: 'polar__key polar__key--down', 'aria-hidden': 'true' }), L(' meilleur VMG au portant', ' best VMG downwind'))
        )
      ),
      h('p.small.polar__vmg-text', null, info.vmgText),
      h('p.muted.small', null, L('Vitesses de la table, avant rendement. La zone grisée est la zone où le bateau ne remonte pas.', 'Speeds from the table, before efficiency. The shaded area is where the boat cannot point.'))
    );
  }

  function renderTable() {
    clear(tableHost);
    const p = prefs();
    const polar = tablePolar(p);
    const base = profilePolar(p);
    const msg = h('p.pro__error.small', { role: 'alert', hidden: true });
    const head = h('tr', null, h('th', { scope: 'col' }, L(`Angle (°) \\ vent${units().speed === 'bft' ? '' : ` (${windUnit(units())})`}`, `Angle (°) \\ wind${units().speed === 'bft' ? '' : ` (${windUnit(units())})`}`)), ...polar.tws.map((w) => h('th', { scope: 'col' }, units().speed === 'bft' ? tableWind(w, units()) : tableWind(w, units()).replace(/\s?\D+$/, ''))));
    const rows = polar.twa.map((a, i) =>
      h(
        'tr',
        null,
        h('th', { scope: 'row' }, `${frNum.format(a)}°`),
        ...polar.tws.map((w, j) => {
          const edited = Math.abs(polar.speeds[i][j] - base.speeds[i][j]) > 1e-9;
          const input = h('input.polar__cell', {
            type: 'text',
            inputmode: 'decimal',
            autocomplete: 'off',
            spellcheck: false,
            value: frNum.format(polar.speeds[i][j]).replace(/ | /g, ''),
            'aria-label': L(`Vitesse à ${frNum.format(a)}° du vent, ${units().speed === 'kt' ? `${frNum.format(w)} nœuds` : tableWind(w, units())} de vent, en nœuds${edited ? ' (modifiée)' : ''}`, `Speed at ${frNum.format(a)}° to the wind, in ${units().speed === 'kt' ? `${frNum.format(w)} knots` : tableWind(w, units())} of wind, in knots${edited ? ' (edited)' : ''}`),
            class: edited ? 'polar__cell--edited' : undefined
          });
          const commit = () => {
            const raw = input.value;
            const spec = { label: L('La vitesse', 'Speed'), min: 0, max: 60, unit: L('nd', 'kn'), optional: false };
            const message = fieldError(spec, raw);
            input.toggleAttribute('aria-invalid', message !== null);
            msg.textContent = message ? L(`Case ${frNum.format(a)}° / ${tableWind(w, units())} : ${message}`, `Cell ${frNum.format(a)}° / ${tableWind(w, units())}: ${message}`) : '';
            msg.hidden = message === null;
            if (message) return;
            const next = setPolarCell(prefs(), tablePolar(prefs()), i, j, parseNumber(raw));
            if (next === prefs()) return;
            deps.update(next, 'cell');
            const changed = Math.abs(tablePolar(prefs()).speeds[i][j] - profilePolar(prefs()).speeds[i][j]) > 1e-9;
            input.classList.toggle('polar__cell--edited', changed);
            syncEdited();
            renderDiagram();
          };
          input.addEventListener('change', commit);
          input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            }
          });
          return h('td', null, input);
        })
      )
    );
    tableHost.append(
      h('p.muted.small', null, L('Modifiez une case pour corriger la polaire à votre bateau : les cases changées sont soulignées. Le calcul suivant utilisera vos valeurs.', 'Edit a cell to correct the polar for your boat: edited cells are underlined. The next calculation will use your values.')),
      h('div.polar__scroll', { tabindex: '0', role: 'region', 'aria-label': L('Tableau de la polaire, défilement horizontal', 'Polar table, scrolls sideways') }, h('table.data-table.polar__grid', null, h('caption.sr-only', null, L(`Polaire ${polar.label} : vitesse en nœuds selon l’angle et la force du vent`, `Polar ${polar.label}: speed in knots by wind angle and strength`)), h('thead', null, head), h('tbody', null, ...rows))),
      msg
    );
  }

  function renderSettings() {
    clear(settingsHost);
    const p = prefs();
    const u = units();
    const set = (patch: Partial<PolarPrefs>) => deps.update({ ...prefs(), ...patch }, 'setting');
    const pct = (key: 'effUpwind' | 'effDownwind', label: string, hint: string) =>
      numberField({ label, hint, unit: '%', min: MIN_EFFICIENCY * 100, max: MAX_EFFICIENCY * 100, value: Math.round(p[key] * 100), onCommit: (v) => set({ [key]: (v ?? 100) / 100 } as Partial<PolarPrefs>) });
    settingsHost.append(
      h('h4.polar__group', null, L('Rendement', 'Efficiency')),
      pct('effUpwind', L('Rendement au près', 'Upwind efficiency'), L('Se multiplie au rendement global, plein effet à 60° du vent ou moins.', 'Multiplies the overall efficiency, in full at 60° to the wind or less.')),
      pct('effDownwind', L('Rendement au portant', 'Downwind efficiency'), L('Plein effet à 120° du vent ou plus ; neutre au travers.', 'In full at 120° to the wind or more; no effect on a beam reach.')),
      h('h4.polar__group', null, L('Vent fort', 'Strong wind')),
      numberField({ label: L('Ris : vent au-delà de', 'Reef: wind above'), hint: L('Laissez vide pour ne rien réduire.', 'Leave empty to reduce nothing.'), unit: windUnit(u), min: limitShown(MIN_MAX_WIND_KN, u), max: limitShown(MAX_MAX_WIND_KN, u), optional: true, value: p.reefTws === null || u.speed === 'kt' ? p.reefTws : limitShown(p.reefTws, u), onCommit: (v) => set({ reefTws: v === null ? null : limitFromInput(v, u) }) }),
      numberField({ label: L('Vitesse sous ris, en pourcentage de la polaire', 'Reefed speed, as a percentage of the polar'), hint: L('80 % : au-delà du seuil, vitesse × 0,8.', '80%: above the threshold, speed × 0.8.'), unit: '%', min: 30, max: 100, value: Math.round(p.reefFactor * 100), onCommit: (v) => set({ reefFactor: (v ?? 80) / 100 }) }),
      h('h4.polar__group', null, L('Manœuvres', 'Manoeuvres')),
      numberField({ label: L('Angle de virement minimum', 'Minimum tacking angle'), hint: L('Vide : l’angle le plus serré de la polaire. Ne peut qu’élargir la zone interdite.', 'Empty: the closest angle of the polar. It can only widen the no-go zone.'), unit: '°', min: 20, max: 90, optional: true, value: p.minTwa, onCommit: (v) => set({ minTwa: v }) }),
      numberField({ label: L('Temps perdu par virement', 'Time lost per tack'), unit: 's', min: 0, max: 600, value: p.tackLossS, onCommit: (v) => set({ tackLossS: v ?? 0 }) }),
      numberField({ label: L('Temps perdu par empannage', 'Time lost per gybe'), unit: 's', min: 0, max: 600, value: p.gybeLossS, onCommit: (v) => set({ gybeLossS: v ?? 0 }) }),
      h('h4.polar__group', null, L('Moteur', 'Engine')),
      numberField({ label: L('Moteur si la vitesse est inférieure à', 'Engine if the speed is below'), hint: L('Vide : le moteur n’est jamais utilisé.', 'Empty: the engine is never used.'), unit: L('nd', 'kn'), min: 0.5, max: 15, optional: true, value: p.motorBelowKn, onCommit: (v) => set({ motorBelowKn: v }) }),
      numberField({ label: L('Vitesse au moteur', 'Speed under engine'), unit: L('nd', 'kn'), min: 1, max: 30, value: p.motorKn, onCommit: (v) => set({ motorKn: v ?? 5 }) }),
      numberField({ label: L('Vitesse minimale avant calme', 'Minimum speed before a calm'), hint: L('En dessous, sans moteur, le calcul s’arrête.', 'Below it, with no engine, the calculation stops.'), unit: L('nd', 'kn'), min: 0.05, max: 2, value: p.minAlongKn, onCommit: (v) => set({ minAlongKn: v ?? 0.2 }) }),
      h('h4.polar__group', null, L('Marge', 'Margin')),
      numberField({ label: L('Marge de sécurité sur l’heure d’arrivée', 'Safety margin on the arrival time'), hint: L('S’ajoute à la durée calculée ; l’arrivée sans marge reste affichée.', 'Added to the calculated duration; the arrival without margin stays on screen.'), unit: '%', min: 0, max: 50, value: p.marginPct, onCommit: (v) => set({ marginPct: v ?? 0 }) }),
      h('p.muted.small', null, L('Source du vent : un modèle à 10 m au-dessus de la mer, pas le vent en tête de mât, en général plus fort. Réglez le rendement si votre polaire est établie en tête de mât.', 'Wind source: a model at 10 m above the sea, not the wind at the masthead, which is usually stronger. Adjust the efficiency if your polar was made for masthead wind.'))
    );
  }

  function syncEdited() {
    const edited = isEdited(prefs());
    const measured = livedOn(prefs()) ? L('Les calculs prennent la vitesse mesurée sur vos sorties, pas celle de cette table.', 'The calculations take the speed measured on your sails, not that of this table.') : '';
    status.textContent = [edited ? L('Polaire modifiée par vos soins.', 'Polar edited by you.') : '', measured].filter(Boolean).join(' ');
    resetBtn.hidden = !edited;
  }

  function refresh() {
    clear(root);
    syncEdited();
    root.append(
      h('summary', null, L('Polaire et réglages avancés', 'Polar and advanced settings')),
      h('div.polar__body', null, viewGroup, status, diagramHost, tableHost, resetBtn, h('details.polar__pro', null, h('summary', null, L('Réglages avancés (rendement, ris, manœuvres, moteur, marge)', 'Advanced settings (efficiency, reef, manoeuvres, engine, margin)')), settingsHost))
    );
    renderDiagram();
    renderTable();
    renderSettings();
    select(view);
  }
  refresh();
  return { root, refresh };
}
