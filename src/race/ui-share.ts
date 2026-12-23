/**
 * The course passed from one crew to the next: a block to send it (link or QR code) and the window
 * that shows a course received, to be read and checked before it replaces anything.
 */
import { L, LOCALE } from '../i18n';
import { safeStorage } from '../state/storage';
import { h } from '../ui/dom';
import { courseName, hasTwoEnds, MARK_KINDS, type CourseMark } from './course';
import { courseUrl, decodeCourse, encodeCourse, MAX_NOTES, type SharedCourse } from './link';
import { qrCode, qrPath } from './qr';
import { saveCourse } from './store';
import { block, button, dayTime, note, svg } from './ui-parts';
import type { RaceUi } from './ui-types';

const dateTime = (ms: number) => new Date(ms).toLocaleString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const version = (c: SharedCourse) => L(`Version ${c.rev}, écrite le ${dateTime(c.writtenAt)}`, `Version ${c.rev}, written on ${dateTime(c.writtenAt)}`);
const title = (c: { name: string }) => courseName(c.name) || L('Parcours sans nom', 'Unnamed course');
const CHECK = () => L('Vérifiez avec les instructions de course\u00a0: ce parcours vient d’un équipage, pas du comité.', 'Check it against the sailing instructions: this course comes from a crew, not from the race committee.');

/** Escape is for the window (the browser closes it): behind it, the race stays. */
const keepEscape = (dialog: HTMLElement) => dialog.addEventListener('keydown', (e) => e.key === 'Escape' && e.stopPropagation());

/** « Bouée au vent, à laisser à bâbord » */
function markText(m: CourseMark): string {
  const side = hasTwoEnds(m.kind) ? '' : m.side === 'port' ? L(', à laisser à bâbord', ', leave to port') : L(', à laisser à tribord', ', leave to starboard');
  const placed = m.at && (!hasTwoEnds(m.kind) || m.at2) ? '' : L(' (à placer)', ' (to be placed)');
  return `${MARK_KINDS[m.kind]}${side}${placed}`;
}

/** Races are sailed without outside help: from five minutes before the gun to the finish, nothing is passed on. */
const QUIET_MS = 5 * 60_000;
const racing = (ui: RaceUi): boolean => {
  const { phase, data } = ui.session;
  return phase === 'racing' || (phase === 'countdown' && data.timer.gunAt! - Date.now() <= QUIET_MS);
};

