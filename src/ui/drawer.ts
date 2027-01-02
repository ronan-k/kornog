/**
 * Layer chooser: a rail of categories and a drawer with that category's layers, the altitude
 * level, and the map overlays (particles, isolines, radar and satellite, palette, globe).
 * On small screens the rail folds into one "Couches" button and the drawer becomes a bottom sheet,
 * with the categories in a row at its top.
 */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { CATEGORY_LABELS, CATEGORY_ORDER, LAYERS, LEVELS, getLayer, isChart, type Category } from '../layers/registry';
import { particleLabel } from '../layers/particle-look';
import { seamarksShown } from '../map/chart-view';
import { setWindObserved, windObservedShown } from '../map/wind-observed';
import { DEFAULT_STATE, type AppState, type Isolines, type Observation } from '../state/store';
import { advancedFold, differing } from './advanced';
import { h, icon, uid } from './dom';
import { ICONS, type IconName } from './icons';

const CATEGORY_ICONS: Record<Category, IconName> = {
  chart: 'map',
  wind: 'wind',
  temperature: 'temperature',
  precipitation: 'precipitation',
  clouds: 'clouds',
  storms: 'storms',
  pressure: 'pressure',
  sea: 'sea',
  air: 'air',
  probability: 'probability'
};

function segmented<T extends string>(label: string, options: [T, string][], get: () => T, set: (v: T) => void): { el: HTMLElement; sync: () => void } {
  const id = uid('seg');
  const buttons = options.map(([value, text]) =>
    h('button', { type: 'button', role: 'radio', dataset: { value }, onclick: () => set(value) }, text)
  );
  const group = h('div.segmented', { role: 'radiogroup', 'aria-labelledby': id }, buttons);
  group.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const i = options.findIndex(([v]) => v === get());
    const next = options[(i + (e.key === 'ArrowRight' ? 1 : options.length - 1)) % options.length][0];
    set(next);
    queueMicrotask(() => (group.querySelector(`[data-value="${next}"]`) as HTMLElement | null)?.focus());
  });
  const sync = () => {
    for (const b of buttons) {
      const on = b.dataset.value === get();
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  };
  sync();
  return { el: h('div.drawer__field', null, h('span.drawer__label', { id }, label), group), sync };
}

function toggle(label: string, get: () => boolean, set: (v: boolean) => void): { el: HTMLElement; sync: () => void } {
  const input = h('input', { type: 'checkbox', role: 'switch', onchange: () => set(input.checked) });
  const sync = () => (input.checked = get());
  sync();
  return { el: h('label.switch', null, input, h('span.switch__track', { 'aria-hidden': 'true' }), h('span', null, label)), sync };
}

export class LayerDrawer {
  readonly rail: HTMLElement;
  readonly drawer: HTMLElement;
  readonly mobileButton: HTMLButtonElement;
  private category: Category;
  private list: HTMLElement;
  private heading: HTMLElement;
  private levelField: HTMLElement;
  private levelSelect: HTMLSelectElement;
  private railButtons = new Map<Category, HTMLButtonElement>();
  private chips = new Map<Category, HTMLButtonElement>();
  private syncers: (() => void)[] = [];
  private open = false;
  private compare = h('button.drawer__cat.drawer__compare', { type: 'button', 'data-testid': 'compare-models', hidden: true }, icon(ICONS.split), h('span', null, L('Comparer deux modèles', 'Compare two models')));

