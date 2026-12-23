/** The results of a route side by side, as travel options: one card each, the one shown is pressed. */
import { L } from '../i18n';
import { clear, h } from '../ui/dom';

export type ChoiceId = 'fast' | 'short' | 'best';

export interface Choice {
  id: ChoiceId;
  title: string;
  state: 'idle' | 'working' | 'ready' | 'failed';
  /** The figure compared: the duration, or the time to leave. */
  main?: string;
  detail?: string;
  /** Against the sailor's limits; absent when not judged. */
  fits?: boolean;
  note?: string;
}

export interface Choices {
  root: HTMLElement;
  show(choices: Choice[], chosen: ChoiceId): void;
}

export function createChoices(onChoose: (id: ChoiceId) => void): Choices {
  const root = h('div.route-choices', { role: 'group', 'aria-label': L('Routes proposées', 'Routes offered'), hidden: true });
  return {
    root,
    show(choices, chosen) {
      const held = root.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.choice : undefined;
      clear(root);
      root.hidden = choices.length === 0;
      root.append(
        ...choices.map((c) =>
          h(
            'button.route-choice',
            { type: 'button', 'aria-pressed': String(c.id === chosen), 'aria-busy': c.state === 'working' ? 'true' : undefined, dataset: { choice: c.id, state: c.state }, onclick: () => onChoose(c.id) },
            h('span.route-choice__title', null, c.title),
            h('span.route-choice__main', null, c.state === 'working' ? L('Calcul…', 'Calculating…') : (c.main ?? '—')),
            c.detail && c.state !== 'working' ? h('span.route-choice__detail', null, c.detail) : null,
            c.note && c.state !== 'working' ? h('span.route-choice__note', { class: c.fits === undefined ? undefined : c.fits ? 'route-choice__note--fits' : 'route-choice__note--over' }, c.note) : null
          )
        )
      );
      if (held) root.querySelector<HTMLElement>(`[data-choice="${held}"]`)?.focus({ preventScroll: true });
    }
  };
}
