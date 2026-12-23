/**
 * « Réglages avancés »: the one fold of a menu, always its last thing. It holds what most sailors
 * never change; closed, it says how many settings are not the default ones.
 */
import '../styles/advanced.css';
import { L } from '../i18n';
import { h } from './dom';

export interface AdvancedOptions {
  testid?: string;
  /** How many settings inside are not the default ones. */
  changed?: () => number;
  /** Puts the defaults back, and shows them in the fields. */
  reset?: () => void;
}

export interface AdvancedFold {
  root: HTMLDetailsElement;
  /** Count again: a setting changed elsewhere. Changes made inside are counted by themselves. */
  sync: () => void;
  /** Unfold and put the focus on this setting. */
  open: (setting?: HTMLElement) => void;
}

/** How many of these keys do not hold their default value; a unit converted there and back is no change. */
export function differing<T extends object>(now: T, defaults: T, keys: readonly (keyof T)[]): number {
  return keys.filter((k) => {
    const [a, b] = [now[k], defaults[k]];
    return typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) > 0.005 : a !== b;
  }).length;
}

export function advancedFold({ testid, changed = () => 0, reset }: AdvancedOptions, ...content: (Node | null)[]): AdvancedFold {
  const count = h('span.advanced__count');
  const summary = h('summary', null, h('span', null, L('Réglages avancés', 'Advanced settings'), count));
  const back = h('button.btn.advanced__reset', { type: 'button', hidden: true, onclick: () => {
    reset?.();
    sync();
    summary.focus();
  } }, L('Revenir aux réglages par défaut', 'Back to the default settings'));
  const root = h('details.advanced', { 'data-testid': testid }, summary, h('div.advanced__body', null, content, back)) as HTMLDetailsElement;
  function sync(): void {
    const n = changed();
    const said = n ? L(` · ${n}\u00a0modifié${n > 1 ? 's' : ''}`, ` · ${n}\u00a0changed`) : '';
    if (count.textContent !== said) count.textContent = said;
    back.hidden = !n || !reset;
  }
  // After the handlers of the fields themselves; the arrows of a radio group send no click
  for (const kind of ['change', 'click', 'keyup'] as const) root.addEventListener(kind, sync);
  root.addEventListener('toggle', sync);
  sync();
  return {
    root,
    sync,
    open: (setting = summary) => {
      root.open = true;
      setting.scrollIntoView?.({ block: 'center' });
      setting.focus({ preventScroll: true });
    }
  };
}
