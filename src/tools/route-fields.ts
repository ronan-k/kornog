/**
 * Departure, arrival and the steps between: one search field each. The slots are the route; an empty
 * one waits for a place, chosen in the list, typed, or tapped on the map.
 */
import type { AppContext } from '../app';
import { L } from '../i18n';
import type { RoutePoint } from '../state/route-link';
import { clear, h, icon, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { LOCATION_HELP } from './location-help';
import { askPosition, findPlaces, localSuggestions, MY_POSITION, type KnownPlaces, type PlaceKind, type PlaceOption } from './place-search';
import { pointLabel, rememberPlace } from './route-store';

export type Slot = RoutePoint | null;

export interface RouteFieldsDeps {
  ctx: Pick<AppContext, 'client' | 'map' | 'announce'>;
  known(): KnownPlaces;
  /** A place was chosen, moved or taken away by hand. `tapped`: on the map, where it is in sight already. */
  onChange(tapped: boolean): void;
  /** A field is being typed in, the map is waited for, or neither. */
  onEditing(state: 'typing' | 'map' | null): void;
}

export interface RouteFields {
  root: HTMLElement;
  slots(): readonly Slot[];
  /** Show these places, without telling `onChange`. */
  set(slots: readonly Slot[]): void;
  /** A tap on the map: for the field being edited, else the first empty one, else a step at the end. */
  tap(p: RoutePoint): void;
  /** Fill one place with the position of the device. */
  locate(i: number, quiet?: boolean): Promise<boolean>;
  focus(i: number): void;
  /** A name found for a place already there. */
  name(i: number, name: string): void;
}

type Choice = PlaceOption | { kind: 'map' };

const DEBOUNCE_MS = 250;
const BLUR_MS = 150;
const KIND_LABEL: Partial<Record<PlaceKind, string>> = { home: L('Mon port', 'My home port'), favourite: L('Favori', 'Favourite'), recent: L('Récent', 'Recent') };
const KIND_ICON: Record<PlaceKind | 'map', string> = { here: ICONS.locate, home: ICONS.port, favourite: ICONS.star, recent: ICONS.refresh, place: ICONS.search, map: ICONS.map };

function locationError(e: { code?: number } | null): string {
  if (!e) return L('Votre navigateur ne permet pas de vous localiser. Cherchez un lieu à la place.', 'Your browser cannot locate you. Search for a place instead.');
  if (e.code === 1) return L(`Localisation refusée. ${LOCATION_HELP}`, `Location refused. ${LOCATION_HELP}`);
  return L('Votre position n’a pas pu être trouvée. Réessayez ou cherchez un lieu.', 'Your position could not be found. Try again or search for a place.');
}

export function createRouteFields({ ctx, known, onChange, onEditing }: RouteFieldsDeps): RouteFields {
  let slots: Slot[] = [null, null];
  /** The field a tap on the map is for. */
  let active: number | null = null;
  let locating: number | null = null;

  const listId = uid('route-places');
  const rows = h('div.route-places__rows');
  const listbox = h('ul.route-places__list', { id: listId, role: 'listbox', 'aria-label': L('Lieux proposés', 'Suggested places'), hidden: true });
  const note = h('p.route-places__note.muted.small', { role: 'status', hidden: true });
  const error = h('p.state--error.small.route-places__error', { role: 'alert', hidden: true });
  const swap = h('button.btn.btn--icon.route-places__swap', { type: 'button', 'aria-label': L('Inverser le départ et l’arrivée', 'Swap departure and arrival'), title: L('Inverser', 'Swap') }, icon(ICONS.swap));
  const addStep = h('button.btn.btn--quiet.route-places__add', { type: 'button' }, icon(ICONS.plus), L('Ajouter une étape', 'Add a stop'));
  const root = h('div.route-places', { role: 'group', 'aria-label': L('Départ et arrivée', 'Departure and arrival') }, h('div.route-places__box', null, rows, swap), error, note, listbox, addStep);

  const labelOf = (i: number) => (i === 0 ? L('Départ', 'Departure') : i === slots.length - 1 ? L('Arrivée', 'Arrival') : L(`Étape ${i}`, `Stop ${i}`));
  const lower = (i: number) => (i === 0 ? L('le départ', 'the departure') : i === slots.length - 1 ? L('l’arrivée', 'the arrival') : L(`l’étape ${i}`, `stop ${i}`));
  const inputs = () => [...rows.querySelectorAll<HTMLInputElement>('input')];

  /* ---------- the list of suggestions, one for all the fields ---------- */
  let choices: Choice[] = [];
  let current = -1;
  let openFor: HTMLInputElement | null = null;
  let timer = 0;
  let abort: AbortController | null = null;

  function setCurrent(i: number) {
    current = i;
    [...listbox.children].forEach((li, k) => li.setAttribute('aria-selected', String(k === i)));
    const li = listbox.children[i] as HTMLElement | undefined;
    if (li) {
      openFor?.setAttribute('aria-activedescendant', li.id);
      li.scrollIntoView?.({ block: 'nearest' });
    } else openFor?.removeAttribute('aria-activedescendant');
  }

  function showChoices(input: HTMLInputElement, list: Choice[], text?: string) {
    if (openFor && openFor !== input) closeList();
    choices = ctx.map ? [...list, { kind: 'map' }] : list;
    clear(listbox);
    choices.forEach((c, i) => {
      const name = c.kind === 'here' ? MY_POSITION : c.kind === 'map' ? L('Choisir sur la carte', 'Choose on the map') : pointLabel(c.point!);
      const detail = c.kind === 'map' ? '' : (c.detail ?? KIND_LABEL[c.kind] ?? '');
      listbox.append(h('li.route-places__option', { id: `${listId}-${i}`, role: 'option', 'aria-selected': 'false', onmousedown: (e: Event) => e.preventDefault(), onclick: () => pick(input, c) }, icon(KIND_ICON[c.kind]), h('span.route-places__name', null, name), detail ? h('span.route-places__detail.muted.small', null, detail) : null));
    });
    openFor = input;
    listbox.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    setCurrent(-1);
    note.textContent = text ?? '';
    note.hidden = !text;
  }

  function closeList() {
    clearTimeout(timer);
    abort?.abort();
    abort = null;
    listbox.hidden = true;
    note.hidden = true;
    openFor?.setAttribute('aria-expanded', 'false');
    openFor?.removeAttribute('aria-activedescendant');
    openFor = null;
    choices = [];
  }

  async function search(input: HTMLInputElement, text: string) {
    abort?.abort();
    const ctrl = new AbortController();
    abort = ctrl;
    const mine = localSuggestions(text, known());
    try {
      const found = await findPlaces(ctx, text, ctrl.signal);
      if (ctrl.signal.aborted || openFor !== input) return;
      const all = [...mine, ...found];
      showChoices(input, all, all.length ? undefined : L(`Aucun lieu trouvé pour « ${text.trim()} ».`, `No place found for “${text.trim()}”.`));
    } catch {
      if (ctrl.signal.aborted || openFor !== input) return;
      showChoices(input, mine, L('La recherche n’a pas abouti. Vérifiez la connexion, ou touchez la carte.', 'The search failed. Check the connection, or tap the map.'));
    }
  }

  /* ---------- what a choice does ---------- */
  function fill(i: number, p: Slot, tapped = false) {
    if (locating === i) locating = null;
    slots[i] = p;
    if (p) rememberPlace(p);
    active = null;
    error.hidden = true;
    render();
    onChange(tapped);
  }

  function pick(input: HTMLInputElement, c: Choice) {
    const i = Number(input.dataset.slot);
    closeList();
    if (c.kind === 'map') {
      input.blur();
      active = i;
      note.textContent = L(`Touchez la carte pour placer ${lower(i)}.`, `Tap the map to place ${lower(i)}.`);
      note.hidden = false;
      onEditing('map');
      return;
    }
    if (c.kind === 'here') {
      // Drawn again while the finger is still there, a field with the focus would open the keyboard
      if (matchMedia('(pointer: coarse)').matches) {
        input.blur();
        active = null;
      }
      return void locate(i).then((ok) => ok && next());
    }
    fill(i, { ...c.point! });
    next();
  }

  /** On to the field still empty; nothing to type once every place is known. */
  function next() {
    const empty = slots.indexOf(null);
    if (empty >= 0) return focus(empty);
    (document.activeElement as HTMLElement | null)?.blur?.();
    onEditing(null);
  }

  async function locate(i: number, quiet = false): Promise<boolean> {
    locating = i;
    render();
    try {
      const p = await askPosition();
      if (locating !== i) return false;
      locating = null;
      fill(i, p);
      return true;
    } catch (e) {
      if (locating !== i) return false;
      locating = null;
      render();
      if (!quiet) {
        error.textContent = locationError(e as { code?: number } | null);
        error.hidden = false;
      }
      return false;
    }
  }

  function tap(p: RoutePoint) {
    // The place being located is as good as filled
    const empty = slots.findIndex((s, k) => !s && k !== locating);
    const i = active ?? (empty >= 0 ? empty : slots.length);
    const label = i < slots.length ? labelOf(i) : L('Arrivée', 'Arrival');
    closeList();
    fill(Math.min(i, slots.length), { ...p }, true);
    onEditing(null);
    ctx.announce(L(`${label} placé sur la carte.`, `${label} placed on the map.`));
  }

  function move(i: number, dir: 1 | -1) {
    const j = i + dir;
    if (j < 0 || j >= slots.length) return;
    [slots[i], slots[j]] = [slots[j], slots[i]];
    closeList();
    render();
    onChange(false);
    ctx.announce(L(`${pointLabelOf(j)} : ${lower(j)}.`, `${pointLabelOf(j)}: ${lower(j)}.`));
    inputs()[j]?.focus({ preventScroll: true });
    closeList();
  }
  const pointLabelOf = (i: number) => (slots[i] ? pointLabel(slots[i]!) : L('Champ vide', 'Empty field'));

  swap.addEventListener('click', () => {
    locating = null;
    slots.reverse();
    closeList();
    render();
    onChange(false);
    ctx.announce(L('Départ et arrivée inversés.', 'Departure and arrival swapped.'));
  });
  addStep.addEventListener('click', () => {
    slots.splice(slots.length - 1, 0, null);
    render();
    focus(slots.length - 2);
  });

  /* ---------- the fields ---------- */
  function focus(i: number) {
    inputs()[i]?.focus();
  }

  function field(i: number): HTMLElement {
    const slot = slots[i];
    const many = slots.length > 2;
    const step = i > 0 && i < slots.length - 1;
    const shown = () => locating === i ? L('Recherche de votre position…', 'Finding your position…') : slots[i] ? pointLabel(slots[i]!) : '';
    const input = h('input.route-places__input', {
      type: 'text',
      role: 'combobox',
      value: shown(),
      'aria-label': labelOf(i),
      'aria-autocomplete': 'list',
      'aria-expanded': 'false',
      'aria-controls': listId,
      placeholder: i === 0 ? L('Port, lieu ou carte', 'Port, place or map') : step ? L('Lieu de passage', 'Place to pass') : L('Où allez-vous ?', 'Where to?'),
      autocomplete: 'off',
      spellcheck: 'false',
      enterkeyhint: 'search',
      dataset: { slot: String(i) },
      class: slot && !slot.name ? 'route-places__input--coords' : undefined
    });
    if (locating === i) input.setAttribute('aria-busy', 'true');
    let typed = false;
    input.addEventListener('focus', () => {
      active = i;
      typed = false;
      input.select();
      onEditing('typing');
      showChoices(input, localSuggestions('', known()));
    });
    input.addEventListener('input', () => {
      typed = true;
      if (locating === i) locating = null;
      clearTimeout(timer);
      const text = input.value;
      showChoices(input, localSuggestions(text, known()));
      if (text.trim().length > 1) timer = window.setTimeout(() => void search(input, text), DEBOUNCE_MS);
      else abort?.abort();
    });
    input.addEventListener('blur', () => {
      setTimeout(() => {
        // Rebuilt, or focused again: nothing to undo
        if (!input.isConnected || document.activeElement === input) return;
        if (openFor === input) closeList();
        if (typed && !input.value.trim() && slots[i]) return fill(i, null);
        input.value = shown();
        if (!root.contains(document.activeElement) && note.hidden) onEditing(null);
      }, BLUR_MS);
    });
    input.addEventListener('keydown', (e) => {
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        return move(i, e.key === 'ArrowUp' ? -1 : 1);
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (openFor !== input) return showChoices(input, localSuggestions(typed ? input.value : '', known()));
        const n = choices.length || 1;
        setCurrent(e.key === 'ArrowDown' ? (current + 1) % n : (current - 1 + n) % n);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        // The first place found, never « Choisir sur la carte » by surprise
        const c = choices[current] ?? choices.find((x) => x.kind !== 'map');
        if (c && openFor === input) pick(input, c);
      } else if (e.key === 'Escape' && openFor === input) {
        e.preventDefault();
        e.stopPropagation();
        input.value = shown();
        typed = false;
        closeList();
      }
    });
    const mark = h('span.route-places__mark', { 'aria-hidden': 'true', class: i === 0 ? 'route-places__mark--start' : step ? 'route-places__mark--step' : 'route-places__mark--end' }, step ? String(i) : null);
    return h(
      'div.route-places__row',
      null,
      mark,
      h('span.route-places__label', { 'aria-hidden': 'true' }, labelOf(i)),
      input,
      many && i > 0 ? h('button.btn.btn--icon.btn--quiet', { type: 'button', 'aria-label': L(`Avancer ${lower(i)}`, `Move ${lower(i)} earlier`), title: L('Avancer', 'Move earlier'), onclick: () => move(i, -1) }, h('span', { 'aria-hidden': 'true' }, '↑')) : null,
      many
        ? h('button.btn.btn--icon.btn--quiet', { type: 'button', 'aria-label': L(`Retirer ${lower(i)}`, `Remove ${lower(i)}`), title: L('Retirer', 'Remove'), onclick: () => {
            slots.splice(i, 1);
            closeList();
            render();
            onChange(false);
            focusAfterRemoval(i);
          } }, icon(ICONS.close))
        : null
    );
  }
  function focusAfterRemoval(i: number) {
    (rows.querySelectorAll<HTMLElement>('.route-places__row')[Math.min(i, slots.length - 1)]?.querySelector<HTMLElement>('button') ?? addStep).focus({ preventScroll: true });
  }

  function render() {
    // A field rebuilt while it has the focus gives it to the one in its place
    const held = inputs().indexOf(document.activeElement as HTMLInputElement);
    if (openFor) closeList();
    clear(rows);
    rows.append(...slots.map((_, i) => field(i)));
    swap.hidden = slots.length !== 2;
    if (held >= 0 && held < slots.length && active !== null) inputs()[held].focus({ preventScroll: true });
  }
  render();

  return {
    root,
    slots: () => slots,
    set: (next) => {
      slots = next.length >= 2 ? next.map((s) => (s ? { ...s } : null)) : [next[0] ?? null, null];
      if (active !== null && active >= slots.length) active = null;
      render();
    },
    tap,
    locate,
    focus,
    name: (i, name) => {
      const slot = slots[i];
      if (!slot) return;
      slot.name = name;
      const input = inputs()[i];
      if (!input || document.activeElement === input) return;
      input.value = name;
      input.classList.remove('route-places__input--coords');
    }
  };
}
