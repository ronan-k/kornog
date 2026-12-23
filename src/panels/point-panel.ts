/**
 * Point forecast panel: the detailed forecast for the place the user clicked.
 *
 * Seven tabs, each fetched only when first shown (the free quota is shared by every visitor's IP):
 * Prévision, Modèles, Ensembles, Sondage, Mer, Fenêtre, Air. Visible when `state.point` is set.
 */
import { L } from '../i18n';
import '../styles/forecast.css';
import type { AppContext } from '../app';
import { API, buildUrl } from '../data/point-client';
import { formatValue } from '../data/units';
import type { PanelTab, PointState } from '../state/store';
import { clear, debounced, h, icon, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { safeStorage } from '../state/storage';
import { createAirTab } from './air';
import { errorState, skeleton, type PlaceCallbacks, type TabView } from './charts';
import { createCompareTab } from './compare';
import { createEnsembleTab } from './ensemble';
import { createLandNote, searchSea } from './land-note';
import { createMarineTab } from './marine';
import { createForecastTab, num } from './meteogram';
import { createWindowTab } from './window-tab';

export const PANEL_TABS: { id: PanelTab; label: string }[] = [
  { id: 'forecast', label: L('Prévision', 'Forecast') },
  { id: 'models', label: L('Modèles', 'Models') },
  { id: 'ensembles', label: 'Ensembles' },
  { id: 'sounding', label: L('Sondage', 'Sounding') },
  { id: 'sea', label: L('Mer', 'Sea') },
  { id: 'window', label: L('Fenêtre', 'Window') },
  { id: 'air', label: 'Air' }
];

/** « 45,76° N, 4,84° E » */
export function formatCoordinates(lat: number, lon: number): string {
  return `${num(Math.abs(lat), 2)}° ${lat >= 0 ? 'N' : 'S'}, ${num(Math.abs(lon), 2)}° ${lon >= 0 ? 'E' : L('O', 'W')}`;
}

interface Place {
  lat: number;
  lon: number;
}

const SOUNDING_DEBOUNCE_MS = 400;

const WIDE_KEY = 'kornog.panel-wide.v1';
/** Same width as the wide rules in forecast.css. */
const WIDE_QUERY = '(min-width: 1100px)';
const WIDEN_ICON = '<path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4"/>';

export class PointPanel {
  readonly el: HTMLElement;
  readonly headerActions: HTMLElement;
  /** Place-level shortcuts under the title (route to or from here). */
  readonly routeActions: HTMLElement;
  private wideButton: HTMLButtonElement;
  private routeToggle: HTMLButtonElement;
  private wide = false;
  private title: HTMLElement;
  private region: HTMLElement;
  private coords: HTMLElement;
  private elevation: HTMLElement;
  private zone: HTMLElement;
  private body: HTMLElement;
  private landNote: HTMLElement | null = null;
  private tabs = new Map<PanelTab, HTMLButtonElement>();
  private panels = new Map<PanelTab, HTMLElement>();
  private views = new Map<PanelTab, TabView>();
  private place: Place | null = null;
  private elevationM: number | null = null;
  private active: PanelTab | null = null;
  /** The sounding's time or units changed while another tab was shown. */
  private soundingDirty = false;
  /** Tabs whose charts were released when they were left. */
  private suspended = new Set<PanelTab>();
  private refreshSoundingSoon = debounced(() => this.refreshSounding(), SOUNDING_DEBOUNCE_MS);
  private lastLook = '';
  /** What had focus when the panel opened, so Escape or Fermer can give it back. */
  private opener: HTMLElement | null = null;

  /** `nameNear`: name of a known place close to coordinates, for a place opened on the map. */
  constructor(
    private ctx: AppContext,
    private nameNear: (lat: number, lon: number) => string | null = () => null,
    /** The home port and the favourites: their forecast is remembered from one visit to the next. */
    private kept?: { is: (lat: number, lon: number) => boolean; subscribe: (f: () => void) => () => void }
  ) {
    const titleId = uid('point-title');
    this.title = h('h2.point-panel__title', { id: titleId, tabindex: '-1' });
    this.region = h('span.point-panel__region');
    this.coords = h('span.point-panel__coords');
    this.elevation = h('span.point-panel__elevation');
    this.zone = h('span.point-panel__zone');
    this.headerActions = h('div.point-panel__extra');
    this.wideButton = h('button.btn.btn--icon.point-panel__wide', { type: 'button', onclick: () => this.setWide(!this.wide, true) }, icon(WIDEN_ICON));
    // Phones: one button for the route to this place, so the day itself fits in the half-height sheet
    // (« Partir d’ici » is then the swap of the route tool)
    this.routeToggle = h(
      'button.btn.btn--icon.btn--primary.point-panel__route-toggle',
      { type: 'button', 'aria-label': L('Itinéraire vers ce lieu', 'Route to this place'), title: L('Itinéraire', 'Route'), onclick: () => this.routeActions.querySelector<HTMLElement>('[data-action="route-to"]')?.click() },
      icon(ICONS.route)
    );
    this.routeActions = h('div.point-panel__route', { role: 'group', 'aria-label': L('Itinéraire', 'Route') });
    const close = h(
      'button.btn.btn--icon.point-panel__close',
      { type: 'button', 'aria-label': L('Fermer la prévision', 'Close the forecast'), title: L('Fermer', 'Close'), onclick: () => this.close() },
      icon(ICONS.close)
    );

    const tablist = h('div.tabs.point-panel__tabs', { role: 'tablist', 'aria-label': L('Vues de la prévision', 'Forecast views') });
    const body = (this.body = h('div.point-panel__body'));
    for (const t of PANEL_TABS) {
      const tabId = uid(`tab-${t.id}`);
      const panelId = uid(`tabpanel-${t.id}`);
      const button = h(
        'button',
        { type: 'button', role: 'tab', id: tabId, 'aria-selected': 'false', 'aria-controls': panelId, tabindex: '-1', dataset: { tab: t.id } },
        t.label
      );
      button.addEventListener('click', () => this.select(t.id));
      button.addEventListener('keydown', (e) => this.onTabKey(e, t.id));
      tablist.append(button);
      this.tabs.set(t.id, button);
      const panel = h('div.point-panel__tabpanel', { role: 'tabpanel', id: panelId, 'aria-labelledby': tabId, tabindex: '0', hidden: true });
      body.append(panel);
      this.panels.set(t.id, panel);
    }

    this.el = h(
      'section.point-panel',
      { 'aria-labelledby': titleId, hidden: true },
      h(
        'header.point-panel__header',
        null,
        h('div.point-panel__heading', null, this.title, h('p.point-panel__meta', null, this.region, this.coords, this.elevation, this.zone)),
        h('div.point-panel__actions', null, this.routeToggle, this.headerActions, this.wideButton, close)
      ),
      this.routeActions,
      tablist,
      body
    );
    this.el.addEventListener('keydown', (e) => {
      // A button of the closed panel can keep the focus for a moment: that Escape is for what replaced it
      if (e.key === 'Escape' && !e.defaultPrevented && ctx.store.get().point) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });

    // Tables scroll inside their box: make each one a named, keyboard-reachable region.
    new MutationObserver(() => markScrollRegions(this.el)).observe(this.el, { childList: true, subtree: true });
    ctx.store.on(['point'], (s) => this.sync(s.point));
    ctx.store.on(['time'], () => {
      // The sounding is drawn for the selected time; other tabs show the whole forecast.
      // Scrubbing the timeline steps through many times: refetch once it settles.
      this.refreshSoundingSoon();
    });
    this.lastLook = this.look();
    ctx.settings.subscribe(() => {
      // Only units and dark mode change what the charts show; other settings leave them alone.
      const look = this.look();
      if (look === this.lastLook) return;
      this.lastLook = look;
      // Let the theme attribute settle before reading colour tokens again.
      requestAnimationFrame(() => this.rerender());
    });
    let wide = false;
    try {
      wide = safeStorage()?.getItem(WIDE_KEY) === '1';
    } catch {
      // storage blocked: the panel opens at its usual width
    }
    this.setWide(wide, false);
    this.sync(ctx.store.get().point);
  }

  /**
   * Wide panel (desktop): the shared --panel-width grows, so the toolbar beside the panel moves with
   * it. The map keeps a strip on the left, eased so the chosen place stays in sight.
   */
  private setWide(wide: boolean, byUser: boolean): void {
    this.wide = wide;
    document.documentElement.toggleAttribute('data-panel-wide', wide);
    const label = wide ? L('Réduire le panneau', 'Narrow the panel') : L('Élargir le panneau', 'Widen the panel');
    this.wideButton.setAttribute('aria-label', label);
    this.wideButton.title = label;
    this.wideButton.setAttribute('aria-pressed', String(wide));
    if (!byUser) return;
    try {
      safeStorage()?.setItem(WIDE_KEY, wide ? '1' : '0');
    } catch {
      // not remembered
    }
    if (wide) requestAnimationFrame(() => this.keepPlaceInSight());
  }

  private keepPlaceInSight(): void {
    const { map, settings } = this.ctx;
    if (!map || !this.place || !matchMedia(WIDE_QUERY).matches) return;
    const free = this.el.offsetLeft;
    const at = map.project([this.place.lon, this.place.lat]);
    if (at.x < free - 80) return;
    const half = map.getContainer().clientWidth / 2;
    map.easeTo({ center: [this.place.lon, this.place.lat], offset: [free / 2 - half, 0], duration: settings.reducedMotion() ? 0 : 400 });
  }

  private close(): void {
    const hadFocus = this.el.contains(document.activeElement);
    this.ctx.store.update({ point: null });
    if (hadFocus) this.restoreFocus();
  }

  /** Focus goes back to what opened the panel, else to the map, never to <body>. */
  private restoreFocus(): void {
    const opener = this.opener;
    this.opener = null;
    const target = opener && opener.isConnected && !opener.closest('[inert], [hidden]') ? opener : this.ctx.map?.getCanvas();
    target?.focus({ preventScroll: true });
  }

  private select(tab: PanelTab): void {
    const point = this.ctx.store.get().point;
    if (!point || point.tab === tab) return;
    this.ctx.store.update({ point: { ...point, tab } });
  }

  /** Arrow keys move between tabs; Enter or Space opens the focused one (each tab costs a request). */
  private onTabKey(e: KeyboardEvent, tab: PanelTab): void {
    const i = PANEL_TABS.findIndex((t) => t.id === tab);
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % PANEL_TABS.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + PANEL_TABS.length) % PANEL_TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = PANEL_TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    this.tabs.get(PANEL_TABS[next].id)!.focus();
  }

  private sync(point: PointState | null): void {
    if (!point) {
      this.el.hidden = true;
      this.reset();
      this.place = null;
      return;
    }
    const wasHidden = this.el.hidden;
    if (wasHidden) {
      const a = document.activeElement;
      this.opener = a instanceof HTMLElement && a !== document.body && !this.el.contains(a) ? a : null;
    }
    this.el.hidden = false;
    if (!this.place || this.place.lat !== point.lat || this.place.lon !== point.lon) {
      this.reset();
      this.place = { lat: point.lat, lon: point.lon };
      this.zone.textContent = '';
      this.elevationM = null;
      this.elevation.textContent = '';
      void this.loadElevation(this.place);
      this.landNote = createLandNote(this.place, searchSea, (sea) => this.openAtSea(sea));
      this.body.prepend(this.landNote);
      // A new place starts at its top, not where the last one was left
      this.body.scrollTop = 0;
    }
    this.renderHeader(point);
    this.show(point.tab);
    if (wasHidden) this.ctx.announce(L(`Prévision ouverte pour ${this.title.textContent}`, `Forecast open for ${this.title.textContent}`));
  }

  private openAtSea(sea: Place): void {
    const point = this.ctx.store.get().point;
    if (!point) return;
    this.ctx.store.update({ point: { ...sea, tab: point.tab, ...(point.name ? { name: L(`Sur l’eau, près de ${point.name}`, `On the water, near ${point.name}`), region: point.region } : {}) } });
    this.title.focus({ preventScroll: true });
  }

  private renderHeader(point: PointState): void {
    const coords = formatCoordinates(point.lat, point.lon);
    const name = point.name ?? this.nameNear(point.lat, point.lon);
    this.title.textContent = name ?? coords;
    // « Saint-Malo » exists on several coasts: say which one was found
    this.region.textContent = (point.name && point.region) || '';
    this.coords.textContent = name ? coords : '';
    this.coords.hidden = !name;
    this.renderElevation();
  }

  private renderElevation(): void {
    this.elevation.textContent = this.elevationM === null ? '' : L(`Altitude ${formatValue(this.elevationM, 'length', this.ctx.settings.get().units)}`, `Elevation ${formatValue(this.elevationM, 'length', this.ctx.settings.get().units)}`);
    this.elevation.hidden = this.elevationM === null;
  }

  private async loadElevation(place: Place): Promise<void> {
    try {
      const url = buildUrl(API.elevation, { latitude: place.lat.toFixed(4), longitude: place.lon.toFixed(4) });
      const r = await this.ctx.client.get<{ elevation?: number[] }>(url, { cost: 0, ttlMs: 30 * 86_400_000 });
      if (this.place !== place) return;
      const v = r.data.elevation?.[0];
      this.elevationM = typeof v === 'number' && Number.isFinite(v) ? v : null;
      this.renderElevation();
    } catch {
      // The header simply goes without altitude.
    }
  }

  private callbacks(place: Place): PlaceCallbacks {
    const { kept } = this;
    return {
      kept: kept && { is: () => kept.is(place.lat, place.lon), subscribe: kept.subscribe },
      onZone: (tz, abbreviation) => {
        if (this.place !== place) return;
        this.zone.textContent = L(`Heure locale : ${tz.replace(/_/g, ' ')}${abbreviation && abbreviation !== tz ? ` (${abbreviation})` : ''}`, `Local time: ${tz.replace(/_/g, ' ')}${abbreviation && abbreviation !== tz ? ` (${abbreviation})` : ''}`);
      }
    };
  }

  private show(tab: PanelTab): void {
    if (!this.place) return;
    // Charts only live in the tab on screen: the one being left gives its uPlot instances back
    if (this.active && this.active !== tab) {
      const left = this.views.get(this.active);
      if (left?.suspend) {
        left.suspend();
        this.suspended.add(this.active);
      }
    }
    if (this.active !== tab) this.body.scrollTop = 0;
    this.active = tab;
    for (const [id, button] of this.tabs) {
      const on = id === tab;
      button.setAttribute('aria-selected', String(on));
      button.tabIndex = on ? 0 : -1;
      this.panels.get(id)!.hidden = !on;
    }
    if (!this.views.has(tab)) {
      const view = this.create(tab, this.place);
      this.views.set(tab, view);
      this.panels.get(tab)!.append(view.el);
      if (tab === 'sounding') this.soundingDirty = false;
    } else if (tab === 'sounding') {
      if (this.soundingDirty) {
        this.soundingDirty = false;
        this.views.get(tab)!.render();
      }
    } else if (this.suspended.has(tab)) {
      this.suspended.delete(tab);
      this.views.get(tab)!.render();
    }
  }

  private create(tab: PanelTab, place: Place): TabView {
    const cb = this.callbacks(place);
    switch (tab) {
      case 'forecast':
        return createForecastTab(this.ctx, place, cb);
      case 'models':
        return createCompareTab(this.ctx, place, cb);
      case 'ensembles':
        return createEnsembleTab(this.ctx, place, cb);
      case 'sounding':
        return createSoundingTab(this.ctx, place);
      case 'sea':
        return createMarineTab(this.ctx, place, cb);
      case 'window':
        return createWindowTab(this.ctx, place, cb);
      case 'air':
        return createAirTab(this.ctx, place, cb);
    }
  }

  private refreshSounding(): void {
    const view = this.views.get('sounding');
    if (!view) return;
    if (this.active === 'sounding' && !this.el.hidden) view.render();
    else this.soundingDirty = true;
  }

  /** What the charts depend on among the settings: units and dark mode. */
  private look(): string {
    return JSON.stringify([this.ctx.settings.get().units, this.ctx.settings.dark()]);
  }

  private rerender(): void {
    if (this.el.hidden) return;
    const point = this.ctx.store.get().point;
    if (point) this.renderHeader(point);
    for (const [tab, view] of this.views) {
      // Other tabs redraw from loaded data (no request); the sounding refetches, so only when shown.
      if (tab === 'sounding') this.refreshSounding();
      else if (!this.suspended.has(tab)) view.render();
    }
  }

  private reset(): void {
    this.landNote?.remove();
    this.landNote = null;
    for (const view of this.views.values()) view.destroy();
    this.views.clear();
    this.suspended.clear();
    this.soundingDirty = false;
    this.refreshSoundingSoon.cancel();
    for (const panel of this.panels.values()) clear(panel);
  }
}

