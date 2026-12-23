/**
 * « Mon bateau »: one boat for the route, the navigation and the race. A search over common models,
 * the last boats used on top, generic boats and a file of one's own at the bottom, and the crew.
 */
import { L, LOCALE } from '../i18n';
import { dialogShell, radioRow } from '../ui/dialogs';
import { clear, h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { bestCrew, crewEfficiency, groupByBrand, loadBoats, searchBoats, type BoatModel, type Crew } from './boats';
import { livedOn, withoutLived } from './lived-apply';
import { createLivedPanel } from './lived-ui';
import { BUILTIN_POLARS, chooseBoat, loadPolarPrefs, parsePolar, profilePolar, savePolarPrefs, type Polar, type PolarPrefs } from './polars';
import '../styles/boats.css';

export interface BoatPickerDeps {
  announce(text: string): void;
  /** The boat or the crew changed; the preferences are stored already. */
  onChange(prefs: PolarPrefs): void;
  get?: (url: string) => Promise<Response>;
}

/** Rows shown for a search: past this, one more letter helps more than a longer list. */
const MAX_RESULTS = 60;
/** Builders shown before « Autres chantiers »: those with the most certified boats. */
const COMMON_BRANDS = 15;
const WAIT_MS = 250;

const metres = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = new Intl.NumberFormat(LOCALE);

const CREW_LABELS: [Crew, string][] = [['cruise', L('Croisière', 'Cruising')], ['club', 'Club'], ['race', L('Régate', 'Racing')]];

export function crewLabel(efficiency: number): string {
  const crew = CREW_LABELS.find(([c]) => c === bestCrew(efficiency))?.[1].toLowerCase();
  const pct = Math.round(efficiency * 100);
  return crew ? L(`équipage ${crew}`, `${crew} crew`) : L(`rendement ${pct} %`, `efficiency ${pct}%`);
}

const sampleText = (n: number) => (n === 1 ? L('1 bateau seulement', '1 boat only') : n < 3 ? L(`${n} bateaux seulement`, `${n} boats only`) : L(`${count.format(n)} bateaux`, `${count.format(n)} boats`));

/** The preferences with the polar of this file as my boat, or what is wrong with it. */
async function importPolar(file: File, prefs: PolarPrefs): Promise<{ prefs: PolarPrefs } | { error: string }> {
  if (file.size > 200_000) return { error: L('Fichier trop volumineux pour une polaire (200 Ko au plus).', 'File too large for a polar (200 KB at most).') };
  const parsed = parsePolar(await file.text(), file.name.replace(/\.[^.]+$/, ''));
  if (!parsed.ok) return { error: L(`Polaire refusée. ${parsed.error}`, `Polar refused. ${parsed.error}`) };
  // A new file replaces the imported polar and the edits made to the previous one
  const { custom: _old, ...edits } = prefs.edits;
  return { prefs: { ...withoutLived(prefs), profile: 'custom', custom: parsed.polar, edits } };
}

export function openBoatPicker(deps: BoatPickerDeps): void {
  const back = document.activeElement as HTMLElement | null;
  const prefs = () => loadPolarPrefs();
  const save = (next: PolarPrefs) => {
    savePolarPrefs(next);
    deps.onChange(next);
  };
  const choose = (polar: Polar) => {
    save(chooseBoat(prefs(), polar));
    deps.announce(L(`Mon bateau : ${polar.label}.`, `My boat: ${polar.label}.`));
    dialog.close();
  };

  const row = (id: string, name: string, detail: string, take: () => Polar) => {
    const on = profilePolar(prefs()).id === id;
    return h('li', null, h('button.boats__row', { type: 'button', 'aria-pressed': String(on), onclick: () => choose(take()) }, h('span.boats__name', null, name), h('span.boats__detail', null, detail), on ? icon(ICONS.check) : null));
  };
  const section = (title: string, ...rows: HTMLElement[]) => h('section.boats__group', null, h('h3', null, title), h('ul.boats__list', null, ...rows));
  const modelRow = (b: BoatModel) => row(b.id, b.model, `${metres.format(b.loa)} m · ${sampleText(b.count)}`, () => b.polar());
  const knownRow = (p: Polar) => row(p.id, p.label, p.loa ? `${metres.format(p.loa)} m` : p.id === 'custom' ? L('fichier importé', 'imported file') : L('profil générique', 'generic profile'), () => p);
  const brandName = (brand: string) => brand || L('Chantiers divers', 'Various builders');

  const input = h('input.input.boats__input', { type: 'search', 'aria-label': L('Chercher un modèle de bateau', 'Search for a boat model'), placeholder: 'J/109, Sun Fast 3300, First 31.7', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search' });
  const said = h('p.boats__said', { role: 'status' });
  const results = h('div.boats__results', { hidden: true });
  const brands = h('div.boats__brands');

  /* The file of one's own */
  const fileInput = h('input.sr-only', { type: 'file', accept: '.pol,.csv,.tsv,.txt,text/plain,text/csv', tabindex: '-1', 'aria-hidden': 'true', dataset: { import: 'polar' } });
  const fileError = h('p.state--error.small', { role: 'alert', hidden: true });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    const r = await importPolar(file, prefs());
    if ('error' in r) {
      fileError.textContent = r.error;
      fileError.hidden = false;
      return;
    }
    save(r.prefs);
    deps.announce(L(`Polaire « ${r.prefs.custom!.label} » importée.`, `Polar “${r.prefs.custom!.label}” imported.`));
    dialog.close();
  });

  const lived = createLivedPanel({
    announce: deps.announce,
    onChange: (next) => {
      save(next);
      showCrew();
    }
  });
  const p = prefs();
  const last = [...p.boats, ...(p.custom ? [p.custom] : [])];
  const browse = h(
    'div.boats__browse',
    null,
    lived.root,
    last.length ? section(L('Derniers bateaux', 'Last boats'), ...last.map(knownRow)) : null,
    brands,
    section(L('Bateaux génériques', 'Generic boats'), ...BUILTIN_POLARS.map(knownRow)),
    h(
      'div.boats__file',
      null,
      h('button.btn', { type: 'button', onclick: () => fileInput.click() }, icon(ICONS.upload), L('Importer un fichier', 'Import a file')),
      h('span.muted.small', null, L('Polaire de votre voilier ou de votre logiciel (.pol, .csv, .txt).', 'Polar from your sailmaker or your software (.pol, .csv, .txt).')),
      fileInput,
      fileError
    )
  );

  /* The models, read when the picker opens */
  let boats: BoatModel[] | null = null;
  function brandGroup(brand: string, models: BoatModel[]): HTMLElement {
    const list = h('ul.boats__list');
    const d = h('details.boats__brand', null, h('summary', null, h('span', null, brandName(brand)), h('span.boats__detail', null, count.format(models.length))), list);
    // Hundreds of rows: built when a brand is opened
    d.addEventListener('toggle', () => {
      if (d.open && !list.childElementCount) list.append(...models.map(modelRow));
    });
    return d;
  }
  function showBrands(list: BoatModel[]) {
    const groups = groupByBrand(list);
    const size = (g: { brand: string; boats: BoatModel[] }) => (g.brand ? g.boats.reduce((n, b) => n + b.count, 0) : 0);
    const common = new Set([...groups].sort((a, b) => size(b) - size(a)).slice(0, COMMON_BRANDS));
    const rest = groups.filter((g) => !common.has(g));
    brands.append(h('h3', null, L('Par chantier', 'By builder')), ...groups.filter((g) => common.has(g)).map((g) => brandGroup(g.brand, g.boats)));
    if (rest.length) brands.append(h('details.boats__brand.boats__brand--all', null, h('summary', null, h('span', null, L('Autres chantiers', 'Other builders')), h('span.boats__detail', null, count.format(rest.length))), h('div.boats__rest', null, ...rest.map((g) => brandGroup(g.brand, g.boats)))));
  }
  function read() {
    clear(brands);
    const wait = window.setTimeout(() => brands.append(h('p.boats__wait', { role: 'status' }, L('Lecture des modèles…', 'Reading the models…'))), WAIT_MS);
    loadBoats(deps.get).then(
      (list) => {
        clearTimeout(wait);
        boats = list;
        clear(brands);
        showBrands(list);
        search();
      },
      () => {
        clearTimeout(wait);
        clear(brands);
        const text = L('La liste des modèles n’a pas pu être lue : il faut une connexion la première fois. Vos derniers bateaux et les génériques restent utilisables.', 'The list of models could not be read: it needs a connection the first time. Your last boats and the generic ones can still be used.');
        brands.append(h('div.state.state--error', { role: 'alert' }, text, ' ', h('button.btn', { type: 'button', onclick: read }, icon(ICONS.refresh), L('Réessayer', 'Try again'))));
      }
    );
  }

  const clearSearch = () => {
    input.value = '';
    search();
    input.focus();
  };
  function search() {
    const q = input.value.trim();
    clear(results);
    results.hidden = !q || !boats;
    browse.hidden = !results.hidden;
    said.textContent = '';
    if (!q || !boats) return;
    const found = searchBoats(boats, q);
    if (!found.length) {
      results.append(
        h('p', null, L(`Aucun modèle trouvé pour « ${q} ».`, `No model found for “${q}”.`)),
        h('p.muted', null, L('Prenez un modèle de même longueur et de même genre, un bateau générique, ou importez sa polaire.', 'Take a model of the same length and kind, a generic boat, or import its polar.')),
        h('button.btn', { type: 'button', onclick: clearSearch }, L('Voir tous les bateaux', 'See all boats'))
      );
      return;
    }
    results.append(...groupByBrand(found.slice(0, MAX_RESULTS)).map((g) => section(brandName(g.brand), ...g.boats.map(modelRow))));
    const n = count.format(found.length);
    said.textContent = found.length > MAX_RESULTS ? L(`${n} modèles, les ${MAX_RESULTS} premiers affichés.`, `${n} models, the first ${MAX_RESULTS} shown.`) : found.length === 1 ? L('1 modèle.', '1 model.') : L(`${n} modèles.`, `${n} models.`);
  }
  input.addEventListener('input', search);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      results.querySelector<HTMLElement>('.boats__row')?.click();
    } else if (e.key === 'Escape' && input.value) {
      // First the text, then the dialog
      e.preventDefault();
      clearSearch();
    }
  });

  const crewNote = h('p.small.muted');
  const crewHost = h('div');
  const sayCrew = () => {
    const pct = Math.round(prefs().efficiency * 100);
    crewNote.textContent = livedOn(prefs())
      ? L('La vitesse mesurée sert à la place. Choisir un équipage la retire.', 'The measured speed is used instead. Choosing a crew removes it.')
      : L(`Compte sur ${pct} % des vitesses ORC, calculées pour un bateau bien mené avec des voiles de régate.`, `Counts on ${pct}% of the ORC speeds, which are predicted for a well-sailed boat with racing sails.`);
  };
  function showCrew() {
    crewHost.replaceChildren(
      radioRow<Crew | ''>('crew', L('Équipage', 'Crew'), CREW_LABELS, () => (livedOn(prefs()) ? '' : (bestCrew(prefs().efficiency) ?? '')), (v) => {
        if (!v) return;
        save({ ...withoutLived(prefs()), efficiency: crewEfficiency(v) });
        lived.refresh();
        sayCrew();
      })
    );
    sayCrew();
  }
  showCrew();

  const dialog = dialogShell(L('Mon bateau', 'My boat'), h('div.boats__search', null, input, said), results, browse, h('div.boats__crew', null, crewHost, crewNote));
  dialog.classList.add('boats');
  // Escape closes the dialog, not the tool under it
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') e.stopPropagation();
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (back?.isConnected) back.focus({ preventScroll: true });
  });
  document.body.append(dialog);
  dialog.showModal();
  // A keyboard popping up over half a phone hides the brands: there the finger decides
  if (!globalThis.matchMedia?.('(pointer: coarse)').matches) input.focus();
  read();
}

/** « Mon bateau » as a button: the name of the boat, the crew, and the picker behind. */
export function boatButton(deps: BoatPickerDeps): { root: HTMLButtonElement; refresh: () => void } {
  const name = h('span.boat-button__name');
  const detail = h('span.boat-button__detail');
  const refresh = () => {
    const p = loadPolarPrefs();
    name.textContent = profilePolar(p).label;
    const measured = L('vitesse mesurée', 'measured speed');
    detail.textContent = !livedOn(p) ? crewLabel(p.efficiency) : p.efficiency === 1 ? measured : `${measured}, ${crewLabel(p.efficiency)}`;
  };
  const open = () =>
    openBoatPicker({
      ...deps,
      onChange: (p) => {
        refresh();
        deps.onChange(p);
      }
    });
  const root = h('button.boat-button', { type: 'button', 'aria-haspopup': 'dialog', onclick: open }, h('span.boat-button__label', null, L('Mon bateau', 'My boat')), h('span.sr-only', null, ' '), name, h('span.sr-only', null, ', '), detail);
  refresh();
  return { root, refresh };
}
