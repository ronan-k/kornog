/**
 * Split view: a second map on the right showing the same layer from another model (or another
 * time), with both cameras locked together. The divider can be dragged, or moved with ←/→.
 */
import { L } from '../i18n';
import * as maplibregl from 'maplibre-gl';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { AppContext } from '../app';
import { smoothEdges } from '../boot-guard';
import { followPixelRatio, mapPixelRatio } from './drawing-scale';
import { recoverContext } from './context-recovery';
import { ChartOverlays } from '../layers/chart-overlays';
import { MODELS, servingModel } from '../data/catalogue';
import { WeatherController } from '../layers/controller';
import { getLayer } from '../layers/registry';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { ModelPicker } from '../ui/model-picker';
import { WEATHER_ANCHOR, loadBasemap, openBasemap, setPoleFade, type OpenedBasemap } from './basemap';
import { basemapView } from './chart-view';
import { rememberMapGlState } from './gl-state';
import { watchBasemapTiles } from './tile-fallback';

export class SplitView {
  readonly el: HTMLElement;
  private mapB: MapLibreMap | null = null;
  private controllerB: WeatherController | null = null;
  private pickerA: ModelPicker;
  private pickerB: ModelPicker;
  // Only in the DOM while the split view is open, so the page never holds two chips by accident
  private sideA = h('div.split__side.split__side--a');
  private sideB = h('div.split__side.split__side--b');
  private label: HTMLElement;
  private retryBtn: HTMLButtonElement;
  private divider: HTMLElement;
  private ratio = 0.5;
  private syncing = false;
  /** Bumped by every sync(): a sync that finds itself superseded after an await stops there. */
  private gen = 0;
  private unsub: (() => void)[] = [];

