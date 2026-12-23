/**
 * « Vitesse mesurée » inside « Mon bateau »: how fast the boat went on her recorded sails, what is
 * still missing, and one tap to use it everywhere or to come back.
 */
import type { AppContext } from '../app';
import { L } from '../i18n';
import { DEFAULT_UNITS, type UnitPrefs } from '../data/units';
import { safeStorage } from '../state/storage';
import { clear, h } from '../ui/dom';
import { bestCrew } from './boats';
import { livedFigures, MIN_S, MIN_SAILS, sailCount, type Figure } from './lived';
import { applyLived, livedOn, MAX_SHARE, withoutLived } from './lived-apply';
import type { LivedPoint } from './lived-cells';
import { harvest, readPast, resetLived, storedSamples, toRead } from './lived-store';
import { isEdited, loadPolarPrefs, polarOrigin, tablePolar, type PolarPrefs } from './polars';
import { windNumber, windText } from './route-wind';
import '../styles/lived.css';

let app: Pick<AppContext, 'client' | 'settings'> | null = null;
/** Given once at the start: the picker opens from tools that do not carry the data client. */
export function connectLived(ctx: Pick<AppContext, 'client' | 'settings'>): void {
  app = ctx;
}

export interface LivedPanelDeps {
  announce(text: string): void;
  /** The new preferences, to store. */
  onChange(prefs: PolarPrefs): void;
}

type Ready = Figure & { percent: number };

const WAIT_MS = 250;
/** Sails further apart than this do not tell the same speed: said beside the median. */
const SPREAD_PCT = 15;
const MAX_MISSING = 3;

const WHERE: Record<LivedPoint, string> = { upwind: L('Au près', 'Upwind'), reach: L('Au travers', 'On a reach'), downwind: L('Au portant', 'Downwind') };
const pct = (v: number) => L(`${Math.round(v)}\u00a0%`, `${Math.round(v)}%`);
const sails = (n: number) => (n === 1 ? L('1 sortie', '1 sail') : L(`${n} sorties`, `${n} sails`));

function time(seconds: number): string {
  const min = Math.round(seconds / 60);
  if (min < 60) return `${min} min`;
  const [hh, mm] = [Math.floor(min / 60), min % 60];
  return mm ? L(`${hh} h ${String(mm).padStart(2, '0')}`, `${hh} h ${mm} min`) : `${hh} h`;
}

function place(f: Figure, u: UnitPrefs): string {
  const from = u.speed === 'bft' ? windText(f.band.from, u) : windNumber(f.band.from, u);
  return L(`${WHERE[f.point]}, ${from} à ${windText(f.band.to, u)}`, `${WHERE[f.point]}, ${from} to ${windText(f.band.to, u)}`);
}

function ofWhat(p: PolarPrefs): string {
  if (isEdited(p)) return L('de votre polaire modifiée', 'of your edited polar');
  const origin = polarOrigin(p);
  return origin === 'model' ? L('du certificat', 'of the certificate') : origin === 'imported' ? L('de votre polaire', 'of your polar') : L('du profil générique', 'of the generic profile');
}

const thanWhat = (p: PolarPrefs) => (polarOrigin(p) === 'model' && !isEdited(p) ? L('plus vite que le certificat', 'faster than the certificate') : L('plus vite que la polaire', 'faster than the polar'));

const CREW: Record<string, string> = { cruise: L('équipage croisière', 'cruising crew'), club: L('équipage club', 'club crew'), race: L('équipage régate', 'racing crew') };
const crewWords = (efficiency: number) => CREW[bestCrew(efficiency) ?? ''] ?? L(`rendement ${pct(efficiency * 100)}`, `efficiency ${pct(efficiency * 100)}`);

function missing(f: Figure): string {
  const min = `${Math.ceil(f.missingS / 300) * 5} min`;
  const parts = [f.missingSails ? sails(f.missingSails) : '', f.missingS ? min : ''].filter(Boolean);
  return L(`encore ${parts.join(' et ')}`, `${parts.join(' and ')} to go`);
}

const button = (label: string, run: () => void, primary = false) => h(primary ? 'button.btn.btn--primary' : 'button.btn', { type: 'button', onclick: run }, label);
const note = (text: string) => h('p.lived__note', null, text);

