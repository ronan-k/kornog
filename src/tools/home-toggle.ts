/** « Mon port » in the header of a place: the app opens on it from then on. */
import { L } from '../i18n';
import type { AppContext } from '../app';
import type { HomePort } from '../state/home';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { formatLatLon } from './geo';

export function createHomeToggle(ctx: AppContext, home: HomePort, nameNear: (lat: number, lon: number) => string | null): HTMLElement {
  const btn = h('button.btn.btn--icon.home-toggle', { type: 'button', 'aria-label': L('Mon port', 'My port'), 'aria-pressed': 'false' }, icon(ICONS.home));
  const sync = () => {
    const p = ctx.store.get().point;
    btn.hidden = !p;
    const on = !!p && home.is(p.lat, p.lon);
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? L('C’est votre port : Kornog s’ouvre ici', 'This is your port: Kornog opens here') : L('En faire mon port : Kornog s’ouvrira ici', 'Make it my port: Kornog will open here');
  };
  btn.addEventListener('click', () => {
    const p = ctx.store.get().point;
    if (!p) return;
    const before = home.get();
    const removed = home.is(p.lat, p.lon);
    const name = p.name ?? nameNear(p.lat, p.lon) ?? formatLatLon(p.lat, p.lon);
    home.set(removed ? null : { name, lat: p.lat, lon: p.lon, ...(p.region ? { region: p.region } : {}) });
    ctx.notices.show({
      id: 'home-port',
      kind: 'info',
      text: removed ? L(`${before!.name} n’est plus votre port.`, `${before!.name} is no longer your home port.`) : L(`${name} est votre port : Kornog s’ouvrira ici.`, `${name} is your home port: Kornog will open here.`),
      actions: [{ label: L('Annuler', 'Undo'), run: () => home.set(before) }]
    });
  });
  sync();
  home.subscribe(sync);
  ctx.store.on(['point'], sync);
  return btn;
}
