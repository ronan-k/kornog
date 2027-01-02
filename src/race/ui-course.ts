/** Course screen: templates, marks with their side and order, legs, and courses kept for another day. */
import { L, LOCALE } from '../i18n';
import { safeStorage } from '../state/storage';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { KM_PER_NM, type LatLon } from '../tools/geo';
import { courseLegs, courseName, hasTwoEnds, MARK_KINDS, newMark, POINTS_OF_SAIL, sailHint, TEMPLATES, patchMark, type CourseMark, type Leg, type MarkKind, type TemplateId } from './course';
import { offset } from './plane';
import { deleteCourse, loadCourses, saveCourse } from './store';
import { createRelay } from './ui-relay';
import { createShare } from './ui-share';
import { block, button, choice, deg3, distanceText, holdButton, note, num, stepper } from './ui-parts';
import type { RaceUi, RaceView } from './ui-types';

const NM = KM_PER_NM * 1000;

export function createCourseView(ui: RaceUi): RaceView {
  const { session } = ui;
  const storage = safeStorage();
  let open: string | null = null;
  // The settings of the course laid, when there is one
  let beatNm = session.data.laid ? session.data.laid.beatM / NM : 0.8;
  let laps = session.data.laid?.laps ?? 2;

  const course = () => session.data.course;
  const update = (marks: CourseMark[], name = course().name) => session.setCourse({ name, marks });
  const change = (id: string, patch: Partial<CourseMark>) => update(patchMark(course().marks, id, patch));

  /* ---------- templates ---------- */
  /** Before the line is taken: 100 m square to the wind where the race is held. Only to lay a course, never kept as the line. */
  const standInLine = () => {
    const twd = session.data.wind?.twd ?? 0;
    const fix = ui.live.state.fix;
    const at = fix ? { lat: fix.lat, lon: fix.lon } : ui.place();
    return at && { pin: offset(at, twd - 90, 50), committee: offset(at, twd + 90, 50) };
  };
  const missing = h('p.race-note', { role: 'status' });
  const apply = (id: TemplateId) => {
    const wind = session.data.wind;
    if (!wind) {
      missing.textContent = L('Donnez d’abord le vent (onglet Vent) : les parcours types s’orientent dessus.', 'Enter the wind first (Wind tab): the standard courses are set to it.');
      return;
    }
    const line = session.line ?? standInLine();
    if (!line) return;
    missing.textContent = session.line ? '' : L('Ligne pas encore relevée : le parcours part de votre position. L’écran Départ proposera de le reposer dès que la ligne sera prise.', 'Start line not taken yet: the course starts from your position. The Start screen will offer to lay it again once you have the line.');
    session.lay(id, beatNm * NM, laps, line);
    ui.say(L(`Parcours ${TEMPLATES[id]} posé.`, `${TEMPLATES[id]} course laid.`));
    ui.fit();
  };
  const relay = createRelay(ui, () => {
    const done = session.layAgain(standInLine());
    if (done) ui.fit();
    return done;
  }, 'race-course-relay');
  /** Length or laps touched: the course already laid follows at once. */
  const resize = () => session.resize(beatNm * NM, laps, standInLine());
  const templates = h('div.race-row', null, (Object.keys(TEMPLATES) as TemplateId[]).map((id) => button(TEMPLATES[id], () => apply(id), { testId: `race-template-${id}` })));
  const beat = stepper({ label: L('Longueur du premier bord de près', 'Length of the first beat'), get: () => beatNm, set: (v) => ((beatNm = v), resize()), step: 0.1, min: 0.1, max: 10, format: (v) => `${num(v, 1)} NM` });
  const rounds = stepper({ label: L('Tours', 'Laps'), get: () => laps, set: (v) => ((laps = v), resize()), step: 1, min: 1, max: 6, format: (v) => String(v) });

  /* ---------- marks ---------- */
  const list = h('ol.race-marks', { 'data-testid': 'race-marks' });
  const total = h('p.race-note');

  const place = (m: CourseMark) => {
    const two = hasTwoEnds(m.kind);
    let first = true;
    ui.pick(two ? L(`Touchez le bout gauche puis le bout droit : ${MARK_KINDS[m.kind].toLowerCase()}.`, `Tap the left end, then the right end: ${MARK_KINDS[m.kind].toLowerCase()}.`) : L(`Touchez l’emplacement : ${MARK_KINDS[m.kind].toLowerCase()}.`, `Tap the position: ${MARK_KINDS[m.kind].toLowerCase()}.`), (p) => {
      change(m.id, first ? { at: p } : { at2: p });
      const more = two && first;
      first = false;
      return more;
    });
  };
  const here = (m: CourseMark, key: 'at' | 'at2') => {
    const boat = session.snapshot().boat;
    if (boat) change(m.id, { [key]: boat });
    ui.say(boat ? L('Marque placée à la position du bateau.', 'Mark placed at the boat’s position.') : L('Pas de position GPS récente.', 'No recent GPS position.'));
  };

  /** « près, à louvoyer », « largue tribord amure » */
  const sailing = (l: Leg): string => (l.point === POINTS_OF_SAIL.upwind ? L('près, à louvoyer', 'upwind, beating') : l.point === POINTS_OF_SAIL.running ? l.point : L(`${l.point} ${l.twa! > 0 ? 'tribord' : 'bâbord'} amure`, `${l.point} on ${l.twa! > 0 ? 'starboard' : 'port'} tack`));

  const editor = (m: CourseMark, i: number, from: LatLon | null): HTMLElement => {
    const last = course().marks.length - 1;
    const two = hasTwoEnds(m.kind);
    const swap = (d: 1 | -1) => {
      const marks = [...course().marks];
      [marks[i], marks[i + d]] = [marks[i + d], marks[i]];
      update(marks);
    };
    const kind = h('select.race-select', { 'aria-label': L('Type de marque', 'Type of mark'), onchange: () => change(m.id, { kind: kind.value as MarkKind, ...(hasTwoEnds(kind.value as MarkKind) ? { at2: m.at2 ?? null } : { at2: undefined }) }) }, (Object.keys(MARK_KINDS) as MarkKind[]).map((k) => h('option', { value: k, selected: k === m.kind }, MARK_KINDS[k])));
    // As the committee gives it: a bearing and a distance from the mark before
    const now = () => {
      const k = course().marks.findIndex((x) => x.id === m.id);
      const l = courseLegs(course(), session.line, null)[k];
      return l && Number.isFinite(l.distM) ? { bearing: l.bearing, distM: l.distM } : null;
    };
    const move = (p: { bearing?: number; distM?: number }) => {
      // A bearing alone places nothing: no distance is made up
      if (!m.at && p.bearing !== undefined) return change(m.id, { brg: p.bearing });
      const at = { bearing: m.brg ?? session.data.wind?.twd ?? 0, distM: beatNm * NM, ...now(), ...p };
      if (from) change(m.id, { at: offset(from, at.bearing, at.distM) });
    };
    return h(
      'div.race-edit',
      null,
      kind,
      two ? null : choice(L('Côté de passage', 'Rounding side'), [['port', L('À laisser à bâbord', 'Leave to port')], ['starboard', L('À tribord', 'To starboard')]], () => m.side, (side) => change(m.id, { side })).el,
      h('div.race-row', null, ui.hasMap ? button(L('Placer sur la carte', 'Place on the map'), () => place(m)) : null, button(two ? L('Bout gauche : ici', 'Left end: here') : L('Le bateau y est', 'Boat is at the mark'), () => here(m, 'at')), two ? button(L('Bout droit : ici', 'Right end: here'), () => here(m, 'at2')) : null),
      from && !two
        ? h(
            'div',
            null,
            stepper({ label: L('Relèvement vrai depuis la marque d’avant', 'True bearing from the previous mark'), get: () => now()?.bearing ?? course().marks.find((x) => x.id === m.id)?.brg ?? null, initial: () => session.data.wind?.twd ?? 0, set: (v) => move({ bearing: v }), step: 1, bigStep: 10, wrap: true, format: deg3 }).el,
            stepper({ label: L('Distance', 'Distance'), get: () => (now() ? now()!.distM / NM : null), initial: () => beatNm, set: (v) => move({ distM: v * NM }), step: 0.05, bigStep: 1, min: 0.05, max: 100, format: (v) => `${num(v, 2)} NM` }).el
          )
        : null,
      h(
        'div.race-row',
        null,
        i > 0 ? button(L('Avant', 'Earlier'), () => swap(-1), { aria: L('Passer cette marque plus tôt', 'Pass this mark earlier') }) : null,
        i < last ? button(L('Après', 'Later'), () => swap(1), { aria: L('Passer cette marque plus tard', 'Pass this mark later') }) : null,
        holdButton(L('Retirer', 'Remove'), () => update(course().marks.filter((x) => x.id !== m.id)))
      )
    );
  };

  const row = (m: CourseMark, i: number): HTMLElement => {
    const wind = session.data.wind;
    const leg = courseLegs(course(), session.line, wind?.twd ?? null)[i];
    const expanded = open === m.id;
    const side = hasTwoEnds(m.kind) ? '' : m.side === 'port' ? L(', à bâbord', ', to port') : L(', à tribord', ', to starboard');
    const missingEnd = hasTwoEnds(m.kind) && Boolean(m.at) !== Boolean(m.at2);
    const what = !leg.to
      ? m.brg !== undefined
        ? L(`Cap ${deg3(m.brg)} vrai, distance inconnue`, `Bearing ${deg3(m.brg)} true, distance unknown`)
        : L('À placer', 'To be placed')
      : missingEnd
        ? L('Un seul bout placé', 'Only one end placed')
        : Number.isFinite(leg.distM)
          ? L(`${distanceText(leg.distM)} au ${deg3(leg.bearing)} vrai${leg.twa === null ? '' : `, ${sailing(leg)}`}`, `${distanceText(leg.distM)}, bearing ${deg3(leg.bearing)} true${leg.twa === null ? '' : `, ${sailing(leg)}`}`)
          : L('Placée', 'Placed');
    return h(
      'li.race-marks__item',
      { dataset: { active: String(i === session.data.leg && session.phase === 'racing') } },
      h(
        'button.race-marks__head',
        { type: 'button', 'aria-expanded': String(expanded), onclick: () => ((open = expanded ? null : m.id), rebuild()) },
        h('span.race-marks__no', { 'aria-hidden': 'true' }, String(i + 1)),
        h('span.race-marks__text', null, h('strong', null, `${MARK_KINDS[m.kind]}${side}`), h('span', null, what), leg.twa === null ? null : h('span.race-marks__sail', null, legSail(leg.twa, wind?.twsKn ?? null))),
        icon(ICONS.chevron)
      ),
      expanded ? editor(m, i, leg.from) : null
    );
  };
  const add = (kind: MarkKind) => {
    const m = newMark(kind, null, hasTwoEnds(kind) ? null : undefined);
    const marks = [...course().marks];
    // New marks go before the finish
    const end = marks[marks.length - 1]?.kind === 'finish' && kind !== 'finish' ? marks.length - 1 : marks.length;
    marks.splice(end, 0, m);
    open = m.id;
    update(marks);
    if (ui.hasMap) place(m);
  };
  const adders = h('div.race-row', null, button(L('Ajouter une marque', 'Add a mark'), () => add('waypoint'), { testId: 'race-add-mark' }), button(L('Une porte', 'A gate'), () => add('gate')), button(L('Une arrivée', 'A finish'), () => add('finish')));

  /* ---------- saved courses ---------- */
  const saved = h('div.race-saved');
  const name = h('input.race-input', { type: 'text', maxlength: '40', 'aria-label': L('Nom du parcours', 'Course name'), placeholder: L('Nom du parcours', 'Course name') });
  const keep = button(L('Enregistrer', 'Save'), () => {
    const day = new Date().toLocaleDateString(LOCALE, { day: 'numeric', month: 'long' });
    const kind = courseName(course().name);
    const n = name.value.trim() || L(`${kind || 'Parcours'} du ${day}`, `${kind || 'Course'}, ${day}`);
    const c = { ...course(), name: n };
    const { laid } = session.data;
    const ok = saveCourse(storage, c);
    session.setCourse(c, laid);
    ui.say(ok ? L(`Parcours « ${n} » enregistré sur cet appareil.`, `Course “${n}” saved on this device.`) : L('Le navigateur refuse d’enregistrer : stockage plein ou bloqué.', 'The browser refuses to save: storage full or blocked.'));
    name.value = '';
    rebuild();
  }, { testId: 'race-save-course' });

  const share = createShare(ui);
  const el = h(
    'div.race-view.race-view--course',
    null,
    block(L('Parcours', 'Course'), relay.el, list, total, adders),
    block(L('Poser un parcours type', 'Lay a standard course'), templates, missing, beat.el, rounds.el),
    share.el,
    block(L('Mes parcours', 'My courses'), h('div.race-row', null, name, keep), saved),
    note(L('Les parcours restent sur cet appareil tant que vous ne les partagez pas. L’idée de voile est une indication générale : votre plan de voilure passe avant.', 'Courses stay on this device until you share them. The sail suggested is a general guide: your own sail plan comes first.'))
  );

  // Holding a stepper repeats it: the list waits for the finger to leave before being rebuilt
  let held = false;
  list.addEventListener('pointerdown', (e) => (held = (e.target as HTMLElement).closest('.race-step__btn') !== null));
  for (const type of ['pointerup', 'pointercancel'])
    addEventListener(type, () => {
      if (!held) return;
      // After the click that follows the release
      setTimeout(() => {
        held = false;
        rebuild();
      });
    });

  function rebuild(): void {
    if (held) return;
    const marks = course().marks;
    // A focused control inside a rebuilt list loses the focus: give it back to the same row
    const focused = list.contains(document.activeElement);
    const label = document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent;
    list.replaceChildren(...(marks.length ? marks.map(row) : [h('li.race-note', null, L('Aucune marque. Posez un parcours type, reprenez un des vôtres, ou ajoutez les marques une à une.', 'No marks. Lay a standard course, take one of yours again, or add the marks one by one.'))]));
    if (focused && label) Array.from(list.querySelectorAll<HTMLElement>('button, select')).find((b) => (b.getAttribute('aria-label') ?? b.textContent) === label)?.focus();
    const sum = courseLegs(course(), session.line, null).reduce((a, l) => a + (Number.isFinite(l.distM) ? l.distM : 0), 0);
    total.textContent = marks.length && sum > 0 ? L(`Route directe : ${distanceText(sum)} (la distance parcourue au près et au portant est plus longue).`, `Direct route: ${distanceText(sum)} (the distance sailed upwind and downwind is longer).`) : '';
    keep.disabled = marks.length === 0;
    share.refresh();
    const all = loadCourses(storage);
    saved.replaceChildren(
      ...(all.length
        ? all.map((c) =>
            h('div.race-saved__row', null, button(c.name || L('Sans nom', 'Unnamed'), () => {
              session.setCourse(c);
              ui.say(L(`Parcours « ${c.name} » repris.`, `Course “${c.name}” loaded.`));
              ui.fit();
            }, { cls: 'race-saved__name' }), holdButton(L('Supprimer', 'Delete'), () => (deleteCourse(storage, c.name), rebuild())))
          )
        : [h('p.race-note', null, L('Aucun parcours enregistré pour l’instant.', 'No saved course yet.'))])
    );
  }

  return { el, update: () => void relay.update(session.phase !== 'finished'), rebuild };
}

/** Under this, the mark is too close to the wind to sail straight at it: the leg is a beat. */
const BEAT_DEG = 40;

/** « Génois léger (0° du vent) » read as a course to steer: a mark upwind is reached by tacking. */
export function legSail(twa: number, twsKn: number | null): string {
  const a = num(Math.abs(twa));
  const hint = sailHint(twa, twsKn);
  return Math.abs(twa) < BEAT_DEG ? L(`${hint}, au près en tirant des bords (marque à ${a}° du vent)`, `${hint}, beating (mark ${a}° off the wind)`) : L(`${hint} (${a}° du vent)`, `${hint} (${a}° off the wind)`);
}
