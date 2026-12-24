/**
 * Favourite places, kept on this device (localStorage), with JSON export and import.
 * The menu lists them to fly there; the star toggle sits in the point panel header.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { flyTo } from '../map/map';
import { clear, h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { onOtherTab, safeStorage } from '../state/storage';
import { formatLatLon } from './geo';

export interface Favourite {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** ISO timestamp. */
  addedAt: string;
}

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

const KEY = 'kornog.favourites.v1';
/** Two places closer than this (degrees, about 10 m) are the same favourite. */
const SAME_PLACE = 1e-4;

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function isLat(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= -90 && v <= 90;
}
function isLon(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= -180 && v <= 180;
}

export class Favourites {
  private items: Favourite[] = [];
  private listeners = new Set<(items: readonly Favourite[]) => void>();

  /** The last write was refused: the list in memory is ahead of the stored one. */
  private unsaved = false;
  private stopHearing = () => {};

  constructor(private storage: KeyValueStorage | undefined = safeStorage()) {
    this.refresh();
  }

  /** Another tab may have written: every change starts from what is stored now, as each write replaces the whole list. */
  private refresh(): void {
    if (this.unsaved) return;
    try {
      const raw = this.storage?.getItem(KEY);
      this.items = raw ? parseList(JSON.parse(raw)) : [];
    } catch {
      this.items = [];
    }
  }

  list(): readonly Favourite[] {
    return this.items;
  }

  has(lat: number, lon: number): boolean {
    return this.find(lat, lon) !== undefined;
  }

  find(lat: number, lon: number): Favourite | undefined {
    return this.items.find((f) => Math.abs(f.lat - lat) < SAME_PLACE && Math.abs(f.lon - lon) < SAME_PLACE);
  }

  /** Add a place; returns the existing favourite when the place is already saved. */
  add(name: string, lat: number, lon: number): Favourite {
    this.refresh();
    const existing = this.find(lat, lon);
    if (existing) return existing;
    const fav: Favourite = { id: newId(), name: name.trim() || formatLatLon(lat, lon), lat, lon, addedAt: new Date().toISOString() };
    this.items = [...this.items, fav];
    this.commit();
    return fav;
  }

  remove(id: string): void {
    this.refresh();
    const next = this.items.filter((f) => f.id !== id);
    if (next.length === this.items.length) return;
    this.items = next;
    this.commit();
  }

  rename(id: string, name: string): void {
    const to = name.trim().slice(0, 200);
    if (!to) return;
    this.refresh();
    this.items = this.items.map((f) => (f.id === id ? { ...f, name: to } : f));
    this.commit();
  }

  exportJson(): string {
    return JSON.stringify({ app: 'kornog', version: 1, favourites: this.items }, null, 2);
  }

  /**
   * Merge favourites from an exported file. The whole file is validated first: a malformed file
   * throws an Error with a French message and changes nothing. Returns how many were added.
   */
  importJson(text: string): number {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(L('Ce fichier n’est pas un fichier de favoris Kornog valide (JSON illisible).', 'This file is not a valid Kornog favourites file (unreadable JSON).'));
    }
    const list = Array.isArray(data) ? data : (data as { favourites?: unknown } | null)?.favourites;
    if (!Array.isArray(list)) throw new Error(L('Ce fichier ne contient pas de liste de favoris Kornog.', 'This file does not contain a list of Kornog favourites.'));
    const incoming = parseList(list, true);
    this.refresh();
    let added = 0;
    const next = [...this.items];
    for (const f of incoming) {
      if (next.some((x) => Math.abs(x.lat - f.lat) < SAME_PLACE && Math.abs(x.lon - f.lon) < SAME_PLACE)) continue;
      next.push({ ...f, id: next.some((x) => x.id === f.id) ? newId() : f.id });
      added++;
    }
    if (added > 0) {
      this.items = next;
      this.commit();
    }
    return added;
  }

  subscribe(listener: (items: readonly Favourite[]) => void): () => void {
    if (!this.listeners.size) {
      this.stopHearing = onOtherTab(KEY, () => {
        this.refresh();
        this.notify();
      });
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) this.stopHearing();
    };
  }

  private notify() {
    for (const l of this.listeners) l(this.items);
  }

  private commit() {
    try {
      this.storage?.setItem(KEY, JSON.stringify(this.items));
      // Without storage too, the list lasts for this visit
      this.unsaved = !this.storage;
    } catch {
      this.unsaved = true;
    }
    this.notify();
  }
}