export function createLivedPanel(deps: LivedPanelDeps): { root: HTMLElement; refresh: () => void } {
  const storage = safeStorage();
  const title = h('h3', { tabindex: '-1' }, L('Vitesse mesurée', 'Measured speed'));
  const said = h('p.lived__state', { role: 'status' });
  const body = h('div.lived__body');
  const root = h('section.boats__group.lived', { 'data-testid': 'lived' }, title, said, body);
  const units = () => app?.settings.get().units ?? DEFAULT_UNITS;
  /** The question about going over the polar is on screen. */
  let asking = false;
  /** The last reading of the past wind did not get through. */
  let failed = false;

  /** The button tapped is gone after its action: the focus goes to what took its place. */
  function after(next: PolarPrefs | null, words: string) {
    if (next) deps.onChange(next);
    if (words) deps.announce(words);
    refresh();
    const target = root.querySelector<HTMLElement>('.lived__actions .btn') ?? title;
    target.focus({ preventScroll: true });
    // The crew at the foot of the dialog would hide it on a small phone
    target.scrollIntoView?.({ block: 'center' });
  }

  function readyLine(f: Ready, p: PolarPrefs): HTMLElement {
    const [lo, hi] = f.range;
    const parts = [`${sails(f.sails)}, ${time(f.seconds)}`];
    if (hi - lo >= SPREAD_PCT) parts.push(L(`de ${Math.round(lo)} à ${pct(hi)} selon les sorties`, `${Math.round(lo)} to ${pct(hi)} depending on the sail`));
    if (f.streamUnknown) parts.push(L('courant inconnu', 'stream unknown'));
    return h('li', null, h('span.lived__figure', null, L(`${place(f, units())}\u00a0: ${pct(f.percent)} ${ofWhat(p)}`, `${place(f, units())}: ${pct(f.percent)} ${ofWhat(p)}`)), h('span.lived__detail', null, parts.join(' · ')));
  }

  function refresh() {
    const p = loadPolarPrefs();
    const all = storedSamples(storage);
    const mine = all.filter((s) => s.boat === null || s.boat === p.profile);
    const figures = livedFigures(mine, tablePolar(p));
    const ready = figures.filter((f): f is Ready => f.percent !== null);
    const short = figures
      .filter((f) => f.percent === null)
      .sort((a, b) => a.missingSails - b.missingSails || a.missingS - b.missingS)
      .slice(0, MAX_MISSING);
    const on = livedOn(p);
    const waits = toRead(storage, Date.now());
    clear(body);

    if (ready.length) body.append(h('ul.lived__list', null, ...ready.map((f) => readyLine(f, p))));
    if (short.length) body.append(h('ul.lived__list.lived__list--short', null, ...short.map((f) => h('li', null, L(`${place(f, units())}\u00a0: ${missing(f)}`, `${place(f, units())}: ${missing(f)}`)))));
    if (failed && waits) body.append(h('div.lived__wait', null, h('p', null, L(`Vent de ${sails(waits)} pas encore lu\u00a0: il faut une connexion.`, `Wind of ${sails(waits)} not read yet: it needs a connection.`)), button(L('Réessayer', 'Try again'), () => void read())));

    const unsure = sailCount(mine.filter((s) => s.boat === null));
    if (figures.length && unsure) body.append(h('p.lived__unsure.muted.small', null, L(`Dont ${sails(unsure)} enregistrée${unsure > 1 ? 's' : ''} sans bateau choisi\u00a0: si c’était un autre bateau, le chiffre est faux.`, `Including ${sails(unsure)} recorded with no boat chosen: if it was another boat, the figure is wrong.`)));
    if (ready.length || on) {
      const crew = p.lived && on ? p.lived.before.efficiency : p.efficiency;
      body.append(note(L('Vitesse GPS comparée au vent prévu, pas au vent du mât\u00a0; courant déduit là où il est connu.', 'GPS speed against the forecast wind, not the masthead’s; stream taken off where it is known.')), actions(p, ready, on, crew));
    } else if (!all.length) {
      body.append(note(L(`Enregistrez vos sorties («\u00a0Ma position\u00a0», «\u00a0Journal de bord\u00a0»)\u00a0: après ${MIN_SAILS} sorties, Kornog compare votre vitesse à la polaire.`, `Record your sails (“My position”, “Logbook”): after ${MIN_SAILS} sails, Kornog compares your speed with the polar.`)));
    } else if (!figures.length && !waits) {
      body.append(note(L('Rien de mesurable pour ce bateau\u00a0: il faut un vent de force 3 à 7 et le même cap pendant 6 minutes.', 'Nothing to measure for this boat: it takes a wind of force 3 to 7 and one course for 6 minutes.')));
    }
    if (all.length) body.append(how(sailCount(all) - sailCount(mine), sailCount(mine.filter((s) => s.wind === null))));
  }

  function actions(p: PolarPrefs, ready: Ready[], on: boolean, crew: number): HTMLElement {
    const list = ready.map((f) => ({ point: f.point, from: f.band.from, percent: Math.round(f.percent) }));
    const top = Math.min(MAX_SHARE * 100, Math.max(0, ...list.map((f) => f.percent)));
    const use = (above: boolean) => {
      asking = false;
      after(applyLived(p, list, above), L('Vitesse mesurée appliquée à tous les calculs.', 'Measured speed used in every calculation.'));
    };
    const start = () => {
      if (top <= 100) return use(false);
      asking = true;
      after(null, '');
    };
    if (asking)
      return h(
        'div.lived__ask',
        { role: 'group', 'aria-label': L('Au-dessus de la polaire', 'Above the polar') },
        h('p', null, L(`Vous avez mesuré jusqu’à ${pct(top)}\u00a0: ${thanWhat(p)}. Un courant ou un vent mal connus suffisent à l’expliquer, et l’arrivée serait annoncée trop tôt.`, `You measured up to ${pct(top)}: ${thanWhat(p)}. A stream or a wind not well known is enough to explain it, and the arrival would be announced too early.`)),
        h('div.lived__actions', null, button(L('Rester à 100\u00a0%', 'Stay at 100%'), () => use(false), true), button(L(`Compter ${pct(top)}`, `Count on ${pct(top)}`), () => use(true)))
      );
    const elsewhere = note(L(`Pour les autres allures et vents\u00a0: ${crewWords(crew)}, comme avant.`, `For other points of sail and winds: ${crewWords(crew)}, as before.`));
    if (!on) return h('div.lived__do', null, h('div.lived__actions', null, button(L('Appliquer à tous les calculs', 'Use in every calculation'), start, true)), elsewhere);
    const above = p.lived!.cells.flat().some((c) => c !== null && c > 1);
    const moved = list.length > 0 && JSON.stringify(applyLived(p, list, above).lived!.cells) !== JSON.stringify(p.lived!.cells);
    const back = button(L(`Revenir au réglage «\u00a0${crewWords(crew)}\u00a0»`, `Back to “${crewWords(crew)}”`), () => after(withoutLived(p), L('Vitesse mesurée retirée des calculs.', 'Measured speed no longer used.')));
    return h('div.lived__do', null, h('p.lived__on', null, L('Appliquée à tous les calculs.', 'Used in every calculation.')), h('div.lived__actions', null, moved ? button(L('Mettre à jour', 'Update'), start, true) : null, back), elsewhere);
  }

  function how(others: number, tooOld: number): HTMLElement {
    const rules = [
      L(`Un chiffre demande ${MIN_SAILS} sorties et ${time(MIN_S)} en tout. C’est la médiane des sorties\u00a0: une seule sortie faussée ne le déplace guère.`, `A figure takes ${MIN_SAILS} sails and ${time(MIN_S)} in all. It is the median of the sails: one that went wrong hardly moves it.`),
      L('Sont écartés\u00a0: les 10 premières et dernières minutes, les virements et la minute qui suit, les arrêts, les caps ou vitesses instables, le vent sous 8 nœuds ou au-dessus de 30, un courant de plus de 2 nœuds.', 'Left out: the first and last 10 minutes, tacks and the minute after them, stops, unsteady courses or speeds, wind under 8 knots or over 30, a stream of more than 2 knots.'),
      L('Le courant vient de l’atlas du Shom dans les passages connus, ailleurs d’un modèle à mailles de 8 km. Près des côtes ce modèle en manque une partie\u00a0: un demi-nœud oublié peut fausser un chiffre de 10 points.', 'The stream comes from the Shom atlas in the known narrows, elsewhere from a model with an 8 km grid. Near the coast that model misses part of it: half a knot missed can put a figure wrong by 10 points.'),
      L('Le moteur n’est reconnu que face au vent\u00a0: aux autres allures, une sortie au moteur compte comme de la voile.', 'The engine is only recognised straight into the wind: on other courses, motoring counts as sailing.'),
      L('Tout reste sur cet appareil. Seuls le jour et un lieu arrondi à 10 km environ sont demandés au service météo.', 'Everything stays on this device. Only the day and a place rounded to about 10 km are asked of the weather service.')
    ];
    if (others > 0) rules.push(L(`${sails(others)} avec un autre bateau, non comptée${others > 1 ? 's' : ''} ici.`, `${sails(others)} with another boat, not counted here.`));
    if (tooOld > 0) rules.push(L(`${sails(tooOld)} sans vent connu\u00a0: la prévision n’est gardée que 3 mois.`, `${sails(tooOld)} without a known wind: the forecast is only kept for 3 months.`));
    const forget = () => {
      if (!window.confirm(L('Oublier les vitesses mesurées jusqu’ici\u00a0? La trace du journal de bord n’est pas effacée.', 'Forget the speeds measured so far? The track in the logbook is not deleted.'))) return;
      resetLived(storage, Date.now());
      after(null, L('Vitesses mesurées oubliées.', 'Measured speeds forgotten.'));
    };
    return h('details.lived__how', null, h('summary', null, L('Comment c’est mesuré', 'How it is measured')), h('ul', null, ...rules.map((t) => h('li', null, t))), button(L('Oublier ces sorties', 'Forget these sails'), forget));
  }

  async function read() {
    failed = false;
    if (!toRead(storage, Date.now())) return;
    const wait = window.setTimeout(() => (said.textContent = L('Lecture du vent de vos sorties…', 'Reading the wind of your sails…')), WAIT_MS);
    failed = app ? !(await readPast(app.client, storage, Date.now())) : true;
    clearTimeout(wait);
    said.textContent = '';
    refresh();
  }

  harvest(storage);
  refresh();
  void read();
  return { root, refresh };
}