/** Scrollable table boxes get a role, a name and a tab stop (WCAG 2.1.1, 1.3.1). */
export function markScrollRegions(root: Element): void {
  for (const box of root.querySelectorAll<HTMLElement>('.chart__table-scroll:not([role])')) {
    const title = box.closest('section, figure')?.querySelector('h3, h2, .chart__title')?.textContent?.trim();
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', L(`${title ?? 'Tableau'}, défilement horizontal`, `${title ?? 'Table'}, scrolls sideways`));
    box.tabIndex = 0;
  }
}

/** Sondage tab: delegates to the Skew-T module, which handles its own data and states. */
function createSoundingTab(ctx: AppContext, place: Place): TabView {
  const el = h('div.tab-body.tab-body--sounding');
  let seq = 0;
  let disposed = false;
  const render = async () => {
    const mine = ++seq;
    const host = h('div.sounding');
    clear(el);
    el.append(skeleton(1));
    try {
      const { renderSounding } = await import('./skewt/skewt');
      if (disposed || mine !== seq) return;
      clear(el);
      el.append(host);
      const time = ctx.store.get().time;
      await renderSounding(ctx, host, { lat: place.lat, lon: place.lon, time: time ? new Date(time) : new Date() });
    } catch (err) {
      if (disposed || mine !== seq) return;
      clear(el);
      el.append(errorState(ctx, err, () => void render()));
    }
  };
  void render();
  return {
    el,
    render: () => void render(),
    destroy: () => {
      disposed = true;
      clear(el);
    }
  };
}