/** Validate a list of favourites; with `strict`, the first bad entry throws a French error. */
function parseList(list: unknown, strict = false): Favourite[] {
  if (!Array.isArray(list)) {
    if (strict) throw new Error(L('Ce fichier ne contient pas de liste de favoris Kornog.', 'This file does not contain a list of Kornog favourites.'));
    return [];
  }
  const out: Favourite[] = [];
  list.forEach((raw, i) => {
    const r = raw as Partial<Favourite> | null;
    const ok = r && typeof r === 'object' && typeof r.name === 'string' && r.name.trim() !== '' && r.name.length <= 200 && isLat(r.lat) && isLon(r.lon);
    if (!ok) {
      if (strict) throw new Error(L(`Ce fichier de favoris est invalide : l’entrée ${i + 1} n’a pas de nom ou de coordonnées valides. Aucun favori n’a été importé.`, `This favourites file is not valid: entry ${i + 1} has no valid name or coordinates. No favourite was imported.`));
      return;
    }
    out.push({
      id: typeof r.id === 'string' && r.id ? r.id : newId(),
      name: r.name!.trim(),
      lat: r.lat!,
      lon: r.lon!,
      addedAt: typeof r.addedAt === 'string' && !Number.isNaN(Date.parse(r.addedAt)) ? r.addedAt : new Date().toISOString()
    });
  });
  return out;
}

function openFavourite(ctx: AppContext, f: Favourite) {
  flyTo(ctx, f.lon, f.lat, 9);
  ctx.store.update({ point: { lat: f.lat, lon: f.lon, tab: 'forecast', name: f.name } });
}

/** Run `cleanup` once `el` has been attached and then removed from the document. */
function whenDetached(el: HTMLElement, cleanup: () => void): () => boolean {
  let seen = false;
  return () => {
    if (el.isConnected) seen = true;
    else if (seen) {
      cleanup();
      return true;
    }
    return false;
  };
}

/** Saved where no name was found: its name is its position, in the language of that day. */
const isUnnamed = (f: Favourite) => /^\d+°.*′ [NS], \d+°.*′ [EOW]$/.test(f.name);

