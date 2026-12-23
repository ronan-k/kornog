/** « Mes routes »: the routes saved on this device, to open, start, rename or delete (with a way back). */
import { L } from '../i18n';
import { clear, h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import type { Notices } from '../ui/notices';
import type { SavedRoute, SavedRoutes } from './route-store';

export interface SavedListDeps {
  routes: SavedRoutes;
  notices: Notices;
  announce(text: string): void;
  onOpen(r: SavedRoute): void;
  onNavigate(r: SavedRoute): void;
}

const NOTICE = 'route-deleted';

export function createSavedList({ routes, notices, announce, onOpen, onNavigate }: SavedListDeps): { root: HTMLDetailsElement; destroy: () => void } {
  const summary = h('summary');
  const list = h('ul.route-saved__list');
  const root = h('details.route-saved', { open: true }, summary, list) as HTMLDetailsElement;
  let editing: string | null = null;

  const focusOn = (id: string, action: string) => list.querySelector<HTMLElement>(`[data-route="${id}"] [data-do="${action}"]`)?.focus({ preventScroll: true });

  function row(r: SavedRoute): HTMLElement {
    if (editing === r.id) {
      const input = h('input.input', { type: 'text', value: r.name, maxlength: '80', 'aria-label': L('Nom de la route', 'Name of the route'), autocomplete: 'off' });
      const done = (save: boolean) => {
        if (editing !== r.id) return;
        editing = null;
        const name = input.value;
        if (save && name.trim() && name.trim() !== r.name) routes.rename(r.id, name);
        else render();
        focusOn(r.id, 'rename');
      };
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        done(e.key === 'Enter');
      });
      return h('li.route-saved__row', { dataset: { route: r.id } }, input, h('button.btn', { type: 'button', onclick: () => done(true) }, L('Enregistrer le nom', 'Save the name')));
    }
    const action = (what: string, label: string, title: string, glyph: string, run: () => void) => h('button.btn.btn--icon.btn--quiet', { type: 'button', 'aria-label': label, title, dataset: { do: what }, onclick: run }, icon(glyph));
    return h(
      'li.route-saved__row',
      { dataset: { route: r.id } },
      h('button.btn.btn--quiet.route-saved__open', { type: 'button', 'aria-label': L(`Ouvrir ${r.name}`, `Open ${r.name}`), dataset: { do: 'open' }, onclick: () => onOpen(r) }, icon(ICONS.route), h('span', null, r.name)),
      action('go', L(`Démarrer la navigation sur ${r.name}`, `Start navigating ${r.name}`), L('Démarrer', 'Start'), ICONS.navigate, () => onNavigate(r)),
      action('rename', L(`Renommer ${r.name}`, `Rename ${r.name}`), L('Renommer', 'Rename'), ICONS.pencil, () => {
        editing = r.id;
        render();
        const input = list.querySelector<HTMLInputElement>('input');
        input?.focus();
        input?.select();
      }),
      action('delete', L(`Supprimer ${r.name}`, `Delete ${r.name}`), L('Supprimer', 'Delete'), ICONS.trash, () => {
        const undo = routes.remove(r.id);
        announce(L(`Route supprimée : ${r.name}.`, `Route deleted: ${r.name}.`));
        notices.show({ id: NOTICE, kind: 'info', text: L(`Route supprimée : ${r.name}.`, `Route deleted: ${r.name}.`), timeout: 10_000, actions: [{ label: L('Annuler', 'Undo'), run: undo }] });
        (list.querySelector<HTMLElement>('[data-do="open"]') ?? summary).focus({ preventScroll: true });
      })
    );
  }

  function render() {
    const items = routes.list();
    root.hidden = items.length === 0;
    summary.textContent = L(`Mes routes (${items.length})`, `My routes (${items.length})`);
    clear(list);
    list.append(...items.map(row));
  }
  render();
  return { root, destroy: routes.subscribe(render) };
}
