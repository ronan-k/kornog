/**
 * The active polar made visible and editable: a half-circle diagram with the best-VMG angles, a
 * table whose cells a professional can edit, and the settings for professionals (rendements, ris,
 * manoeuvres, moteur, marge). Everything persists through the callbacks of the route tool.
 *
 * Forms: every field has a real label and a short hint, accepts a decimal comma or stray spaces,
 * is checked when its value is committed (change), keeps what was typed and says what is wrong
 * next to the field; an optional field left empty switches its rule off.
 */
import { DEFAULT_UNITS, type UnitPrefs } from '../data/units';
import { clear, h, uid } from '../ui/dom';
import {
  adjustPolar,
  bestVmg,
  isEdited,
  MAX_EFFICIENCY,
  MIN_EFFICIENCY,
  polarSpeed,
  profilePolar,
  resetPolarEdits,
  resolvePolar,
  setPolarCell,
  type Polar,
  type PolarPrefs
} from './polars';
import { limitFromInput, limitShown, windText, windUnit } from './route-wind';
import { MAX_MAX_WIND_KN, MIN_MAX_WIND_KN } from './routing/departures';

const SVG = 'http://www.w3.org/2000/svg';
const frNum = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });

/** A wind of the table in the user's unit; with Beaufort the knots stay beside it, as two columns can share a force. */
const tableWind = (kn: number, units: UnitPrefs) => (units.speed === 'kt' ? `${frNum.format(kn)} nd` : units.speed === 'bft' ? `${windText(kn, units)} (${frNum.format(kn)} nd)` : windText(kn, units));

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
  svg.append(s('text', { x: cx, y: 10, class: 'polar__angle', 'text-anchor': 'middle' }, 'Vent ↓'));
  const w = winds[selectedIndex];
  const vmgText = `À ${tableWind(w, units)} de vent : au près, meilleur cap à ${frNum.format(v.upwind.twa)}° du vent, ${frNum.format(v.upwind.speed)} nd, VMG ${frNum.format(v.upwind.vmg)} nd ; au portant, ${frNum.format(v.downwind.twa)}° du vent, ${frNum.format(v.downwind.speed)} nd, VMG ${frNum.format(v.downwind.vmg)} nd. Aucune vitesse sous ${frNum.format(polar.twa[0])}° du vent.`;
  svg.setAttribute('aria-label', `Polaire ${polar.label}, vitesses en nœuds selon l’angle au vent de 0 à 180°. ${vmgText}`);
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
  if (raw.trim() === '') return spec.optional ? null : `Entrez ${name}.`;
  const v = parseNumber(raw);
  if (!Number.isFinite(v)) return `${spec.label} doit être un nombre.`;
  if (v < spec.min || v > spec.max) return `${spec.label} doit être compris entre ${frNum.format(spec.min)} et ${frNum.format(spec.max)} ${spec.unit}.`;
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
    h('label', { for: id }, spec.label, ' ', h('span.muted.small', null, `(${spec.unit}${spec.optional ? ', facultatif' : ''})`)),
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
  const polarNow = () => adjustPolar(resolvePolar(prefs()), prefs().minTwa);

  const diagramHost = h('div.polar__diagram');
  const tableHost = h('div.polar__table-host');
  const settingsHost = h('div.polar__settings');
  const resetBtn = h('button.btn', { type: 'button', onclick: () => {
    deps.update(resetPolarEdits(prefs()), 'reset');
    refresh();
  } }, 'Rétablir la polaire du profil');
  const status = h('p.muted.small.polar__status', { 'aria-live': 'polite' });

  const viewButtons = (['diagram', 'table'] as const).map((v) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(v === view), tabindex: v === view ? '0' : '-1', onclick: () => select(v) }, v === 'diagram' ? 'Diagramme' : 'Tableau'));
  const viewGroup = h('div.segmented.polar__views', { role: 'radiogroup', 'aria-label': 'Affichage de la polaire' }, ...viewButtons);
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
          h('label.field', { for: selId }, 'Vent mis en avant', sel),
          legend,
          h('p.polar__keys.small', null, h('span', { class: 'polar__key polar__key--up', 'aria-hidden': 'true' }), ' meilleur VMG au près', h('br'), h('span', { class: 'polar__key polar__key--down', 'aria-hidden': 'true' }), ' meilleur VMG au portant')
        )
      ),
      h('p.small.polar__vmg-text', null, info.vmgText),
      h('p.muted.small', null, 'Vitesses de la table, avant rendement. La zone grisée est la zone où le bateau ne remonte pas.')
    );
  }

  function renderTable() {
    clear(tableHost);
    const p = prefs();
    const polar = resolvePolar(p);
    const base = profilePolar(p);
    const msg = h('p.pro__error.small', { role: 'alert', hidden: true });
    const head = h('tr', null, h('th', { scope: 'col' }, `Angle (°) \\ vent${units().speed === 'bft' ? '' : ` (${windUnit(units())})`}`), ...polar.tws.map((w) => h('th', { scope: 'col' }, units().speed === 'bft' ? tableWind(w, units()) : tableWind(w, units()).replace(/\s?\D+$/, ''))));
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
            'aria-label': `Vitesse à ${frNum.format(a)}° du vent, ${units().speed === 'kt' ? `${frNum.format(w)} nœuds` : tableWind(w, units())} de vent, en nœuds${edited ? ' (modifiée)' : ''}`,
            class: edited ? 'polar__cell--edited' : undefined
          });
          const commit = () => {
            const raw = input.value;
            const spec = { label: 'La vitesse', min: 0, max: 60, unit: 'nd', optional: false };
            const message = fieldError(spec, raw);
            input.toggleAttribute('aria-invalid', message !== null);
            msg.textContent = message ? `Case ${frNum.format(a)}° / ${tableWind(w, units())} : ${message}` : '';
            msg.hidden = message === null;
            if (message) return;
            const next = setPolarCell(prefs(), resolvePolar(prefs()), i, j, parseNumber(raw));
            if (next === prefs()) return;
            deps.update(next, 'cell');
            const changed = Math.abs(resolvePolar(prefs()).speeds[i][j] - profilePolar(prefs()).speeds[i][j]) > 1e-9;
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
      h('p.muted.small', null, 'Modifiez une case pour corriger la polaire à votre bateau : les cases changées sont soulignées. Le calcul suivant utilisera vos valeurs.'),
      h('div.polar__scroll', { tabindex: '0', role: 'region', 'aria-label': 'Tableau de la polaire, défilement horizontal' }, h('table.data-table.polar__grid', null, h('caption.sr-only', null, `Polaire ${polar.label} : vitesse en nœuds selon l’angle et la force du vent`), h('thead', null, head), h('tbody', null, ...rows))),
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
      h('h4.polar__group', null, 'Rendement'),
      pct('effUpwind', 'Rendement au près', 'Se multiplie au rendement global, plein effet à 60° du vent ou moins.'),
      pct('effDownwind', 'Rendement au portant', 'Plein effet à 120° du vent ou plus ; neutre au travers.'),
      h('h4.polar__group', null, 'Vent fort'),
      numberField({ label: 'Ris : vent au-delà de', hint: 'Laissez vide pour ne rien réduire.', unit: windUnit(u), min: limitShown(MIN_MAX_WIND_KN, u), max: limitShown(MAX_MAX_WIND_KN, u), optional: true, value: p.reefTws === null || u.speed === 'kt' ? p.reefTws : limitShown(p.reefTws, u), onCommit: (v) => set({ reefTws: v === null ? null : limitFromInput(v, u) }) }),
      numberField({ label: 'Vitesse sous ris, en pourcentage de la polaire', hint: '80 % : au-delà du seuil, vitesse × 0,8.', unit: '%', min: 30, max: 100, value: Math.round(p.reefFactor * 100), onCommit: (v) => set({ reefFactor: (v ?? 80) / 100 }) }),
      h('h4.polar__group', null, 'Manœuvres'),
      numberField({ label: 'Angle de virement minimum', hint: 'Vide : l’angle le plus serré de la polaire. Ne peut qu’élargir la zone interdite.', unit: '°', min: 20, max: 90, optional: true, value: p.minTwa, onCommit: (v) => set({ minTwa: v }) }),
      numberField({ label: 'Temps perdu par virement', unit: 's', min: 0, max: 600, value: p.tackLossS, onCommit: (v) => set({ tackLossS: v ?? 0 }) }),
      numberField({ label: 'Temps perdu par empannage', unit: 's', min: 0, max: 600, value: p.gybeLossS, onCommit: (v) => set({ gybeLossS: v ?? 0 }) }),
      h('h4.polar__group', null, 'Moteur'),
      numberField({ label: 'Moteur si la vitesse est inférieure à', hint: 'Vide : le moteur n’est jamais utilisé.', unit: 'nd', min: 0.5, max: 15, optional: true, value: p.motorBelowKn, onCommit: (v) => set({ motorBelowKn: v }) }),
      numberField({ label: 'Vitesse au moteur', unit: 'nd', min: 1, max: 30, value: p.motorKn, onCommit: (v) => set({ motorKn: v ?? 5 }) }),
      numberField({ label: 'Vitesse minimale avant calme', hint: 'En dessous, sans moteur, le calcul s’arrête.', unit: 'nd', min: 0.05, max: 2, value: p.minAlongKn, onCommit: (v) => set({ minAlongKn: v ?? 0.2 }) }),
      h('h4.polar__group', null, 'Marge'),
      numberField({ label: 'Marge de sécurité sur l’heure d’arrivée', hint: 'S’ajoute à la durée calculée ; l’arrivée sans marge reste affichée.', unit: '%', min: 0, max: 50, value: p.marginPct, onCommit: (v) => set({ marginPct: v ?? 0 }) }),
      h('p.muted.small', null, 'Source du vent : un modèle à 10 m au-dessus de la mer, pas le vent en tête de mât, en général plus fort. Réglez le rendement si votre polaire est établie en tête de mât.')
    );
  }

  function syncEdited() {
    const edited = isEdited(prefs());
    status.textContent = edited ? 'Polaire modifiée par vos soins.' : '';
    resetBtn.hidden = !edited;
  }

  function refresh() {
    clear(root);
    syncEdited();
    root.append(
      h('summary', null, 'Polaire et réglages avancés'),
      h('div.polar__body', null, viewGroup, status, diagramHost, tableHost, resetBtn, h('details.polar__pro', null, h('summary', null, 'Réglages avancés (rendement, ris, manœuvres, moteur, marge)'), settingsHost))
    );
    renderDiagram();
    renderTable();
    renderSettings();
    select(view);
  }
  refresh();
  return { root, refresh };
}