  constructor(private ctx: AppContext) {
    this.category = getLayer(ctx.store.get().layer)?.category ?? 'wind';

    for (const c of CATEGORY_ORDER) {
      const b = h(
        'button.rail__btn',
        { type: 'button', 'aria-label': CATEGORY_LABELS[c], title: CATEGORY_LABELS[c], onclick: () => this.showCategory(c, true) },
        icon(ICONS[CATEGORY_ICONS[c]]),
        h('span.rail__text', null, CATEGORY_LABELS[c])
      );
      this.railButtons.set(c, b);
    }
    this.rail = h('nav.rail.surface', { 'aria-label': L('Catégories de couches', 'Layer categories') }, [...this.railButtons.values()]);

    for (const c of CATEGORY_ORDER) this.chips.set(c, h('button.drawer__cat', { type: 'button', onclick: () => this.showCategory(c) }, icon(ICONS[CATEGORY_ICONS[c]]), h('span', null, CATEGORY_LABELS[c])));
    const categories = h('div.drawer__cats', null, h('div.drawer__chips', { role: 'group', 'aria-label': L('Catégories de couches', 'Layer categories') }, [...this.chips.values()]), this.compare);

    this.heading = h('h2.drawer__title', { id: uid('drawer') });
    this.list = h('div.drawer__list', { role: 'radiogroup', 'aria-labelledby': this.heading.id });
    this.levelSelect = h('select.select', {
      onchange: () => ctx.store.update({ level: this.levelSelect.value })
    });
    this.levelField = h('label.field', null, 'Altitude', this.levelSelect);

    const s = () => ctx.store.get();
    const particles = toggle(L('Particules', 'Particles'), () => s().particles, (v) => ctx.store.update({ particles: v }));
    const arrows = toggle(L('Flèches de vent', 'Wind arrows'), () => s().arrows, (v) => ctx.store.update({ arrows: v }));
    const globe = toggle(L('Globe 3D', '3D globe'), () => s().projection === 'globe', (v) => ctx.store.update({ projection: v ? 'globe' : 'mercator' }));
    const cvd = toggle(L('Couleurs adaptées aux daltoniens', 'Colour-blind friendly colours'), () => s().palette === 'cvd', (v) => ctx.store.update({ palette: v ? 'cvd' : 'default' }));
    const iso = segmented<Isolines>(
      L('Isolignes', 'Isolines'),
      [
        ['none', L('Aucune', 'None')],
        ['pressure', L('Pression', 'Pressure')],
        ['temperature', L('Température', 'Temperature')],
        ['geopotential', L('Géopotentiel', 'Geopotential')]
      ],
      () => s().isolines,
      (v) => ctx.store.update({ isolines: v })
    );
    const obs = segmented<Observation>(
      'Observations',
      [
        ['none', L('Aucune', 'None')],
        ['radar', 'Radar'],
        ['satellite', 'Satellite']
      ],
      () => s().obs,
      (v) => ctx.store.update({ obs: v })
    );
    const seamarks = toggle(L('Balises et phares (OpenSeaMap)', 'Marks and lights (OpenSeaMap)'), () => seamarksShown(s()), (v) => ctx.store.update(isChart(s().layer) ? { chartSeamarks: v } : { seamarks: v }));
    const detail = toggle(L('Balises détaillées, à l’essai (Open Waters)', 'Detailed marks, on trial (Open Waters)'), () => s().seamarksDetail, (v) => ctx.store.update({ seamarksDetail: v }));
    const depths = toggle(L('Profondeurs (EMODnet)', 'Depths (EMODnet)'), () => s().depths, (v) => ctx.store.update({ depths: v }));
    const observed = toggle(L('Vent observé (stations)', 'Observed wind (stations)'), () => windObservedShown(s().zoom), setWindObserved);
    const seaNote = h('p.drawer__hint.small.muted', null, L('Elles s’affichent seules quand vous zoomez (à partir du zoom 9).', 'They appear by themselves as you zoom in (from zoom 9).'));
    // Each view shows only the options that change something in it
    const perView = () => {
      const chart = isChart(s().layer);
      depths.el.hidden = !chart;
      const layer = getLayer(s().layer)!;
      particles.el.lastElementChild!.textContent = particleLabel(layer) ?? L('Particules (aucune sur cette couche)', 'Particles (none on this layer)');
      for (const el of [particles.el, iso.el, cvd.el]) el.hidden = chart;
      detail.el.hidden = !seamarksShown(s());
    };
    const comparing = () => this.compare.setAttribute('aria-pressed', String(Boolean(s().split)));
    // What the view shown can change
    const inView = (): (keyof AppState)[] => (isChart(s().layer) ? ['depths', 'chartSeamarks', 'seamarksDetail', 'arrows'] : ['particles', 'arrows', 'isolines', 'seamarks', 'seamarksDetail', 'palette']);
    const levelMoved = () => !this.levelField.hidden && s().level !== DEFAULT_STATE.level;
    const advanced = advancedFold(
      {
        testid: 'layers-advanced',
        changed: () => differing(s(), DEFAULT_STATE, inView()) + Number(levelMoved()),
        reset: () => ctx.store.update({ ...Object.fromEntries(inView().map((k) => [k, DEFAULT_STATE[k]])), ...(levelMoved() ? { level: DEFAULT_STATE.level } : {}) })
      },
      this.levelField, depths.el, particles.el, arrows.el, iso.el, seamarks.el, detail.el, seaNote, cvd.el
    );
    this.syncers.push(advanced.sync, comparing, perView, depths.sync, particles.sync, arrows.sync, globe.sync, cvd.sync, iso.sync, obs.sync, seamarks.sync, detail.sync, observed.sync);

    const close = h('button.btn.btn--icon.drawer__close', { type: 'button', 'aria-label': L('Fermer le choix des couches', 'Close the layer list'), onclick: () => this.setOpen(false) }, icon(ICONS.close));
    this.drawer = h(
      'aside.drawer.surface',
      { 'aria-label': L('Couches', 'Layers'), hidden: true, onkeydown: (e: KeyboardEvent) => e.key === 'Escape' && this.setOpen(false, true) },
      h('div.drawer__head', null, this.heading, close),
      categories,
      this.list,
      h('div.drawer__section', null, h('h3.drawer__subtitle', null, L('Sur la carte', 'On the map')), observed.el, obs.el, globe.el),
      advanced.root
    );
    this.mobileButton = h('button.btn.layers-btn', { type: 'button', 'aria-expanded': 'false', onclick: () => this.setOpen(!this.open) }, icon(ICONS.layers), L('Couches', 'Layers'));

    ctx.store.on(['layer', 'level'], (st) => {
      // The layer can change from elsewhere (navigation opens the chart): show its category
      const c = getLayer(st.layer)?.category;
      if (c) this.category = c;
      this.render();
    });
    ctx.store.subscribe(() => this.syncers.forEach((f) => f()));
    this.render();
    this.syncers.forEach((f) => f());
  }