export function createShare(ui: RaceUi): { el: HTMLElement; refresh: () => void } {
  const { session } = ui;
  const notes = h('textarea.race-input.race-share-notes', {
    rows: '2',
    maxlength: String(MAX_NOTES),
    'aria-label': L('Consignes jointes au parcours', 'Notes sent with the course'),
    placeholder: L('Canal VHF, consignes…', 'VHF channel, notes…'),
    'data-testid': 'race-notes',
    onchange: () => session.setNotes(notes.value.trim())
  });
  const what = h('p.race-note', { 'data-testid': 'race-share-what' });

  const make = (): { course: SharedCourse; url: string } => {
    if (notes.value.trim() !== session.data.notes) session.setNotes(notes.value.trim());
    const course = session.share();
    return { course, url: courseUrl(encodeCourse(course), location.href) };
  };
  const send = button(L('Envoyer le lien', 'Send the link'), async () => {
    const { course, url } = make();
    const text = `${title(course)}${course.startAt === null ? '' : `, ${dateTime(course.startAt)}`}`;
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: text, text, url });
      else {
        await navigator.clipboard.writeText(url);
        ui.say(L('Lien du parcours copié.', 'Link to the course copied.'));
      }
    } catch (e) {
      // Closing the share sheet is not a failure
      if ((e as Error).name !== 'AbortError') ui.say(L('Le navigateur refuse de partager\u00a0: montrez le QR code.', 'The browser refuses to share: show the QR code.'));
    }
  }, { cls: 'race-btn--main', testId: 'race-share-link' });

  const picture = h('div.race-qr__code');
  const heading = h('h2.race-dialog__title', { id: 'race-qr-title' });
  const about = h('p.race-note');
  const dialog = h('dialog.race-dialog', { 'aria-labelledby': 'race-qr-title', 'data-testid': 'race-qr' }, heading, about, picture, note(L('L’autre équipage le lit avec l’appareil photo de son téléphone. Il lui faut le réseau si Kornog n’y est pas encore.', 'The other crew reads it with their phone camera. They need a network if Kornog is not on it yet.')), button(L('Fermer', 'Close'), () => dialog.close()));
  keepEscape(dialog);
  const show = button(L('Montrer le QR code', 'Show the QR code'), () => {
    const { course, url } = make();
    const code = qrCode(url);
    if (!code) {
      ui.say(L('Trop long pour un QR code\u00a0: raccourcissez les consignes, ou envoyez le lien.', 'Too long for a QR code: shorten the notes, or send the link.'));
      return;
    }
    heading.textContent = title(course);
    about.textContent = version(course);
    const size = code.length + 8;
    picture.replaceChildren(svg('svg', { viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': L('QR code du parcours', 'QR code of the course'), 'shape-rendering': 'crispEdges' }, svg('path', { d: qrPath(code) })));
    dialog.showModal();
  }, { testId: 'race-share-qr' });

  const el = h(
    'div',
    null,
    block(L('Partager le parcours', 'Share the course'), what, notes, h('div.race-row', null, send, show), note(L('Partagez avant ou après la course, jamais pendant\u00a0: les règles peuvent interdire l’aide extérieure (RCV 41).', 'Share before or after the race, never during it: the rules may forbid outside help (RRS 41).'))),
    dialog
  );
  return {
    el,
    refresh() {
      const { course, plannedAt, notes: kept } = session.data;
      if (document.activeElement !== notes) notes.value = kept;
      const quiet = racing(ui);
      const none = course.marks.length === 0;
      send.disabled = show.disabled = quiet || none;
      const n = course.marks.length;
      what.textContent = quiet
        ? L('Course en cours\u00a0: le partage reviendra après l’arrivée.', 'Race under way: sharing comes back after the finish.')
        : none
          ? L('Posez d’abord le parcours.', 'Lay the course first.')
          : L(`Le lien contient ${n} marque${n > 1 ? 's' : ''}${session.line ? ', la ligne' : ''}${plannedAt !== null && plannedAt > Date.now() ? `, le départ (${dayTime(plannedAt)})` : ''} et vos consignes. Il s’ouvre prêt à partir.`, `The link holds ${n} mark${n > 1 ? 's' : ''}${session.line ? ', the line' : ''}${plannedAt !== null && plannedAt > Date.now() ? `, the start (${dayTime(plannedAt)})` : ''} and your notes. It opens ready to start.`);
    }
  };
}

/** Shows the course of a link; `taken` once the sailor has accepted it. */
export function createReceived(ui: RaceUi, taken: () => void): { el: HTMLElement; read: (code: string) => string | null } {
  const { session } = ui;
  const body = h('div.race-dialog__body');
  const el = h('dialog.race-dialog', { 'aria-labelledby': 'race-received-title', 'data-testid': 'race-received' }, body);
  keepEscape(el);

  function accept(c: SharedCourse): void {
    const old = session.data.course;
    // Nothing laid by hand is lost: it goes to « Mes parcours »
    const kept = old.marks.length > 0 && !session.sameCourse(c);
    const name = courseName(old.name) || L(`Parcours remplacé le ${dateTime(Date.now())}`, `Course replaced on ${dateTime(Date.now())}`);
    const ok = !kept || saveCourse(safeStorage(), { ...old, name });
    session.receive(c);
    el.close();
    taken();
    ui.say(!kept ? L('Parcours reçu, prêt à partir.', 'Course received, ready to start.') : ok ? L(`Parcours reçu. L’ancien est dans « Mes parcours » (${name}).`, `Course received. The old one is in “My courses” (${name}).`) : L('Parcours reçu. L’ancien n’a pas pu être gardé.', 'Course received. The old one could not be kept.'));
  }

  function paint(c: SharedCourse): void {
    const mine = session.data.shared;
    const busy = session.phase === 'countdown' || session.phase === 'racing';
    const older = mine !== null && session.data.course.name === c.name && mine.at > c.writtenAt;
    body.replaceChildren(
      ...[
        h('h2.race-dialog__title', { id: 'race-received-title' }, title(c)),
        h('p.race-note', { 'data-testid': 'race-received-version' }, version(c)),
        older ? h('p.race-dialog__warn', null, L(`Vous avez déjà une version plus récente, du ${dateTime(mine.at)}.`, `You already have a newer version, of ${dateTime(mine.at)}.`)) : null,
        h('p.race-dialog__start', null, c.startAt === null ? L('Heure de départ non donnée', 'No start time given') : L(`Départ ${dateTime(c.startAt)}${c.startAt < Date.now() ? ' (passé)' : ''}`, `Start ${dateTime(c.startAt)}${c.startAt < Date.now() ? ' (past)' : ''}`)),
        h('ol.race-dialog__marks', null, c.marks.map((m) => h('li', null, markText(m)))),
        c.line ? null : h('p.race-note', null, L('Sans la ligne de départ\u00a0: relevez-la sur place.', 'Without the start line: take it on site.')),
        c.notes ? h('p.race-dialog__notes', { 'data-testid': 'race-received-notes' }, c.notes) : null,
        h('p.race-dialog__warn', null, CHECK()),
        busy ? h('p.race-note', null, L('Une régate est en cours\u00a0: ce parcours ne peut pas la remplacer. Rouvrez le lien après l’arrivée.', 'A race is under way: this course cannot replace it. Open the link again after the finish.')) : button(L('Prendre ce parcours', 'Use this course'), () => accept(c), { cls: 'race-btn--main', testId: 'race-received-take' }),
        button(busy ? L('Fermer', 'Close') : L('Ignorer', 'Ignore'), () => el.close(), { testId: 'race-received-ignore' })
      ].filter((x) => x !== null)
    );
  }

  return {
    el,
    read(code) {
      const r = decodeCourse(code);
      if (!r.ok) return r.error;
      paint(r.course);
      if (!el.open) el.showModal();
      return null;
    }
  };
}
