/**
 * « Régate idéale » in the logbook: which part of the track was the race, then the ideal route beside
 * the track, the gap, and the places where most of it was made.
 */
import type { AppContext } from '../../app';
import { L, LOCALE } from '../../i18n';
import { loadRace } from '../../race/store';
import { safeStorage, type KeyValueStorage } from '../../state/storage';
import { append, clear, h, uid } from '../../ui/dom';
import { boatButton } from '../boat-picker';
import type { LatLon } from '../geo';
import type { TrackPoint } from '../logbook';
import { boatChosen, loadPolarPrefs, resolvePolar, sailSettings } from '../polars';
import type { Finding } from './compare';
import { IdealOverlay } from './overlay';
import { RaceJudge, type Answer, type Judged, type JudgeDeps } from './run';
import { between, MAX_MARKS, outings, placeAt, trackRefusal } from './track';
import { at, doubt, findingText, findingTitle, headline, placeName, refusalText, shares, timesText } from './words';
import { fromArchive } from './wind';
import '../../styles/ideal.css';

const DAY = 86_400_000;
const MIN = 60_000;
const WAIT_MS = 250;
const dayFmt = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Start, finish and marks timed by the race tool, where they lie on this sail. */
export function timedRace(sail: TrackPoint[], storage: KeyValueStorage | undefined): { from: number; to: number; marks: number[] | null } {
  const [first, last] = [sail[0].t, sail[sail.length - 1].t];
  const { timer, finishedAt, events } = loadRace(storage);
  const { gunAt } = timer;
  if (gunAt === null || gunAt < first || gunAt >= last) return { from: first, to: last, marks: null };
  const to = finishedAt !== null && finishedAt > gunAt && finishedAt <= last ? finishedAt : last;
  const marks = events.filter((e) => e.kind === 'mark' && e.t > gunAt && e.t < to).map((e) => e.t);
  return { from: gunAt, to, marks: marks.length ? marks.sort((a, b) => a - b) : null };
}