  isOpen(): boolean {
    return this.open;
  }

  /** Two models on the map: the drawer closes, so that both sides are seen. */
  offerCompare(toggle: () => void): void {
    this.compare.hidden = false;
    this.compare.addEventListener('click', () => {
      this.setOpen(false, true);
      toggle();
    });
  }

  setOpen(open: boolean, restoreFocus = false): void {
    this.open = open;
    this.drawer.hidden = !open;
    this.mobileButton.setAttribute('aria-expanded', String(open));
    for (const [c, b] of this.railButtons) b.setAttribute('aria-expanded', String(open && c === this.category));
    if (open) this.focusList();
    else if (restoreFocus) (this.railButtons.get(this.category)!.offsetParent ? this.railButtons.get(this.category) : this.mobileButton)?.focus();
  }

  private focusList(): void {
    (this.list.querySelector<HTMLElement>('[aria-checked="true"]') ?? this.list.querySelector<HTMLElement>('[tabindex="0"]'))?.focus();
  }

  showCategory(c: Category, fromRail = false): void {
    const reopen = fromRail && this.open && c === this.category;
    this.category = c;
    // Choosing a category shows it at once: switch to its first layer unless one of its layers is already on
    const s = this.ctx.store.get();
    if (getLayer(s.layer)?.category !== c) {
      const first = LAYERS.find((l) => l.category === c);
      if (first) this.ctx.store.update({ layer: first.id, ...(first.levels?.includes(s.level) ? {} : { level: 'surface' }) });
    }
    this.render();
    this.setOpen(!reopen);
  }

  private render() {
    const s = this.ctx.store.get();
    const current = getLayer(s.layer)!;
    for (const [c, b] of this.railButtons) b.setAttribute('aria-current', String(c === current.category));
    for (const [c, b] of this.chips) b.setAttribute('aria-pressed', String(c === this.category));
    this.heading.textContent = CATEGORY_LABELS[this.category];
    const layers = LAYERS.filter((l) => l.category === this.category);
    const items = layers.map((l) => {
      const on = l.id === s.layer;
      return h(
        'button.layer-item',
        {
          type: 'button',
          role: 'radio',
          'aria-checked': String(on),
          tabindex: on || (!layers.some((x) => x.id === s.layer) && l === layers[0]) ? 0 : -1,
          dataset: { layer: l.id },
          onclick: () => {
            this.ctx.store.update({ layer: l.id, ...(l.levels?.includes(s.level) ? {} : { level: 'surface' }) });
            this.ctx.announce(L(`Couche : ${l.label}`, `Layer: ${l.label}`));
            if (matchMedia('(max-width: 767px)').matches) this.setOpen(false);
          }
        },
        h('span.layer-item__label', null, l.label),
        l.description ? h('span.layer-item__desc', null, l.description) : null
      );
    });
    // The list is rebuilt under the keyboard when the layer changes: the focus stays in it
    const hadFocus = this.list.contains(document.activeElement);
    this.list.replaceChildren(...items);
    if (hadFocus) this.focusList();
    this.list.onkeydown = (e: KeyboardEvent) => {
      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length];
      next.click();
      queueMicrotask(() => (this.list.querySelector(`[data-layer="${next.dataset.layer}"]`) as HTMLElement | null)?.focus());
    };
    const levels = current.levels ?? [];
    this.levelField.hidden = levels.length < 2;
    this.levelSelect.replaceChildren(...levels.map((id) => h('option', { value: id, selected: id === s.level }, LEVELS.find((x) => x.id === id)?.label ?? id)));
  }
}
