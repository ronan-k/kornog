/**
 * A standard course that no longer fits what the sailor said: laid before the line, on a wind that
 * has moved since, or with settings changed under way. Told, with one tap to lay it again; nothing
 * here moves a course by itself.
 */
import { L } from '../i18n';
import { angleDiff } from '../tools/nav-math';
import { h } from '../ui/dom';
import { TEMPLATES } from './course';
import type { RaceData } from './store';
import { button, deg3 } from './ui-parts';
import type { RaceUi } from './ui-types';

/** From here a committee moves its windward mark; under it, wind breathes that much. */
export const MOVED_DEG = 10;

export type RelayReason = 'line' | 'settings' | 'wind';

export function relayReason({ laid, wind, line }: Pick<RaceData, 'laid' | 'wind' | 'line'>): RelayReason | null {
  if (!laid || !wind) return null;
  if (!laid.onLine && line.pin && line.committee) return 'line';
  // A coastal course is a finish and marks placed by hand: neither wind nor length lays it
  if (laid.id === 'cotier') return null;
  if (laid.pending) return 'settings';
  const on = laid.kept ?? laid.twd;
  return on !== null && Math.abs(angleDiff(on, wind.twd)) >= MOVED_DEG ? 'wind' : null;
}

/** `lay` puts the course back, and says whether it could. */
export function createRelay(ui: RaceUi, lay: () => boolean, id = 'race-relay'): { el: HTMLElement; update: (offered: boolean) => RelayReason | null } {
  const { session } = ui;
  const text = h('span');
  const go = button('', () => {
    if (lay()) ui.say(session.line ? L('Parcours reposé sur la ligne.', 'Course laid on the line.') : L('Parcours reposé.', 'Course laid again.'));
  }, { testId: `${id}-go` });
  const keep = button(L('Le garder', 'Keep it'), () => session.keepCourse(), { testId: `${id}-keep` });
  const el = h('div.race-alert', { hidden: true, role: 'status', 'data-testid': id }, text, h('div.race-row', null, go, keep));
  return {
    el,
    update(offered) {
      const { laid, wind } = session.data;
      const why = offered ? relayReason(session.data) : null;
      el.hidden = why === null;
      if (!why || !laid || !wind) return null;
      const said =
        why === 'line'
          ? L(`Parcours ${TEMPLATES[laid.id]} posé avant que la ligne soit prise.`, `${TEMPLATES[laid.id]} course laid before the line was taken.`)
          : why === 'settings'
            ? L('Réglages changés après le départ : le parcours n’a pas bougé.', 'Settings changed after the start: the course has not moved.')
            : L(`Parcours posé sur ${deg3(laid.twd!)}, vent actuel ${deg3(wind.twd)}.`, `Course laid on ${deg3(laid.twd!)}, wind now ${deg3(wind.twd)}.`);
      if (text.textContent !== said) text.textContent = said;
      const label = session.line ? L('Le reposer sur la ligne', 'Lay it again on the line') : L('Le reposer', 'Lay it again');
      if (go.textContent !== label) go.textContent = label;
      keep.hidden = why === 'line';
      return why;
    }
  };
}
