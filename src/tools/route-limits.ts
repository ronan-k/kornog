/**
 * The sailor's limits inside the route panel: the very ones of the « Quand sortir ? » tab (same settings), so
 * that a departure is never judged on other limits than the ones the sailor set.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { convert, unitLabel, type UnitKind } from '../data/units';
import { DEFAULT_WINDOW_LIMITS, type WindowLimits } from '../panels/window';
import { limitToBase } from '../panels/window-tab';
import { h, uid } from '../ui/dom';
import { limitsText } from './departure-view';
import { departureLimits } from './routing/departures';

type Key = 'windMin' | 'windMax' | 'gustMax' | 'waveMax';
const FIELDS: { key: Key; label: string; kind: UnitKind; step: string }[] = [
  { key: 'windMin', label: L('Vent moyen min', 'Min mean wind'), kind: 'speed', step: '1' },
  { key: 'windMax', label: L('Vent moyen max', 'Max mean wind'), kind: 'speed', step: '1' },
  { key: 'gustMax', label: L('Rafales max', 'Max gusts'), kind: 'speed', step: '1' },
  { key: 'waveMax', label: L('Vagues max', 'Max waves'), kind: 'waveHeight', step: '0.1' }
];

export interface LimitFields {
  root: HTMLElement;
  /** Show the settings again: they may have changed elsewhere, or the units have. */
  sync: () => void;
  /** Back to the default limits, nobody's choice. */
  reset: () => void;
  /** Open the fold they are in and put the focus on the first. */
  open: () => void;
}

export function createLimitFields(ctx: Pick<AppContext, 'settings'>): LimitFields {
  const summary = h('p.route__limits-now');
  const save = (patch: Partial<WindowLimits>) => {
    ctx.settings.update({ window: { ...ctx.settings.get().window, ...patch } });
    sync();
  };
  const fields = FIELDS.map((spec) => {
    const id = uid(`route-limit-${spec.key}`);
    const input = h('input.input', { id, type: 'number', inputmode: 'decimal', min: '0', step: spec.step });
    const unit = h('span');
    input.addEventListener('change', () => {
      const v = Number(input.value.replace(',', '.'));
      if (input.value.trim() === '' || !Number.isFinite(v) || v < 0) return sync();
      save({ [spec.key]: limitToBase(spec.key, v, spec.kind, ctx.settings.get().units) });
    });
    return { spec, input, unit, el: h('div.field', null, h('label', { for: id }, spec.label, ' (', unit, ')'), input) };
  });
  const day = h('input', { type: 'checkbox' });
  day.addEventListener('change', () => save({ daylightOnly: day.checked }));

  function sync() {
    const { window: l, windowChosen, units } = ctx.settings.get();
    for (const { spec, input, unit } of fields) {
      input.value = String(Math.round(convert(l[spec.key], spec.kind, units) * 10) / 10);
      unit.textContent = unitLabel(spec.kind, units);
    }
    day.checked = l.daylightOnly;
    summary.textContent = L(`${windowChosen ? 'Vos limites' : 'Limites par défaut'} : ${limitsText(departureLimits(l), units)}`, `${windowChosen ? 'Your limits' : 'Default limits'}: ${limitsText(departureLimits(l), units)}`);
  }

  const root = h(
    'section.route__limits',
    { 'aria-label': L('Limites de sortie', 'Limits for going out') },
    summary,
    h('div.route__limit-grid', null, ...fields.map((f) => f.el)),
    h('label.route__daylight', null, day, h('span', null, L('De jour uniquement', 'Daylight only'))),
    h('p.muted.small', null, L('Ce sont les limites de l’onglet « Quand sortir ? » d’un lieu : les changer ici les change aussi là-bas. À adapter au bateau, au plan d’eau et à l’équipage.', 'These are the limits of a place’s “When to go?” tab: changing them here changes them there too. Adapt them to the boat, the waters and the crew.'))
  );
  sync();
  return {
    root,
    sync,
    reset: () => {
      ctx.settings.update({ window: { ...DEFAULT_WINDOW_LIMITS } });
      ctx.settings.update({ windowChosen: false });
    },
    open: () => {
      root.closest('details')?.setAttribute('open', '');
      root.scrollIntoView?.({ block: 'center' });
      fields[0].input.focus({ preventScroll: true });
    }
  };
}
