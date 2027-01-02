/**
 * The next mark, said from the leg screen at the moment it is known: nobody lays a course ahead of
 * the fleet. A touch on the map, or a bearing with its distance when someone knows it.
 */
import { L } from '../i18n';
import { h } from '../ui/dom';
import { bearingTo, distanceM, offset } from './plane';
import { hasTwoEnds, markTarget } from './course';
import { KM_PER_NM } from '../tools/geo';
import { button, choice, deg3, num, stepper } from './ui-parts';
import type { RaceUi } from './ui-types';

const NM = KM_PER_NM * 1000;

export function createNextMark(ui: RaceUi): { el: HTMLElement; refresh: () => void; close: () => void } {
  const { session } = ui;
  const mark = () => session.data.course.marks[session.data.leg];
  /** As typed: the boat moves, what was announced does not. */
  let brg: number | null = null;
  let distNm: number | null = null;

  const boat = () => session.snapshot().boat;
  const apply = () => {
    if (brg === null) return;
    const from = boat();
    if (distNm !== null && from) session.setNextMark({ at: offset(from, brg, distNm * NM) });
    else session.setNextMark({ brg });
  };

  const bearing = stepper({
    label: L('Cap vrai vers la bouée', 'True bearing to the mark'),
    get: () => brg,
    initial: () => Math.round(session.data.wind?.twd ?? 0),
    set: (v) => ((brg = v), apply()),
    step: 1,
    bigStep: 10,
    wrap: true,
    format: deg3,
    testId: 'race-next-bearing'
  });
  const distance = stepper({
    label: L('Distance, si on la connaît', 'Distance, if known'),
    get: () => distNm,
    initial: () => 0.5,
    set: (v) => ((distNm = v), (brg ??= Math.round(session.data.wind?.twd ?? 0)), bearing.refresh(), apply()),
    step: 0.05,
    bigStep: 0.5,
    min: 0.05,
    max: 100,
    format: (v) => `${num(v, 2)} NM`,
    testId: 'race-next-distance'
  });
  const side = choice<'port' | 'starboard'>(L('Côté de passage', 'Rounding side'), [['port', L('À laisser à bâbord', 'Leave to port')], ['starboard', L('À tribord', 'To starboard')]], () => mark()?.side ?? 'port', (v) => session.setNextMark({ side: v }));

  const onMap = button(L('Placer sur la carte', 'Place on the map'), () => {
    ui.pick(L('Touchez la prochaine bouée.', 'Tap the next mark.'), (p) => {
      brg = distNm = null;
      session.setNextMark({ at: p });
      fill();
      return false;
    });
  }, { testId: 'race-next-map' });
  const cancel = button(L('Annuler', 'Cancel'), () => {
    session.undoNextMark();
    close();
  }, { testId: 'race-next-undo' });
  const done = button(L('Terminé', 'Done'), () => close(), { testId: 'race-next-done' });

  const sideRow = h('div', null, side.el);
  const panel = h('div.race-next', { hidden: true, 'data-testid': 'race-next-panel' }, ui.hasMap ? h('div.race-row', null, onMap) : null, bearing.el, distance.el, sideRow, h('div.race-row', null, cancel, done));
  const opener = button('', () => {
    session.keepNextMark();
    brg = distNm = null;
    panel.hidden = false;
    opener.hidden = true;
    fill();
  }, { testId: 'race-next-set' });
  const el = h('div.race-next-block', null, h('div.race-row', null, opener), panel);

  /** The fields start from what is already known of the mark. */
  function fill(): void {
    const m = mark();
    const from = boat();
    const to = m ? markTarget(m) : null;
    if (brg === null && m?.brg !== undefined) brg = m.brg;
    else if (brg === null && to && from) {
      brg = Math.round(bearingTo(from, to));
      distNm = distanceM(from, to) / NM;
    }
    bearing.refresh();
    distance.refresh();
    refresh();
  }

  function refresh(): void {
    const m = mark();
    opener.textContent = m && (m.at || m.brg !== undefined) ? L('Corriger la bouée', 'Correct the mark') : L('Prochaine bouée', 'Next mark');
    sideRow.hidden = m !== undefined && hasTwoEnds(m.kind);
    side.refresh();
    // A finish or a gate has two ends: they are placed in the course screen
    opener.hidden = !panel.hidden || (m !== undefined && hasTwoEnds(m.kind));
  }

  function close(): void {
    session.keepNextMark();
    panel.hidden = true;
    refresh();
  }

  return { el, refresh, close };
}