export function createFavouritesMenu(ctx: AppContext, favs: Favourites): HTMLElement {
  const list = h('ul.favs__list', { 'aria-label': L('Favoris', 'Favourites') });
  const fileInput = h('input.sr-only', { type: 'file', accept: '.json,application/json', tabindex: '-1', 'aria-hidden': 'true' });
  const importBtn = h('button.btn', { type: 'button', onclick: () => fileInput.click() }, icon(ICONS.upload), L('Importer', 'Import'));
  const exportBtn = h(
    'button.btn',
    {
      type: 'button',
      onclick: () => {
        const blob = new Blob([favs.exportJson()], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = h('a', { href: url, download: L(`kornog-favoris-${new Date().toISOString().slice(0, 10)}.json`, `kornog-favourites-${new Date().toISOString().slice(0, 10)}.json`) });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    },
    icon(ICONS.download),
    L('Exporter', 'Export')
  );

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    try {
      const added = favs.importJson(await file.text());
      const text = added === 0 ? L('Aucun nouveau favori : tous étaient déjà enregistrés.', 'No new favourite: all of them were already saved.') : added === 1 ? L('1 favori importé.', '1 favourite imported.') : L(`${added} favoris importés.`, `${added} favourites imported.`);
      ctx.notices.show({ id: 'favourites-import', kind: 'info', text });
      ctx.announce(text);
    } catch (e) {
      ctx.notices.show({ id: 'favourites-import', kind: 'error', text: (e as Error).message });
    }
  });

  const render = () => {
    clear(list);
    const items = favs.list();
    exportBtn.disabled = items.length === 0;
    if (items.length === 0) {
      list.append(h('li.favs__empty.muted.small', null, L('Aucun favori pour l’instant. Ouvrez un lieu puis touchez l’étoile pour l’ajouter.', 'No favourites yet. Open a place, then tap the star to add it.')));
      return;
    }
    for (const f of items) {
      const unnamed = isUnnamed(f);
      const row = h(
          'li.favs__item',
          null,
          h(
            'button.btn.btn--quiet.favs__open',
            { type: 'button', onclick: () => openFavourite(ctx, f) },
            icon(ICONS.star),
            h('span.favs__text', null, h('span.favs__name', null, unnamed ? formatLatLon(f.lat, f.lon) : f.name), unnamed ? null : h('span.favs__coords.muted.small', null, formatLatLon(f.lat, f.lon)))
          ),
          unnamed ? h('button.btn', { type: 'button', 'aria-label': L(`Nommer ${f.name}`, `Name ${f.name}`), onclick: () => ask(row, f) }, L('Nommer', 'Name')) : null,
          h(
            'button.btn.btn--icon',
            {
              type: 'button',
              'aria-label': L(`Retirer ${f.name} des favoris`, `Remove ${f.name} from favourites`),
              title: L('Retirer des favoris', 'Remove from favourites'),
              onclick: () => {
                favs.remove(f.id);
                ctx.announce(L(`${f.name} retiré des favoris.`, `${f.name} removed from favourites.`));
              }
            },
            icon(ICONS.trash)
          )
      );
      list.append(row);
    }
  };

  /** The row becomes the field of its name; Escape gives it back. */
  const ask = (row: HTMLElement, f: Favourite) => {
    const input = h('input.input.favs__input', { type: 'text', maxlength: '60', 'aria-label': L('Nom du lieu', 'Name of the place'), placeholder: L('Nom du lieu', 'Name of the place'), enterkeyhint: 'done', autocomplete: 'off' });
    const form = h('form.favs__form', {
      onsubmit: (e: Event) => {
        e.preventDefault();
        const name = input.value.trim();
        if (!name) return render();
        favs.rename(f.id, name);
        ctx.announce(L(`Favori nommé ${name}.`, `Favourite named ${name}.`));
      },
      onkeydown: (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        render();
      }
    }, input, h('button.btn', { type: 'submit' }, L('Enregistrer', 'Save')));
    row.replaceChildren(form);
    input.focus();
  };

  const el = h('section.favs', { 'aria-label': L('Favoris', 'Favourites') }, list, h('div.favs__actions', null, exportBtn, importBtn, fileInput));
  render();
  let unsubscribe = () => {};
  const detached = whenDetached(el, () => unsubscribe());
  unsubscribe = favs.subscribe(() => {
    if (!detached()) render();
  });
  return el;
}

export function createFavouriteToggle(ctx: AppContext, favs: Favourites, nameNear: (lat: number, lon: number) => string | null = () => null): HTMLElement {
  const btn = h('button.btn.btn--icon.fav-toggle', { type: 'button', 'aria-label': L('Favori', 'Favourite'), 'aria-pressed': 'false' }, icon(ICONS.star));

  const sync = () => {
    const p = ctx.store.get().point;
    btn.hidden = !p;
    const on = !!p && favs.has(p.lat, p.lon);
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? L('Retirer des favoris', 'Remove from favourites') : L('Ajouter aux favoris', 'Add to favourites');
  };

  btn.addEventListener('click', () => {
    const p = ctx.store.get().point;
    if (!p) return;
    const existing = favs.find(p.lat, p.lon);
    const name = p.name ?? nameNear(p.lat, p.lon) ?? formatLatLon(p.lat, p.lon);
    if (existing) {
      favs.remove(existing.id);
      ctx.announce(L(`${existing.name} retiré des favoris.`, `${existing.name} removed from favourites.`));
    } else {
      favs.add(name, p.lat, p.lon);
      ctx.announce(L(`${name} ajouté aux favoris.`, `${name} added to favourites.`));
    }
  });

  sync();
  const unsubs: (() => void)[] = [];
  const detached = whenDetached(btn, () => unsubs.forEach((u) => u()));
  const onChange = () => {
    if (!detached()) sync();
  };
  unsubs.push(favs.subscribe(onChange), ctx.store.on(['point'], onChange));
  return btn;
}