/** The moment of a sail when the clock showed hh:mm: the first one, or the last for a finish. */
export function onClock(value: string, first: number, last: number, late = false): number | null {
  const m = /^(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  const found: number[] = [];
  for (let day = first - DAY; day <= last + DAY; day += DAY) {
    const d = new Date(day);
    d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    // The minute typed holds the first and the last seconds of the sail
    const t = Math.min(last, Math.max(first, d.getTime()));
    if (Math.abs(t - d.getTime()) < MIN && !found.includes(t)) found.push(t);
  }
  return found.length ? (late ? found[found.length - 1] : found[0]) : null;
}

const hhmm = (t: number) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const small = (text: string) => h('p.live__sub', null, text);

export interface IdealPanelDeps extends Pick<AppContext, 'client' | 'map' | 'settings' | 'announce' | 'loading'> {
  /** The recorded track. */
  points: TrackPoint[];
  /** The map moves to show the race: it must no longer follow the boat. */
  release(): void;
  judge?: Partial<JudgeDeps>;
}

export interface IdealPanel {
  root: HTMLElement;
  destroy(): void;
}

export function createIdealPanel(deps: IdealPanelDeps): IdealPanel {
  const storage = safeStorage();
  const judge = new RaceJudge({ client: deps.client, map: deps.map, ...deps.judge });
  const overlay = new IdealOverlay(deps.map);
  const sails = outings(deps.points).reverse();
  const units = () => deps.settings.get().units;
  let sail: TrackPoint[] = [];
  let from = 0;
  let to = 0;
  /** Times of the marks, null until they are read from the track. */
  let marks: number[] | null = null;
  let run: AbortController | null = null;

  const said = h('p.ideal__state', { role: 'status', 'data-testid': 'ideal-state' });
  const result = h('div.ideal__result', { 'data-testid': 'ideal-result' });
  const form = h('div.ideal__form');
  const root = h('section.ideal', { 'aria-label': L('Régate idéale', 'Ideal race'), 'data-testid': 'ideal' }, said, result, form);

  function pick(s: TrackPoint[]) {
    sail = s;
    if (s.length) ({ from, to, marks } = timedRace(s, storage));
  }

  /* ---------- the question ---------- */

  function timeField(label: string, value: number, change: (v: string) => boolean, testId: string): HTMLElement {
    const id = uid('ideal');
    const input = h('input.input', { type: 'time', id, value: hhmm(value), 'data-testid': testId, onchange: () => {
      if (change(input.value)) unanswer();
      else input.value = hhmm(value);
    } });
    return h('div.field', null, h('label', { for: id }, label), input);
  }

  /** What was answered no longer answers the question as it is now. The fields stay: the focus is in one of them. */
  function unanswer() {
    run?.abort();
    clear(result);
    overlay.hide();
  }

  function ask() {
    clear(form);
    if (!sail.length) return void form.append(h('p', null, refusalText('short')));
    const again = () => {
      unanswer();
      ask();
    };
    const boat = boatButton({ announce: deps.announce, onChange: again });
    if (!boatChosen(loadPolarPrefs())) {
      form.append(h('p', null, L('Choisissez d’abord votre bateau\u00a0: sans sa polaire, il n’y a pas de route idéale.', 'Choose your boat first: without its polar there is no ideal route.')), boat.root);
      return;
    }
    if (sails.length > 1) {
      const id = uid('ideal');
      const select = h('select.select', { id, 'data-testid': 'ideal-sail', onchange: () => {
        pick(sails[Number(select.value)]);
        again();
        form.querySelector('select')?.focus();
      } }, ...sails.map((s, i) => h('option', { value: String(i), selected: s === sail }, dayFmt.format(s[0].t))));
      form.append(h('div.field', null, h('label', { for: id }, L('Sortie', 'Sail')), select));
    }
    const [first, last] = [sail[0].t, sail[sail.length - 1].t];
    const set = (v: string, late: boolean): boolean => {
      const t = onClock(v, first, last, late);
      if (t === null || (late ? t <= from : t >= to)) {
        said.textContent = L(`Le départ puis l’arrivée, entre ${at(first)} et ${at(last)}.`, `The start then the finish, between ${at(first)} and ${at(last)}.`);
        return false;
      }
      said.textContent = '';
      if (late) to = t;
      else from = t;
      if (marks) {
        marks = marks.filter((m) => m > from && m < to);
        form.querySelector('.ideal__marks')?.replaceWith(marksField(marks));
      }
      return true;
    };
    append(form, [
      boat.root,
      h('div.ideal__times', null, timeField(L('Départ', 'Start'), from, (v) => set(v, false), 'ideal-from'), timeField(L('Arrivée', 'Finish'), to, (v) => set(v, true), 'ideal-to')),
      small(L('Ne comptez que la course\u00a0: ni la sortie du port, ni le moteur.', 'Count the race only: not the way out of the harbour, nor the engine.')),
      marks && marksField(marks),
      h('button.btn.btn--primary.ideal__go', { type: 'button', 'data-testid': 'ideal-go', onclick: () => void go() }, L('Calculer la route idéale', 'Work out the ideal route'))
    ]);
  }

  function marksField(list: number[]): HTMLElement {
    const change = (next: number[]) => {
      said.textContent = '';
      marks = next;
      unanswer();
      const field = marksField(next);
      form.querySelector('.ideal__marks')?.replaceWith(field);
      // The button tapped is gone
      field.focus({ preventScroll: true });
    };
    const rows = list.map((t, i) => h('li', null, h('span', null, `${placeName(i + 1, list.length + 1)}, ${at(t)}`), h('button.btn', { type: 'button', 'aria-label': L(`Retirer le passage\u00a0${i + 1}`, `Remove mark\u00a0${i + 1}`), onclick: () => change(list.filter((x) => x !== t)) }, L('Retirer', 'Remove'))));
    const id = uid('ideal');
    const input = h('input.input', { type: 'time', id, 'data-testid': 'ideal-mark-time' });
    const add = h('button.btn', { type: 'button', disabled: list.length >= MAX_MARKS, onclick: () => {
      const t = onClock(input.value, from, to);
      if (t !== null && t > from && t < to) return change([...new Set([...list, t])].sort((a, b) => a - b));
      said.textContent = L('Donnez une heure entre le départ et l’arrivée.', 'Give a time between the start and the finish.');
    } }, L('Ajouter', 'Add'));
    return h(
      'fieldset.ideal__marks',
      { tabindex: '-1', 'data-testid': 'ideal-marks' },
      h('legend', null, L('Passages obligés', 'Marks to round')),
      small(list.length ? L('La route idéale y passe aussi. Retirez ceux que le parcours n’imposait pas.', 'The ideal route goes there too. Remove those the course did not require.') : L('Aucun\u00a0: la route idéale va droit du départ à l’arrivée.', 'None: the ideal route goes straight from start to finish.')),
      rows.length > 0 && h('ol', null, ...rows),
      h('div.ideal__add', null, h('label', { for: id }, L('Bouée ou pointe contournée à', 'Buoy or headland rounded at')), input, add)
    );
  }

  /* ---------- the answer ---------- */

  async function go() {
    unanswer();
    const mine = (run = new AbortController());
    const points = between(sail, from, to);
    const prefs = loadPolarPrefs();
    if (!trackRefusal(points)) {
      const cancel = h('button.btn', { type: 'button', onclick: () => {
        mine.abort();
        ask();
        form.querySelector<HTMLElement>('.ideal__go')?.focus();
      } }, L('Annuler', 'Cancel'));
      clear(form);
      form.append(cancel);
      cancel.focus({ preventScroll: true });
    }
    const old = fromArchive(points[0].t, Date.now()) ? L(' Pour une course de plus de trois mois, jusqu’à une minute la première fois.', ' For a race more than three months old, up to a minute the first time.') : '';
    const words = { wind: L('Lecture du vent de ce jour-là…', 'Reading the wind of that day…') + old, coast: L('Lecture du trait de côte…', 'Reading the coastline…'), route: L('Recherche de la route idéale…', 'Looking for the ideal route…') };
    let step: keyof typeof words = 'wind';
    let late = false;
    const wait = window.setTimeout(() => {
      late = true;
      said.textContent = words[step];
    }, WAIT_MS);
    deps.loading.begin('ideal-race');
    let answer: Judged | null = null;
    try {
      answer = await judge.judge({ points, marks, polar: resolvePolar(prefs), sail: sailSettings(prefs) }, mine.signal, (s) => {
        step = s;
        if (late && !mine.signal.aborted) said.textContent = words[s];
      });
    } catch {
      // Cancelled, or failed: said below
    } finally {
      clearTimeout(wait);
      deps.loading.end('ideal-race');
      if (run === mine) said.textContent = '';
    }
    if (mine.signal.aborted || run !== mine) return;
    if (answer?.times) marks = answer.times.slice(1, -1);
    ask();
    if (answer?.ok) return show(answer, points);
    const text = answer ? refusalText(answer.why) : L('Le calcul a échoué. Réessayez.', 'The calculation failed. Try again.');
    const refused = h('div.state.state--error', { tabindex: '-1' }, text);
    result.append(refused);
    deps.announce(text);
    refused.focus({ preventScroll: true });
    root.scrollIntoView?.({ block: 'start' });
  }

  function show(a: Answer, points: TrackPoint[]) {
    // The answer first, the question folded under it
    const question = h('details.ideal__more', null, h('summary', null, L('Bateau, heures et passages', 'Boat, times and marks')));
    question.append(...form.childNodes);
    form.append(question);

    const c = a.comparison;
    const last = a.times.length - 1;
    overlay.show({ mine: points, best: a.ideal, places: a.times.map((t, i) => ({ at: placeAt(points, t), label: i === 0 ? L('D', 'S') : i === last ? L('A', 'F') : String(i), name: placeName(i, last) })) });
    const everything = [...points, ...a.ideal];
    let inView: LatLon[] = everything;
    const title = h('h3', { tabindex: '-1', 'data-testid': 'ideal-gap' }, headline(c));
    const sail = sailSettings(loadPolarPrefs());
    const lossS = (f: Finding) => (f.way === 'run' ? sail.gybeLossS : sail.tackLossS);
    const rows = c.findings.map((f) => {
      const row = h('button.ideal__loss', { type: 'button', 'aria-pressed': 'false', onclick: () => {
        const on = row.getAttribute('aria-pressed') !== 'true';
        for (const r of rows) r.setAttribute('aria-pressed', String(r === row && on));
        const lost = on ? between(points, f.from, f.to) : [];
        overlay.point(lost);
        fit((inView = on ? lost : everything));
      } }, h('strong', null, findingTitle(f, last)), h('span', null, findingText(f, c.legs[f.leg], lossS(f), units())));
      return row;
    });
    const parts = c.verdict === 'lost' ? shares(c) : '';
    // On a phone the panel covers most of the map: fold it, its own button opens it again
    const fold = root.closest('.live')?.querySelector<HTMLElement>('.live__toggle');
    const seeMap = deps.map && fold && h('button.btn.ideal__map', { type: 'button', 'data-testid': 'ideal-map', onclick: () => {
      fold.click();
      fold.focus();
      fit(inView);
    } }, L('Voir les deux routes sur la carte', 'See both routes on the map'));
    append(result, [
      title,
      h('p', null, timesText(c)),
      h('p.ideal__doubt', { 'data-testid': 'ideal-doubt' }, doubt(c, units())),
      deps.map && h('p.ideal__key', null, h('span', null, h('span.ideal__line', { 'aria-hidden': 'true' }), L('votre trace', 'your track')), h('span', null, h('span.ideal__line.ideal__line--best', { 'aria-hidden': 'true' }), L('route idéale', 'ideal route'))),
      seeMap,
      !a.coast && h('p.ideal__warn', null, L('Trait de côte non lu\u00a0: la route idéale peut couper la terre, et l’écart être trop grand.', 'Coastline not read: the ideal route may cut across land, and the gap be too large.')),
      rows.length > 0 && h('h4', null, L('Où le temps est parti', 'Where the time went')),
      rows.length > 0 && h('ol.ideal__losses', { 'data-testid': 'ideal-losses' }, ...rows.map((r) => h('li', null, r))),
      c.verdict === 'lost' && !rows.length && h('p', null, L('Perdu un peu partout\u00a0: aucun moment ne se détache.', 'Lost a little everywhere: no moment stands out.')),
      parts !== '' && small(L(`Sur tout le parcours, environ\u00a0: ${parts}.`, `Over the whole course, about: ${parts}.`)),
      a.narrows.length > 0 && small(L(`Près de ces passages, le courant réel est plus fort que celui du modèle et l’écart peu sûr\u00a0: ${a.narrows.join(', ')}.`, `Near these narrows the real stream is stronger than the model’s and the gap uncertain: ${a.narrows.join(', ')}.`)),
      how(a)
    ]);
    deps.announce(`${headline(c)}. ${timesText(c)}`);
    title.focus({ preventScroll: true });
    root.scrollIntoView?.({ block: 'start' });
    fit(everything);
  }

  function how(a: Answer): HTMLElement {
    const lines = [
      L('La route idéale part à la même heure, avec votre polaire et votre équipage, par les mêmes passages, en connaissant d’avance tout le vent prévu\u00a0: personne à bord n’avait cette chance.', 'The ideal route starts at the same time, with your polar and your crew, through the same marks, knowing the whole forecast wind in advance: nobody on board had that luck.'),
      L('Vent des modèles pour ce jour-là\u00a0: une valeur par heure, tous les 2 à 25\u00a0km. Ni risées, ni effets de côte, ni dévent des autres bateaux.', 'Wind of the models for that day: one value an hour, every 2 to 25\u00a0km. No gusts, no coast effects, no wind shadow from other boats.'),
      a.stream ? L('Courant d’un modèle à mailles de 8\u00a0km\u00a0: trop faible près des côtes et dans les passes.', 'Stream from a model with 8\u00a0km cells: too weak near the coast and in narrows.') : L('Courant inconnu\u00a0: il n’est pas compté.', 'Stream unknown: it is not counted.'),
      L('Fonds, cailloux et zones interdites ne sont pas connus\u00a0: ce tracé sert à comprendre, pas à naviguer.', 'Depths, rocks and prohibited areas are not known: this route is for learning, not for navigating.'),
      L('Votre trace reste sur cet appareil. Seuls le jour et un cadre arrondi à 10\u00a0km environ sont demandés au service météo.', 'Your track stays on this device. Only the day and a frame rounded to about 10\u00a0km are asked of the weather service.')
    ];
    return h('details.ideal__more', null, h('summary', null, L('Ce que vaut ce calcul', 'What this is worth')), h('ul', null, ...lines.map((t) => h('li', null, t))));
  }

  /** Shows these places in the part of the map the panels leave free. */
  function fit(points: LatLon[]) {
    const { map } = deps;
    if (!map || !points.length) return;
    deps.release();
    const box = map.getContainer().getBoundingClientRect();
    const panel = (root.closest('.live') ?? root).getBoundingClientRect();
    const side = Math.min(60, box.width / 8);
    const above = panel.top - box.top > box.bottom - panel.bottom;
    const free = panel.top - box.top;
    const padding =
      panel.width < box.width * 0.6
        ? { top: 150, bottom: 190, left: Math.min(box.width / 2, panel.right - box.left + 40), right: side + 40 }
        : { top: above ? Math.min(210, free * 0.35) : Math.min(box.height * 0.6, panel.bottom - box.top + 24), bottom: above ? Math.min(box.height * 0.75, box.bottom - panel.top + 70) : 110, left: side, right: side };
    const [lats, lons] = [points.map((p) => p.lat), points.map((p) => p.lon)];
    map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding, maxZoom: 14, duration: deps.settings.reducedMotion() ? 0 : 600 });
  }

  pick(sails[0] ?? []);
  ask();
  return {
    root,
    destroy() {
      run?.abort();
      overlay.hide();
      root.remove();
    }
  };
}
