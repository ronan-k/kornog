/** Course screen: templates, marks with their side and order, legs, and courses kept for another day. */
import { safeStorage } from '../state/storage';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { KM_PER_NM, type LatLon } from '../tools/geo';
import { courseLegs, hasTwoEnds, MARK_KINDS, newMark, sailHint, TEMPLATES, template, type CourseMark, type Leg, type MarkKind, type TemplateId } from './course';
import { offset } from './plane';
import { deleteCourse, loadCourses, saveCourse } from './store';
import { block, button, choice, deg3, distanceText, holdButton, note, num, stepper } from './ui-parts';
import type { RaceUi, RaceView } from './ui-types';

const NM = KM_PER_NM * 1000;

export function createCourseView(ui: RaceUi): RaceView {
  const { session } = ui;
  const storage = safeStorage();
  let open: string | null = null;
  let beatNm = 0.8;
  let laps = 2;

  const course = () => session.data.course;
  const update = (marks: CourseMark[], name = course().name) => session.setCourse({ name, marks });
  const change = (id: string, patch: Partial<CourseMark>) => update(course().marks.map((m) => (m.id === id ? { ...m, ...patch } : m)));

  /* ---------- templates ---------- */
  /** Before the line is taken: 100 m square to the wind where the race is held. Only to lay a course, never kept as the line. */
  const standInLine = (twd: number) => {
    const fix = ui.live.state.fix;
    const at = fix ? { lat: fix.lat, lon: fix.lon } : ui.place();
    return at && { pin: offset(at, twd - 90, 50), committee: offset(at, twd + 90, 50) };
  };
  const missing = h('p.race-note', { role: 'status' });
  const apply = (id: TemplateId) => {
    const wind = session.data.wind;
    if (!wind) {
      missing.textContent = 'Donnez d’abord le vent (onglet Vent) : les parcours types s’orientent dessus.';
      return;
    }
    const line = session.line ?? standInLine(wind.twd);
    if (!line) return;
    missing.textContent = session.line ? '' : 'Ligne pas encore relevée : le parcours part de votre position. Reposez-le une fois la ligne prise.';
    session.setCourse(template(id, { line, twd: wind.twd, beatM: beatNm * NM, laps }));
    ui.say(`Parcours ${TEMPLATES[id]} posé.`);
    ui.fit();
  };
  const templates = h('div.race-row', null, (Object.keys(TEMPLATES) as TemplateId[]).map((id) => button(TEMPLATES[id], () => apply(id), { testId: `race-template-${id}` })));
  const beat = stepper({ label: 'Longueur du premier bord de près', get: () => beatNm, set: (v) => (beatNm = v), step: 0.1, min: 0.1, max: 10, format: (v) => `${num(v, 1)} NM` });
  const rounds = stepper({ label: 'Tours', get: () => laps, set: (v) => (laps = v), step: 1, min: 1, max: 6, format: (v) => String(v) });

  /* ---------- marks ---------- */
  const list = h('ol.race-marks', { 'data-testid': 'race-marks' });
  const total = h('p.race-note');

  const place = (m: CourseMark) => {
    const two = hasTwoEnds(m.kind);
    let first = true;
    ui.pick(two ? `Touchez le bout gauche puis le bout droit : ${MARK_KINDS[m.kind].toLowerCase()}.` : `Touchez l’emplacement : ${MARK_KINDS[m.kind].toLowerCase()}.`, (p) => {
      change(m.id, first ? { at: p } : { at2: p });
      const more = two && first;
      first = false;
      return more;
    });
  };
  const here = (m: CourseMark, key: 'at' | 'at2') => {
    const boat = session.snapshot().boat;
    if (boat) change(m.id, { [key]: boat });
    ui.say(boat ? 'Marque placée à la position du bateau.' : 'Pas de position GPS récente.');
  };

  /** « près, à louvoyer », « largue tribord amure » */
  const sailing = (l: Leg): string => (l.point === 'près' ? 'près, à louvoyer' : l.point === 'vent arrière' ? l.point : `${l.point} ${l.twa! > 0 ? 'tribord' : 'bâbord'} amure`);

  const editor = (m: CourseMark, i: number, from: LatLon | null): HTMLElement => {
    const last = course().marks.length - 1;
    const two = hasTwoEnds(m.kind);
    const swap = (d: 1 | -1) => {
      const marks = [...course().marks];
      [marks[i], marks[i + d]] = [marks[i + d], marks[i]];
      update(marks);
    };
    const kind = h('select.race-select', { 'aria-label': 'Type de marque', onchange: () => change(m.id, { kind: kind.value as MarkKind, ...(hasTwoEnds(kind.value as MarkKind) ? { at2: m.at2 ?? null } : { at2: undefined }) }) }, (Object.keys(MARK_KINDS) as MarkKind[]).map((k) => h('option', { value: k, selected: k === m.kind }, MARK_KINDS[k])));
    // As the committee gives it: a bearing and a distance from the mark before
    const now = () => {
      const k = course().marks.findIndex((x) => x.id === m.id);
      const l = courseLegs(course(), session.line, null)[k];
      return l && Number.isFinite(l.distM) ? { bearing: l.bearing, distM: l.distM } : null;
    };
    const move = (p: { bearing?: number; distM?: number }) => {
      const at = { bearing: session.data.wind?.twd ?? 0, distM: beatNm * NM, ...now(), ...p };
      if (from) change(m.id, { at: offset(from, at.bearing, at.distM) });
    };
    return h(
      'div.race-edit',
      null,
      kind,
      two ? null : choice('Côté de passage', [['port', 'À laisser à bâbord'], ['starboard', 'À tribord']], () => m.side, (side) => change(m.id, { side })).el,
      h('div.race-row', null, ui.hasMap ? button('Placer sur la carte', () => place(m)) : null, button(two ? 'Bout gauche : ici' : 'Le bateau y est', () => here(m, 'at')), two ? button('Bout droit : ici', () => here(m, 'at2')) : null),
      from && !two
        ? h(
            'div',
            null,
            stepper({ label: 'Relèvement vrai depuis la marque d’avant', get: () => now()?.bearing ?? null, initial: () => session.data.wind?.twd ?? 0, set: (v) => move({ bearing: v }), step: 1, bigStep: 10, wrap: true, format: deg3 }).el,
            stepper({ label: 'Distance', get: () => (now() ? now()!.distM / NM : null), initial: () => beatNm, set: (v) => move({ distM: v * NM }), step: 0.05, bigStep: 1, min: 0.05, max: 100, format: (v) => `${num(v, 2)} NM` }).el
          )
        : null,
      h(
        'div.race-row',
        null,
        i > 0 ? button('Avant', () => swap(-1), { aria: 'Passer cette marque plus tôt' }) : null,
        i < last ? button('Après', () => swap(1), { aria: 'Passer cette marque plus tard' }) : null,
        holdButton('Retirer', () => update(course().marks.filter((x) => x.id !== m.id)))
      )
    );
  };

  const row = (m: CourseMark, i: number): HTMLElement => {
    const wind = session.data.wind;
    const leg = courseLegs(course(), session.line, wind?.twd ?? null)[i];
    const expanded = open === m.id;
    const side = hasTwoEnds(m.kind) ? '' : m.side === 'port' ? ', à bâbord' : ', à tribord';
    const missingEnd = hasTwoEnds(m.kind) && Boolean(m.at) !== Boolean(m.at2);
    const what = !leg.to
      ? 'À placer'
      : missingEnd
        ? 'Un seul bout placé'
        : Number.isFinite(leg.distM)
          ? `${distanceText(leg.distM)} au ${deg3(leg.bearing)} vrai${leg.twa === null ? '' : `, ${sailing(leg)}`}`
          : 'Placée';
    return h(
      'li.race-marks__item',
      { dataset: { active: String(i === session.data.leg && session.phase === 'racing') } },
      h(
        'button.race-marks__head',
        { type: 'button', 'aria-expanded': String(expanded), onclick: () => ((open = expanded ? null : m.id), rebuild()) },
        h('span.race-marks__no', { 'aria-hidden': 'true' }, String(i + 1)),
        h('span.race-marks__text', null, h('strong', null, `${MARK_KINDS[m.kind]}${side}`), h('span', null, what), leg.twa === null ? null : h('span.race-marks__sail', null, `${sailHint(leg.twa, wind?.twsKn ?? null)} (${num(Math.abs(leg.twa))}° du vent)`)),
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
  const adders = h('div.race-row', null, button('Ajouter une marque', () => add('waypoint'), { testId: 'race-add-mark' }), button('Une porte', () => add('gate')), button('Une arrivée', () => add('finish')));

  /* ---------- saved courses ---------- */
  const saved = h('div.race-saved');
  const name = h('input.race-input', { type: 'text', maxlength: '40', 'aria-label': 'Nom du parcours', placeholder: 'Nom du parcours' });
  const keep = button('Enregistrer', () => {
    const n = name.value.trim() || `${course().name || 'Parcours'} du ${new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}`;
    const c = { ...course(), name: n };
    const ok = saveCourse(storage, c);
    session.setCourse(c);
    ui.say(ok ? `Parcours « ${n} » enregistré sur cet appareil.` : 'Le navigateur refuse d’enregistrer : stockage plein ou bloqué.');
    name.value = '';
    rebuild();
  }, { testId: 'race-save-course' });

  const el = h(
    'div.race-view.race-view--course',
    null,
    block('Parcours', list, total, adders),
    block('Poser un parcours type', templates, missing, beat.el, rounds.el),
    block('Mes parcours', h('div.race-row', null, name, keep), saved),
    note('Les parcours restent sur cet appareil. L’idée de voile est une indication générale : votre plan de voilure passe avant.')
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
    list.replaceChildren(...(marks.length ? marks.map(row) : [h('li.race-note', null, 'Aucune marque. Posez un parcours type, reprenez un des vôtres, ou ajoutez les marques une à une.')]));
    if (focused && label) Array.from(list.querySelectorAll<HTMLElement>('button, select')).find((b) => (b.getAttribute('aria-label') ?? b.textContent) === label)?.focus();
    const sum = courseLegs(course(), session.line, null).reduce((a, l) => a + (Number.isFinite(l.distM) ? l.distM : 0), 0);
    total.textContent = marks.length && sum > 0 ? `Route directe : ${distanceText(sum)} (la distance parcourue au près et au portant est plus longue).` : '';
    keep.disabled = marks.length === 0;
    const all = loadCourses(storage);
    saved.replaceChildren(
      ...(all.length
        ? all.map((c) =>
            h('div.race-saved__row', null, button(c.name || 'Sans nom', () => {
              session.setCourse(c);
              ui.say(`Parcours « ${c.name} » repris.`);
              ui.fit();
            }, { cls: 'race-saved__name' }), holdButton('Supprimer', () => (deleteCourse(storage, c.name), rebuild())))
          )
        : [h('p.race-note', null, 'Aucun parcours enregistré pour l’instant.')])
    );
  }

  return { el, update: () => undefined, rebuild };
}