  constructor(private ctx: AppContext, private mapHost: HTMLElement, private controllerA: WeatherController) {
    // One model selector per side, each on its own map: same picker as the main chip
    this.pickerA = new ModelPicker(ctx, null, 'a');
    this.pickerB = new ModelPicker(ctx, null, 'b');
    this.label = h('span.split__status.small');
    this.retryBtn = h('button.btn.btn--small', { type: 'button', hidden: true, onclick: () => this.controllerB?.retry() }, L('Réessayer', 'Try again')) as HTMLButtonElement;
    this.divider = h('div.split__divider', {
      role: 'separator',
      tabindex: 0,
      'aria-orientation': 'vertical',
      'aria-label': L('Séparation entre les deux cartes', 'Divider between the two maps'),
      'aria-valuemin': 10,
      'aria-valuemax': 90,
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'ArrowLeft') this.setRatio(this.ratio - 0.05);
        else if (e.key === 'ArrowRight') this.setRatio(this.ratio + 0.05);
        else return;
        e.preventDefault();
      },
      onpointerdown: (e: PointerEvent) => {
        this.divider.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => {
          const r = this.mapHost.getBoundingClientRect();
          this.setRatio((ev.clientX - r.left) / r.width);
        };
        const up = () => {
          this.divider.removeEventListener('pointermove', move);
          this.divider.removeEventListener('pointerup', up);
        };
        this.divider.addEventListener('pointermove', move);
        this.divider.addEventListener('pointerup', up);
      }
    });
    this.el = h(
      'div.split',
      { hidden: true },
      h('div.split__map'),
      this.divider,
      this.sideA,
      this.sideB,
      h(
        'div.split__bar.surface',
        null,
        h('span.small', null, L('Comparaison', 'Comparison')),
        this.label,
        this.retryBtn,
        h('button.btn.btn--icon', { type: 'button', 'aria-label': L('Fermer la comparaison', 'Close the comparison'), onclick: () => ctx.store.update({ split: null }) }, icon(ICONS.close))
      )
    );
    ctx.store.on(['split', 'layer'], () => void this.sync());
    void this.sync();
  }

  private setRatio(r: number) {
    this.ratio = Math.min(0.9, Math.max(0.1, r));
    this.divider.setAttribute('aria-valuenow', String(Math.round(this.ratio * 100)));
    this.el.style.setProperty('--split', `${this.ratio * 100}%`);
    this.mapB?.resize();
  }

  private async sync() {
    const gen = ++this.gen;
    const split = this.ctx.store.get().split;
    const open = Boolean(split && this.ctx.map);
    this.el.hidden = !open;
    if (!open) delete document.documentElement.dataset.split;
    this.mapHost.classList.toggle('is-split', open);
    if (!open) {
      this.close();
      return;
    }
    document.documentElement.dataset.split = 'on';
    if (!this.sideA.hasChildNodes()) {
      this.sideA.append(this.pickerA.chip, this.pickerA.dialog);
      this.sideB.append(this.pickerB.chip, this.pickerB.dialog);
    }
    this.pickerA.setController(this.controllerA);
    if (this.mapB) return;
    const mapA = this.ctx.map!;
    const container = this.el.querySelector('.split__map') as HTMLElement;
    // The right-hand map's basemap is part of the wait; its weather layers report themselves
    this.ctx.loading.begin('split-basemap');
    const view = basemapView(this.ctx.store.get());
    const dark = this.ctx.settings.dark();
    let opened: OpenedBasemap;
    try {
      opened = await openBasemap(dark, view);
    } catch (e) {
      this.ctx.loading.fail('split-basemap');
      throw e;
    }
    // Closed or re-synced during the style load: a newer sync owns the outcome
    if (gen !== this.gen) {
      this.ctx.loading.end('split-basemap');
      return;
    }
    const mapB = new maplibregl.Map({
      container,
      style: opened.style,
      center: mapA.getCenter(),
      zoom: mapA.getZoom(),
      bearing: mapA.getBearing(),
      pitch: mapA.getPitch(),
      attributionControl: false,
      interactive: true,
      pixelRatio: mapPixelRatio(),
      canvasContextAttributes: { antialias: smoothEdges() }
    });
    followPixelRatio(mapB);
    rememberMapGlState(mapB);
    watchBasemapTiles(mapB);
    try {
      await new Promise<void>((r) => {
        // Not `load`, which waits for every tile
        mapB.once('style.load', () => r());
        mapB.once('remove', () => r());
      });
    } finally {
      this.ctx.loading.end('split-basemap');
    }
    // Closed or re-synced while the map loaded: this map is no longer wanted
    if (gen !== this.gen) {
      mapB.remove();
      return;
    }
    this.mapB = mapB;
    if (this.ctx.store.get().projection === 'globe') mapB.setProjection({ type: 'globe' });
    setPoleFade(mapB, this.ctx.store.get().projection === 'globe');
    const follow = (from: MapLibreMap, to: MapLibreMap) => () => {
      if (this.syncing) return;
      this.syncing = true;
      to.jumpTo({ center: from.getCenter(), zoom: from.getZoom(), bearing: from.getBearing(), pitch: from.getPitch() });
      this.syncing = false;
    };
    const a2b = follow(mapA, mapB);
    const b2a = follow(mapB, mapA);
    mapA.on('move', a2b);
    mapB.on('move', b2a);
    this.unsub.push(() => mapA.off('move', a2b));
    this.controllerB = new WeatherController(this.ctx, mapB, WEATHER_ANCHOR, 'b');
    this.pickerB.setController(this.controllerB);
    const chart = new ChartOverlays(this.ctx, mapB, view);
    this.unsub.push(() => chart.dispose());
    this.unsub.push(
      recoverContext(mapB, () => {
        setPoleFade(mapB, this.ctx.store.get().projection === 'globe');
        this.controllerB?.rebuild();
        chart.rebuild();
      })
    );
    void opened.late?.then(async () => {
      if (this.mapB !== mapB) return;
      const now = basemapView(this.ctx.store.get());
      const real = await loadBasemap(dark, now);
      if (this.mapB !== mapB) return;
      mapB.once('style.load', () => {
        setPoleFade(mapB, this.ctx.store.get().projection === 'globe');
        this.controllerB?.rebuild();
        chart.rebuild(now);
      });
      mapB.setStyle(real, { diff: false });
    });
    this.controllerB.subscribe((s) => {
      const failed = s.kind === 'unavailable' || s.kind === 'error';
      this.label.textContent = failed ? (s.reason ?? L('Données indisponibles', 'Data unavailable')) : s.kind === 'ready' ? `${s.model.resolution}` : L('chargement…', 'loading…');
      this.retryBtn.hidden = !failed || typeof this.controllerB?.retry !== 'function';
    });
    this.setRatio(this.ratio);
    mapA.resize();
  }

  private close() {
    this.pickerA.setController(null);
    this.pickerB.setController(null);
    this.sideA.replaceChildren();
    this.sideB.replaceChildren();
    this.controllerB?.dispose();
    this.controllerB = null;
    for (const u of this.unsub) u();
    this.unsub = [];
    this.mapB?.remove();
    this.mapB = null;
    this.label.textContent = '';
    this.retryBtn.hidden = true;
    this.ctx.map?.resize();
  }

  /** Default comparison: the first featured model of the same kind made by another centre. */
  static defaultModel(ctx: AppContext): string {
    const s = ctx.store.get();
    const layer = getLayer(s.layer)!;
    const current = s.models[layer.kind];
    const provider = MODELS.find((m) => m.id === current)?.provider;
    const others = MODELS.filter((m) => m.kind === layer.kind && m.id !== current && servingModel(layer.id, m.id) === m.id);
    return (others.find((m) => m.featured && m.provider !== provider) ?? others.find((m) => m.provider !== provider) ?? others[0])?.id ?? current;
  }
}
