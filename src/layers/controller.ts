/**
 * Map weather controller: turns the app state (layer, level, model, time, overlays) into the three
 * GPU layers on the map — the coloured field, the wind particles and the isolines — and reports
 * one status the timeline, model chip and legend all read.
 */
import { L, LOCALE } from '../i18n';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { defaultOmProtocolSettings, variableHasDirections, variableUsesDeltaTime, type OmProtocolSettings } from '@openmeteo/weather-map-layer';
import type { GpuArrowConfig, GpuContourStyle, GpuParticleConfig } from '@openmeteo/weather-map-layer/gpu';
import type { AppContext } from '../app';
import { resolveSource, type ResolvedSource } from '../data/availability';
import { getModel, MODELS, type ModelInfo } from '../data/catalogue';
import { effectiveModel, extendTimeline, fallbackChain, type HorizonEntry } from '../data/horizon';
import type { AppState } from '../state/store';
import { nearestStepIndex, omFileUrl, stepHours, type Step } from '../data/runs';
import type { RegionManifest } from '../offline/regions';
import { omBlockCache } from './block-cache';
import { firstViews } from './first-view';
import { LOAD_PRIORITY, LoadGate } from './load-priority';
import { prefetchAllowed, StepPrefetcher, type PrefetchTarget } from './prefetch';
import { colorScalesFor } from './palettes';
import { lightMode } from '../boot-guard';
import { LAND_VEIL, veilOpacity } from '../map/basemap';
import { particleLook } from './particle-look';
import { getLayer, isChart, layerVariable, type LayerDef } from './registry';
import { WeatherLayer, type FirstViewSource } from './weather-layer';

/** Layers whose land figures matter: rain, temperature and the chance of rain. */
const SOFT_VEIL = new Set<LayerDef['category']>(['temperature', 'precipitation', 'probability']);

export type MapStatusKind = 'resolving' | 'loading' | 'ready' | 'unavailable' | 'error';

/** The chosen model stopped before the shown time: another model is drawn instead. */
export interface ModelSwitch {
  from: ModelInfo;
  to: ModelInfo;
  /** End of the chosen model's forecast, UTC ms. */
  end: number;
}

export interface MapStatus {
  kind: MapStatusKind;
  layer: LayerDef;
  /** Model drawn now: the chosen one, or its fallback past the chosen model's horizon. */
  model: ModelInfo;
  /** Model the user chose (kept in the URL). */
  chosen: ModelInfo;
  switched?: ModelSwitch;
  source?: ResolvedSource;
  /** Steps of the model drawn now. */
  steps: Step[];
  stepIndex: number;
  /** Steps of the timeline: the chosen model's, extended with its fallbacks' later steps. */
  timeline: Step[];
  timelineIndex: number;
  /** End of the chosen model's forecast (UTC ms) when the timeline goes beyond it. */
  horizonEnd?: number;
  /** Why the layer cannot be shown (unavailable / error). */
  reason?: string;
  /** The requested time was outside the model's horizon and was moved to the nearest step. */
  clamped?: boolean;
  /**
   * Set while offline when the shown step is read from a saved region, and on an `unavailable`
   * status when other steps of the source are saved: download time of the region and valid times
   * (UTC ms) of the stored steps of `source`.
   */
  offline?: { savedAt: number; steps: number[] };
}

/** A stored `.om` file of one variable, with the region that holds it. */
interface StoredFile {
  region: RegionManifest;
  domain: string;
  /** Valid time, UTC ms. */
  time: number;
}

/** A downloaded forecast that ended longer ago than this (ms) is not « maintenant ». */
const NOW_TOLERANCE_MS = 3 * 3_600_000;
const endFmt = new Intl.DateTimeFormat(LOCALE, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

const POLL_MS = 10 * 60_000;
const NEW_RUN_NOTICE = 'new-run';

function dark(ctx: AppContext) {
  return ctx.settings.dark();
}

interface ProtocolInputs {
  dark: boolean;
  palette: string;
}


/** Which variable and contour settings an isoline kind draws (at the pressure level shown, if any). */
export function isolineSpec(kind: string, levelId: string): { variable: string; interval: number; moduli: [number, number, number] } | null {
  const level = levelId !== 'surface' && levelId.endsWith('hPa') ? levelId : null;
  if (kind === 'pressure') return { variable: 'pressure_msl', interval: 4, moduli: [8, 20, 1000] };
  if (kind === 'temperature') return { variable: level ? `temperature_${level}` : 'temperature_2m', interval: 2, moduli: [10, 20, 1000] };
  if (kind === 'none') return null;
  return { variable: `geopotential_height_${level ?? '500hPa'}`, interval: 40, moduli: [200, 1000, 100000] };
}

/**
 * Whether a settings change needs the GPU layers reloaded: only the palette and dark mode are part
 * of the URL parse. On a dark change side A is rebuilt by main.ts after the basemap swap, so
 * reloading here too would load everything twice; side B has no swap and reloads itself.
 */
export function settingsReload(prev: ProtocolInputs, next: ProtocolInputs, side: 'a' | 'b'): boolean {
  if (prev.palette !== next.palette) return true;
  return prev.dark !== next.dark && side === 'b';
}

export class WeatherController {
  private field: WeatherLayer;
  private flow: WeatherLayer;
  private iso: WeatherLayer;
  private protocol: OmProtocolSettings;
  private listeners = new Set<(s: MapStatus) => void>();
  private seq = 0;
  status: MapStatus;
  private pollTimer: ReturnType<typeof setInterval> | undefined = undefined;
  private flowSource: ResolvedSource | null = null;
  private isoSource: ResolvedSource | null = null;
  private gpuFailed = false;
  private room = 1;
  private unsubs: (() => void)[] = [];
  private lastInputs: ProtocolInputs;
  /** Wind of the current step loads before the field, the field before isolines. */
  private gate = new LoadGate();
  /** Reads the neighbouring steps into the block cache once the current one is shown. */
  private prefetcher = new StepPrefetcher({
    gate: this.gate,
    allowed: () => !lightMode() && !this.offlineNow() && prefetchAllowed(navigator as { connection?: { saveData?: boolean; effectiveType?: string } }, document),
    settle: (signal) => this.settleMap(signal),
    warm: (file, signal) => firstViews(omBlockCache()).ahead(file.url, file.variable, signal),
    warn: (m, e) => console.warn(m, e)
  });
  /** The part of the map in view comes first, on a map that is not playing and has a network. */
  private firstView: FirstViewSource = {
    open: async (url) => {
      if (this.ctx.playing || this.offlineNow()) return null;
      const b = this.map.getBounds();
      return firstViews(omBlockCache()).open(url, [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
    },
    warm: (url, signal) => firstViews(omBlockCache()).warm(url, signal)
  };
  /** Targets of the shown step, kept to start the prefetch again after a pause (hidden tab, panning). */
  private prefetchPlan: (() => PrefetchTarget[]) | null = null;

  /**
   * Side 'b' is the right half of the split view: it shows the split model (and split time when
   * set) on its own map, without isolines. It polls and offers new runs for its own domains.
   */
  constructor(private ctx: AppContext, private map: MapLibreMap, private beforeId: string | undefined, private side: 'a' | 'b' = 'a') {
    this.measureRoom();
    this.protocol = this.buildProtocol();
    this.lastInputs = this.protocolInputs();
    [this.iso, this.field, this.flow] = this.createLayers();
    const s = ctx.store.get();
    const layer = getLayer(s.layer)!;
    const first = this.modelFor(s);
    this.status = { kind: 'resolving', layer, model: first, chosen: first, steps: [], stepIndex: -1, timeline: [], timelineIndex: -1 };

    this.unsubs.push(
      ctx.store.on(['layer', 'level', 'models', 'time', 'split'], () => void this.render()),
      ctx.store.on(['particles', 'arrows'], (state, changed) => {
        // On the chart the arrows are the only weather there is: they are loaded and dropped with the toggle
        if (isChart(state.layer) && changed.has('arrows')) void this.render();
        else this.applyParticles();
      }),
      ctx.store.on(['palette'], () => this.onProtocolInputs()),
      ctx.settings.subscribe(() => {
        this.onProtocolInputs();
        this.applyParticles();
      }),
      // A newer run accepted from either side (or from the other map) reloads what this map shows
      ctx.runs.onAccepted((domains) => {
        if (!this.activeDomains().some((d) => domains.includes(d))) return;
        void this.render(true);
        void this.renderIsolines(true);
      }),
      ctx.runs.onNewRun((domain) => this.offerNewRun(domain))
    );
    if (ctx.connectivity) {
      this.unsubs.push(
        ctx.connectivity.subscribe((state) => {
          if (state === 'online') {
            // Runs rebuilt from a saved region give way to the published ones
            ctx.runs.dropOffline();
            void this.render();
            void this.renderIsolines();
          } else {
            this.prefetcher.cancel();
            this.prefetchPlan = null;
            // What is on screen stays; it now says when it was downloaded
            this.emit({});
          }
        })
      );
    }
    map.on('resize', this.onResize);
    // Panning, zooming or leaving the tab frees the network for what the user is looking at
    map.on('movestart', this.pausePrefetch);
    map.on('moveend', this.resumePrefetch);
    map.on('moveend', this.onMoved);
    document.addEventListener('visibilitychange', this.onVisibility);
    if (side === 'a') {
      let chart = isChart(ctx.store.get().layer);
      this.unsubs.push(
        ctx.store.on(['isolines', 'level', 'models', 'time', 'layer'], (state, changed) => {
          const was = chart;
          chart = isChart(state.layer);
          // Another weather layer keeps its isolines; the chart has none
          if (changed.size === 1 && changed.has('layer') && was === chart) return;
          void this.renderIsolines();
        })
      );
    }
    // Each map polls its own domains: the split model is often a different one
    this.pollTimer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void ctx.runs.poll(this.activeDomains());
      this.refreshSaved();
    }, POLL_MS);
    void this.render();
    void this.renderIsolines();
  }

  private createLayers(): [WeatherLayer, WeatherLayer, WeatherLayer] {
    const onFatal = (e: Error) => this.onGpuFailure(e);
    const { protocol: settings, firstView } = this;
    const iso = new WeatherLayer(this.map, { id: 'wx-iso', drawRaster: false, beforeId: this.beforeId, settings, onFatal, firstView });
    // Field below isolines, particles on top of the field, both under the land drawn at close zoom
    const under = this.map.getLayer(LAND_VEIL) ? LAND_VEIL : 'wx-iso';
    const field = new WeatherLayer(this.map, { id: 'wx-field', drawRaster: true, beforeId: under, settings, onFatal, firstView });
    const flow = new WeatherLayer(this.map, { id: 'wx-flow', drawRaster: false, beforeId: under, settings, onFatal, firstView });
    return [iso, field, flow];
  }

  /** Re-create the layers after the basemap style was replaced (theme change). */
  rebuild(): void {
    [this.iso, this.field, this.flow] = this.createLayers();
    this.flowSource = null;
    this.isoSource = null;
    void this.render(true);
    void this.renderIsolines(true);
  }

  private modelFor(s: Readonly<AppState>): ModelInfo {
    const layer = getLayer(s.layer)!;
    const id = this.side === 'b' && s.split ? s.split.model : s.models[layer.kind];
    const model = getModel(id);
    // The split model must serve the same kind of layer; otherwise fall back to side A's model
    return model && model.kind === layer.kind ? model : getModel(s.models[layer.kind])!;
  }

  private timeFor(s: Readonly<AppState>): string | null {
    return this.side === 'b' && s.split?.time ? s.split.time : s.time;
  }

  subscribe(listener: (s: MapStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => this.listeners.delete(listener);
  }

  private emit(patch: Partial<MapStatus>) {
    this.status = { ...this.status, ...patch };
    this.status.offline = this.offlineInfo();
    for (const l of this.listeners) l(this.status);
  }

  private offlineNow(): boolean {
    const c = this.ctx.connectivity;
    return !!c && (c.state === 'offline' || c.browserOffline);
  }

  private hasRegions(): boolean {
    return !!this.ctx.offline?.list().some((r) => !r.erased);
  }

  /**
   * The browser itself has no network and there are saved regions: only what they hold is asked
   * for. After a mere request failure the network is still tried.
   */
  private blind(): boolean {
    return !!this.ctx.connectivity?.browserOffline && this.hasRegions();
  }

  /** Stored files of a variable by URL; complete regions win, then the latest download. */
  private storedFiles(variable: string): Map<string, StoredFile> {
    const files = new Map<string, StoredFile>();
    const regions = (this.ctx.offline?.list() ?? [])
      .filter((r) => !r.erased)
      .sort((a, b) => Number(b.complete) - Number(a.complete) || b.savedAt - a.savedAt);
    for (const region of regions) {
      for (const source of [...region.sources, ...(region.nextSources ?? [])]) {
        for (const f of source.files) {
          if (f.variables.includes(variable) && !files.has(f.url)) files.set(f.url, { region, domain: source.domain, time: Date.parse(f.time) });
        }
      }
    }
    return files;
  }

  private offlineInfo(): MapStatus['offline'] {
    const { source, steps, stepIndex, kind } = this.status;
    const step = steps[stepIndex];
    // Runs rebuilt from a region can be shown while online too (the run index answered an error)
    if (!source || !step || !(this.offlineNow() || source.runs.offline)) return undefined;
    const files = this.storedFiles(source.variable);
    const fileOf = (s: Step) => files.get(omFileUrl(source.domain, s.run, s.time));
    const stored = steps.filter((s) => fileOf(s));
    // An unavailable step still needs the downloaded window, to find the way back into it
    const other = kind === 'unavailable' ? stored[stored.length - 1] : undefined;
    const file = fileOf(step) ?? (other && fileOf(other));
    return file && { savedAt: file.region.savedAt, steps: stored.map((s) => s.time.getTime()) };
  }

  /** Why nothing saved can show this variable of a model: the step, the layer or the model is missing. */
  private notDownloadedReason(variable: string, domains: readonly string[]): string {
    const files = [...this.storedFiles(variable).values()];
    if (files.some((f) => domains.includes(f.domain))) return L('Hors ligne : ce pas de temps n’a pas été téléchargé', 'Offline: this time step was not downloaded');
    const hasModel = this.ctx.offline?.list().some((r) => !r.erased && r.sources.some((s) => domains.includes(s.domain) && s.files.some((f) => f.variables.length > 0)));
    return !hasModel && files.length ? L('Hors ligne : ce modèle n’a pas été téléchargé', 'Offline: this model was not downloaded') : L('Hors ligne : cette couche n’a pas été téléchargée', 'Offline: this layer was not downloaded');
  }

  private clearData() {
    this.field.clear();
    this.flow.clear();
    this.flowSource = null;
    this.iso.clear();
    this.isoSource = null;
  }

  /** A status with nothing to draw and no forecast steps to offer. `ready` is the chart without wind. */
  private emitNoSource(kind: 'unavailable' | 'error' | 'ready', layer: LayerDef, chosen: ModelInfo, reason?: string) {
    this.field.clear();
    this.flow.clear();
    this.flowSource = null;
    this.emit({
      kind,
      layer,
      model: chosen,
      chosen,
      switched: undefined,
      source: undefined,
      steps: [],
      stepIndex: -1,
      timeline: [],
      timelineIndex: -1,
      horizonEnd: undefined,
      clamped: undefined,
      reason
    });
  }

  /** URL of the data currently shown (for the value picker): the coloured field, or the chart's wind. */
  get fieldUrl(): string | null {
    return this.status.layer && isChart(this.status.layer.id) ? this.flow.currentUrl : this.field.currentUrl;
  }

  private buildProtocol(): OmProtocolSettings {
    const mode = this.ctx.store.get().palette;
    return {
      ...defaultOmProtocolSettings,
      // Fewer, bigger range requests; blocks survive a reload
      fileReaderConfig: { ...defaultOmProtocolSettings.fileReaderConfig, cache: omBlockCache() },
      colorScales: { ...defaultOmProtocolSettings.colorScales, ...colorScalesFor(mode) },
      // Field + previous step, particles + previous, isolines + previous
      maxStatesWithData: 8
    };
  }

  private onProtocolInputs() {
    const next = this.protocolInputs();
    const reload = settingsReload(this.lastInputs, next, this.side);
    this.lastInputs = next;
    if (!reload) return;
    this.protocol = this.buildProtocol();
    for (const l of [this.field, this.flow, this.iso]) l.setSettings(this.protocol);
    // Colour scales and dark mode are part of the URL parse: reload the current step
    void this.render(true);
    void this.renderIsolines(true);
  }

  private protocolInputs(): ProtocolInputs {
    return { dark: dark(this.ctx), palette: this.ctx.store.get().palette };
  }

  private onGpuFailure(e: Error) {
    if (this.gpuFailed) return;
    this.gpuFailed = true;
    console.warn('[kornog] GPU layer failed, falling back to tiles', e);
    this.ctx.notices.show({
      id: 'gpu-fallback',
      kind: 'warning',
      text: L('Votre carte graphique ne permet pas l’affichage animé : Kornog passe en mode tuiles, sans particules ni transitions.', 'Your graphics card does not support the animated display: Kornog switches to tiles, without particles or transitions.')
    });
  }

  private activeDomains(): string[] {
    const d = new Set<string>();
    for (const src of [this.status.source, this.flowSource, this.isoSource]) if (src) d.add(src.domain);
    return [...d];
  }

  private buildUrl(src: ResolvedSource, index: number, variable: string, extra = ''): string {
    const step = src.runs.steps[index];
    const params = new URLSearchParams({ variable });
    if (variableUsesDeltaTime(variable)) params.set('delta_time_hours', String(stepHours(src.runs.steps, index)));
    if (dark(this.ctx)) params.set('dark', 'true');
    return `om://${omFileUrl(src.domain, step.run, step.time)}?${params.toString()}${extra}`;
  }

  /**
   * Index of the step to show for a source and the requested time. `ended` is set when
   * « maintenant » is past the downloaded forecast: the end of that forecast, UTC ms.
   */
  private pickIndex(src: ResolvedSource, time: string | null, variable: string): { index: number; clamped: boolean; ended?: number } {
    const steps = src.runs.steps;
    const target = time ? new Date(time) : new Date();
    const index = nearestStepIndex(steps, target);
    const first = steps[0].time.getTime();
    const last = steps[steps.length - 1].time.getTime();
    const t = target.getTime();
    const tolerance = NOW_TOLERANCE_MS;
    if (time !== null) return { index, clamped: t < first - tolerance || t > last + tolerance };
    // « Maintenant » with a saved forecast: it must not pass for current once it is over
    const storedTimes = [...this.storedFiles(variable).values()].filter((f) => f.domain === src.domain).map((f) => f.time);
    const storedEnd = storedTimes.length ? Math.max(...storedTimes) : undefined;
    if (!src.runs.offline && !(this.ctx.connectivity?.browserOffline && storedEnd !== undefined)) return { index, clamped: false };
    const end = storedEnd ?? last;
    if (t - end > tolerance) return { index, clamped: false, ended: end };
    // Shortly after the last downloaded step, that step is the one to show
    return { index: t > end ? nearestStepIndex(steps, new Date(end)) : index, clamped: false };
  }

  /**
   * Show the current state. Reports to the loading bar under one key per map side, from the
   * source lookup to the particles: superseded, unavailable and failed renders all end their key.
   */
  async render(force = false): Promise<void> {
    const key = `map-${this.side}`;
    this.ctx.loading.begin(key);
    let outcome: 'error' | void = undefined;
    try {
      outcome = await this.renderNow(force);
    } finally {
      if (outcome === 'error') this.ctx.loading.fail(key);
      else this.ctx.loading.end(key);
    }
  }

  private async renderNow(force: boolean): Promise<'error' | void> {
    // Reserve the wind slot at once, before any await: isolines and other loads started by the same
    // change must see that the wind of this step is still to come.
    const endWind = this.gate.start(LOAD_PRIORITY.wind);
    try {
      return await this.renderStep(force, endWind);
    } finally {
      endWind();
    }
  }

  private async renderStep(force: boolean, endWind: () => void): Promise<'error' | void> {
    const seq = ++this.seq;
    // A playing timeline keeps reading ahead (re-planned when the step is shown); anything else
    // the user changes frees the network for the load that matters now
    if (!this.ctx.playing) this.prefetcher.cancel();
    this.prefetchPlan = null;
    const s = this.ctx.store.get();
    const layer = getLayer(s.layer)!;
    if (this.map.getLayer(LAND_VEIL)) this.map.setPaintProperty(LAND_VEIL, 'raster-opacity', veilOpacity(SOFT_VEIL.has(layer.category)));
    const chosen = this.modelFor(s);
    const variable = layerVariable(layer, s.level);
    const chart = isChart(layer.id);
    if (chart && !s.arrows) {
      this.emitNoSource('ready', layer, chosen);
      return;
    }
    // Online, the published runs are asked for again; without network, the saved ones take over
    if (!this.offlineNow()) this.ctx.runs.dropOffline();
    else if (this.blind()) this.ctx.runs.preferStored();
    // Without network, a model that no region holds and that was never resolved is not asked for
    if (this.blind() && chosen.domains.every((d) => !this.ctx.offline?.regionForDomain(d) && !this.ctx.runs.get(d))) {
      this.iso.clear();
      this.isoSource = null;
      this.emitNoSource('unavailable', layer, chosen, this.notDownloadedReason(variable, chosen.domains));
      return;
    }
    const sameSource = this.status.source && this.status.layer.id === layer.id && this.status.chosen.id === chosen.id && this.status.source.variable === variable;
    if (!sameSource) this.emit({ kind: 'resolving', layer, model: chosen, chosen, switched: undefined, reason: undefined });
    const res = await resolveSource(this.ctx.runs, chosen, variable);
    if (seq !== this.seq) return;
    if (!res.ok && res.reason === 'network') {
      if (this.offlineNow() && this.hasRegions()) {
        this.emitNoSource('unavailable', layer, chosen, this.notDownloadedReason(variable, chosen.domains));
        return;
      }
      // Not "unavailable": the source could not be reached, which "Réessayer" can overcome
      this.emitNoSource('error', layer, chosen, L(`Les cartes de ${chosen.short} n’ont pas pu être téléchargées. Vérifiez la connexion puis réessayez.`, `The ${chosen.short} maps could not be downloaded. Check the connection, then try again.`));
      return 'error';
    }
    if (!res.ok) {
      const reason = res.reason === 'no-data' ? L(`Les cartes de ${chosen.short} ne sont pas publiées en ce moment.`, `The ${chosen.short} maps are not being published at the moment.`) : L(`${chosen.short} ne fournit pas « ${layer.label.toLowerCase()} »${layer.levels && s.level !== 'surface' ? ' à ce niveau' : ''}.`, `${chosen.short} does not provide “${layer.label.toLowerCase()}”${layer.levels && s.level !== 'surface' ? ' at this level' : ''}.`);
      this.emitNoSource('unavailable', layer, chosen, reason);
      return;
    }
    const requested = this.timeFor(s);
    const target = requested ? new Date(requested) : new Date();
    const pick = await this.pickModel(chosen, variable, res.source, target.getTime());
    if (seq !== this.seq) return;
    const src = pick.source;
    const model = pick.model;
    const { index, clamped, ended } = this.pickIndex(src, requested, variable);
    const stepTime = src.runs.steps[index].time;
    const file = omFileUrl(src.domain, src.runs.steps[index].run, stepTime);
    const domains = [src.domain, ...chosen.domains];
    const shown: Partial<MapStatus> = {
      layer,
      model,
      chosen,
      switched: pick.switched,
      source: src,
      steps: src.runs.steps,
      stepIndex: index,
      timeline: pick.timeline,
      timelineIndex: nearestStepIndex(pick.timeline, requested ? target : stepTime),
      horizonEnd: pick.horizonEnd,
      clamped
    };
    const absent =
      ended !== undefined
        ? L(`La prévision téléchargée s’arrête le ${endFmt.format(ended)}`, `The downloaded forecast ends on ${endFmt.format(ended)}`)
        : this.blind() && !this.storedFiles(variable).has(file)
          ? this.notDownloadedReason(variable, domains)
          : undefined;
    if (absent) {
      this.clearData();
      this.emit({ ...shown, kind: 'unavailable', reason: absent });
      return;
    }
    this.emit({ ...shown, kind: 'loading', reason: undefined });
    // The timeline may reach beyond the chosen model: resolve the fallbacks in the background
    if (!pick.switched) void this.extendTimelineLater(seq, chosen, variable, res.source, requested ? target : stepTime);

    const url = this.buildUrl(src, index, variable);
    if (chart) return this.renderChartWind(seq, src, url, force);
    const directional = variableHasDirections(variable);
    // Wind first. A wind layer is the wind; any other layer starts its particles before its field.
    let wind: Promise<void> = Promise.resolve();
    if (!directional) {
      wind = this.renderFlow(seq, stepTime, model, endWind).finally(endWind);
    }
    const endField = this.gate.start(directional ? LOAD_PRIORITY.wind : LOAD_PRIORITY.field);
    try {
      if (!directional) await this.gate.wait(LOAD_PRIORITY.field);
      if (seq !== this.seq) return;
      // A forced reload of the shown URL (new colours) keeps the old field on screen until the new one lands
      await this.field.show(url, force, () => {
        if (seq !== this.seq) return;
        // What is in view is there and true: the loading bar alone tells of the rest
        if (directional) this.applyFlowForDirectional();
        else this.applyParticles();
        this.emit({ kind: 'ready' });
        endField();
      });
      if (seq !== this.seq) return;
      this.emit({ kind: 'ready' });
    } catch (e) {
      if (seq !== this.seq) return;
      console.warn('[kornog] layer load failed', e);
      if (this.offlineNow() && this.hasRegions() && !this.storedFiles(variable).has(file)) {
        // The browser claims a connection that does not answer: an older saved run may still show
        if (this.ctx.runs.preferStored().length) {
          queueMicrotask(() => void this.render());
          return;
        }
        // Let the particles of this step settle before the map is emptied
        await wind;
        if (seq !== this.seq) return;
        this.clearData();
        this.emit({ kind: 'unavailable', reason: this.notDownloadedReason(variable, domains) });
        return;
      }
      this.emit({ kind: 'error', reason: L('Le téléchargement des données a échoué. Vérifiez la connexion puis réessayez.', 'The data could not be downloaded. Check the connection, then try again.') });
      return 'error';
    } finally {
      endField();
      if (directional) endWind();
    }
    if (directional) this.applyFlowForDirectional();
    else await wind;
    if (seq !== this.seq) return;
    // Rain and snow need no wind: they fall even where the wind could not be read
    this.applyParticles();
    this.planPrefetch(src, index, variable, directional);
  }

  /** The chart's wind: arrows alone, in the layer that draws no colour. */
  private async renderChartWind(seq: number, src: ResolvedSource, url: string, force: boolean): Promise<'error' | void> {
    if (this.field.currentUrl) this.field.clear();
    try {
      await this.flow.show(url, force, () => {
        if (seq !== this.seq) return;
        this.flowSource = src;
        this.applyParticles();
        this.emit({ kind: 'ready' });
      });
    } catch (e) {
      if (seq !== this.seq) return;
      console.warn('[kornog] chart wind failed', e);
      this.flow.clear();
      this.flowSource = null;
      this.emit({ kind: 'error', reason: L('Le vent n’a pas pu être téléchargé. Vérifiez la connexion puis réessayez.', 'The wind could not be downloaded. Check the connection, then try again.') });
      return 'error';
    }
    if (seq !== this.seq) return;
    this.flowSource = src;
    this.applyParticles();
    this.emit({ kind: 'ready' });
  }

  private onResize = () => {
    this.measureRoom();
    this.applyParticles();
  };

  private onMoved = () => {
    for (const l of [this.flow, this.field, this.iso]) void l.viewMoved();
  };

  private pausePrefetch = () => this.prefetcher.cancel();

  private resumePrefetch = () => {
    if (this.prefetchPlan) void this.prefetcher.run(this.prefetchPlan());
  };

  private onVisibility = () => {
    if (document.visibilityState === 'hidden') this.prefetcher.cancel();
    else {
      this.resumePrefetch();
      this.refreshSaved();
    }
  };

  /**
   * Time passes while a saved forecast is on screen, or while the app is suspended: look again, so
   * that « maintenant » never stays on a forecast that has ended.
   */
  private refreshSaved() {
    if (!((this.offlineNow() && this.hasRegions()) || this.status.source?.runs.offline)) return;
    void this.render();
    void this.renderIsolines();
  }

  /** Resolves once the map has not been moving for a moment. */
  private async settleMap(signal: AbortSignal) {
    const sleep = (ms: number) => new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
    });
    await sleep(400);
    while (!signal.aborted && this.map.isMoving()) await sleep(250);
  }

  /**
   * Next steps (and the previous one) of the layer shown, then of its wind particles. While
   * playing, only what is ahead matters and a little further.
   */
  private planPrefetch(src: ResolvedSource, index: number, variable: string, directional: boolean) {
    if (this.offlineNow()) return;
    const steps = src.runs.steps;
    const layer = getLayer(this.ctx.store.get().layer)!;
    const flow = directional ? null : this.flowSource;
    const windVar = flow && layer.particleVariable ? layer.particleVariable(layer.levels?.includes(this.ctx.store.get().level) ? this.ctx.store.get().level : 'surface') : null;
    const offsets = this.ctx.playing ? [1, 2, 3, 4] : [1, 2, 3, -1];
    const plan = () => {
      const targets: PrefetchTarget[] = [];
      for (const o of offsets) {
        const i = index + o;
        if (i < 0 || i >= steps.length) continue;
        const files = [{ url: omFileUrl(src.domain, steps[i].run, steps[i].time), variable }];
        if (flow && windVar) {
          const fi = nearestStepIndex(flow.runs.steps, steps[i].time);
          if (fi >= 0) files.push({ url: omFileUrl(flow.domain, flow.runs.steps[fi].run, flow.runs.steps[fi].time), variable: windVar });
        }
        // Isolines read the same .om files (another variable, maybe another model): warm those too
        const st = this.ctx.store.get();
        const iso = this.side === 'a' && this.isoSource ? isolineSpec(st.isolines, st.level) : null;
        let isoKey = '';
        const isoSteps = this.isoSource?.runs.steps ?? [];
        const ii = nearestStepIndex(isoSteps, steps[i].time);
        // An empty step list gives -1: nothing to warm for that source
        if (iso && this.isoSource && ii >= 0) {
          const file = { url: omFileUrl(this.isoSource.domain, isoSteps[ii].run, isoSteps[ii].time), variable: iso.variable };
          if (!files.some((f) => f.url === file.url && f.variable === file.variable)) {
            files.push(file);
            isoKey = `|iso:${this.isoSource.domain}:${iso.variable}`;
          }
        }
        targets.push({ key: `${src.domain}|${variable}|${steps[i].time.getTime()}${isoKey}`, files });
      }
      return targets;
    };
    this.prefetchPlan = plan;
    void this.prefetcher.run(plan());
  }

  /** The chosen model, or the fallback that still covers `target` when the chosen one has stopped. */
  private async pickModel(chosen: ModelInfo, variable: string, own: ResolvedSource, target: number) {
    const ownSteps = own.runs.steps;
    const ownEnd = ownSteps[ownSteps.length - 1].time.getTime();
    const keep = { model: chosen, source: own, switched: undefined as ModelSwitch | undefined, timeline: ownSteps, horizonEnd: undefined as number | undefined };
    if (target <= ownEnd) return keep;
    const { entries, sources } = await this.resolveFallbacks(chosen, variable, own);
    const s = this.ctx.store.get();
    const eff = effectiveModel(chosen, target, entries, { lon: s.lon, lat: s.lat });
    const timeline = extendTimeline(ownSteps, entries.slice(1).map((e) => sources.get(e.model.id)?.runs.steps ?? []));
    const horizonEnd = timeline.length > ownSteps.length ? ownEnd : undefined;
    if (!eff.switched) return { ...keep, timeline, horizonEnd };
    return { model: eff.model, source: sources.get(eff.model.id)!, switched: { from: chosen, to: eff.model, end: ownEnd }, timeline, horizonEnd };
  }

  /** Horizons of the chosen model and of its first fallbacks, with their sources. */
  private async resolveFallbacks(chosen: ModelInfo, variable: string, own: ResolvedSource) {
    const s = this.ctx.store.get();
    const pool: HorizonEntry[] = MODELS.filter((m) => m.kind === chosen.kind).map((model) => ({ model, end: null }));
    const chain = fallbackChain(chosen, pool, { lon: s.lon, lat: s.lat }).slice(0, 4);
    const sources = new Map<string, ResolvedSource>([[chosen.id, own]]);
    const resolved = await Promise.all(
      chain.map(async (e): Promise<HorizonEntry> => {
        const r = await resolveSource(this.ctx.runs, e.model, variable);
        if (!r.ok) return e;
        sources.set(e.model.id, r.source);
        const steps = r.source.runs.steps;
        return { model: e.model, end: steps[steps.length - 1].time.getTime() };
      })
    );
    const ownSteps = own.runs.steps;
    const entries: HorizonEntry[] = [{ model: chosen, end: ownSteps[ownSteps.length - 1].time.getTime() }, ...resolved];
    return { entries, sources };
  }

  private async extendTimelineLater(seq: number, chosen: ModelInfo, variable: string, own: ResolvedSource, at: Date) {
    const { entries, sources } = await this.resolveFallbacks(chosen, variable, own);
    if (seq !== this.seq || this.status.switched) return;
    const ownSteps = own.runs.steps;
    const timeline = extendTimeline(ownSteps, entries.slice(1).map((e) => sources.get(e.model.id)?.runs.steps ?? []));
    if (timeline.length === ownSteps.length) return;
    this.emit({ timeline, timelineIndex: nearestStepIndex(timeline, at), horizonEnd: ownSteps[ownSteps.length - 1].time.getTime() });
  }

  private applyFlowForDirectional() {
    this.flow.clear();
    this.flowSource = null;
    this.applyParticles();
  }

  /** Particles on a separate wind layer, for layers whose own field has no directions. */
  private async renderFlow(seq: number, time: Date, model: ModelInfo, onView: () => void) {
    const s = this.ctx.store.get();
    const layer = getLayer(s.layer)!;
    this.field.setParticles(undefined);
    if (!layer.particleVariable) {
      this.flow.clear();
      this.flowSource = null;
      return;
    }
    const windVar = layer.particleVariable(layer.levels?.includes(s.level) ? s.level : 'surface');
    const atmosphere = model.kind === 'atmosphere' ? model : getModel(s.models.atmosphere)!;
    const res = await resolveSource(this.ctx.runs, atmosphere, windVar);
    if (seq !== this.seq) return;
    if (!res.ok) {
      this.flow.clear();
      this.flowSource = null;
      return;
    }
    const idx = nearestStepIndex(res.source.runs.steps, time);
    const step = res.source.runs.steps[idx];
    if (this.blind() && !this.storedFiles(windVar).has(omFileUrl(res.source.domain, step.run, step.time))) {
      this.flow.clear();
      this.flowSource = null;
      return;
    }
    this.flowSource = res.source;
    try {
      await this.flow.show(this.buildUrl(res.source, idx, windVar), false, () => {
        if (seq !== this.seq) return;
        this.applyParticles();
        onView();
      });
    } catch {
      // The field stays visible, but the previous step's wind must not stay drawn as current
      if (seq === this.seq) {
        this.flow.clear();
        this.flowSource = null;
      }
    }
    this.applyParticles();
  }

  private particles(): { from: 'field' | 'flow'; config: GpuParticleConfig } | undefined {
    const s = this.ctx.store.get();
    if (isChart(s.layer) || !s.particles || lightMode() || this.ctx.settings.reducedMotion()) return undefined;
    const look = particleLook(getLayer(s.layer)!, dark(this.ctx));
    if (!look) return undefined;
    // The floor comes before the user's own choice, which would otherwise change nothing on a phone
    const usual = Math.min(24000, Math.max(2500, 9000 * this.room) * this.ctx.settings.get().particleDensity);
    return { from: look.from, config: { ...look.config, count: Math.round(usual * look.density) } };
  }

  /** Share of the particles of a computer screen this map gets. Asked at each hour, it would make the page lay itself out. */
  private measureRoom() {
    const canvas = this.map.getCanvas();
    const area = (canvas.clientWidth * canvas.clientHeight) / (1280 * 800);
    // Fewer particles on phones and low-core devices (the GPU shares the frame with the page)
    const weak = matchMedia('(pointer: coarse)').matches ? 0.6 : 1;
    const cores = Math.min(1, Math.max(0.5, (navigator.hardwareConcurrency || 4) / 8));
    this.room = area * weak * cores;
  }

  private applyParticles() {
    const particles = this.particles();
    const arrows = this.arrowConfig();
    const variable = this.status.source?.variable;
    // Arrows always show the wind (or the field's own direction); rain and snow fall from the field
    const own = Boolean(variable && variableHasDirections(variable) && !isChart(this.status.layer.id));
    const flow = !own && this.flowSource;
    this.field.setParticles(particles?.from === 'field' ? particles.config : undefined);
    this.field.setArrows(own ? arrows : undefined);
    this.flow.setParticles(flow && particles?.from === 'flow' ? particles.config : undefined);
    this.flow.setArrows(flow ? arrows : undefined);
  }

  /** Arrows pointing where the wind goes, thicker and more opaque as it strengthens (m/s). */
  private arrowConfig(): GpuArrowConfig | undefined {
    if (!this.ctx.store.get().arrows) return undefined;
    const chart = isChart(this.ctx.store.get().layer);
    const ink: [number, number, number] = dark(this.ctx) ? [1, 1, 1] : chart ? [0.35, 0.08, 0.42] : [0.08, 0.1, 0.14];
    return {
      // Far apart on the chart, where the marks and depths come first
      spacingPx: chart ? 112 : 52,
      sizePx: chart ? 34 : 28,
      color: ink,
      levels: [
        { minSpeed: 0, alpha: 0.35, width: 1 },
        { minSpeed: 3.4, alpha: 0.6, width: 1.3 }, // force 3
        { minSpeed: 8, alpha: 0.8, width: 1.7 }, // force 5
        { minSpeed: 13.9, alpha: 0.95, width: 2.2 }, // force 7
        { minSpeed: 20.8, alpha: 1, width: 2.8 } // force 9
      ]
    };
  }

  private isoSeq = 0;

  async renderIsolines(force = false): Promise<void> {
    // Isolines are their own part of the loading bar (N of M with the field)
    const key = `iso-${this.side}`;
    this.ctx.loading.begin(key);
    try {
      await this.renderIsolinesNow(force);
    } finally {
      this.ctx.loading.end(key);
    }
  }

  private async renderIsolinesNow(force: boolean): Promise<void> {
    const seq = ++this.isoSeq;
    const s = this.ctx.store.get();
    if (s.isolines === 'none' || this.side === 'b' || isChart(s.layer)) {
      this.iso.clear();
      this.isoSource = null;
      this.iso.setContours(undefined);
      return;
    }
    // After the wind and the field of this step, so the model they settled on is the one we follow
    await this.gate.wait(LOAD_PRIORITY.isolines);
    if (seq !== this.isoSeq) return;
    const spec = isolineSpec(s.isolines, s.level)!;
    // Isolines follow the model actually drawn (the fallback past the chosen model's horizon)
    const atmosphere = this.status.model.kind === 'atmosphere' ? this.status.model : getModel(s.models.atmosphere)!;
    const res = await resolveSource(this.ctx.runs, atmosphere, spec.variable);
    if (seq !== this.isoSeq) return;
    if (!res.ok) {
      this.iso.clear();
      this.isoSource = null;
      // Offline, an unreachable source says nothing about what the model publishes
      if (!(res.reason === 'network' && this.offlineNow())) this.ctx.notices.show({ id: 'iso', kind: 'info', text: L(`${atmosphere.short} ne fournit pas ces isolignes.`, `${atmosphere.short} does not provide these isolines.`) });
      return;
    }
    const time = this.status.steps[this.status.stepIndex]?.time ?? (s.time ? new Date(s.time) : new Date());
    const idx = nearestStepIndex(res.source.runs.steps, time);
    const step = res.source.runs.steps[idx];
    if (this.blind() && !this.storedFiles(spec.variable).has(omFileUrl(res.source.domain, step.run, step.time))) {
      this.iso.clear();
      this.isoSource = null;
      return;
    }
    this.isoSource = res.source;
    const isDark = dark(this.ctx);
    const style: GpuContourStyle = {
      color: isDark ? [1, 1, 1] : [0.08, 0.1, 0.16],
      classAlphas: [0.45, 0.6, 0.8, 0.95],
      classWidths: [0.9, 1.3, 1.8, 2.4],
      moduli: spec.moduli
    };
    const url = this.buildUrl(res.source, idx, spec.variable, `&contours=true&intervals=${spec.interval}`);
    if (force) this.iso.clear();
    this.iso.setContours(style);
    try {
      await this.iso.show(url, false, () => {});
    } catch {
      // The field stays usable, but the previous step's isolines must not stay drawn as current
      if (seq === this.isoSeq) {
        this.iso.clear();
        this.isoSource = null;
      }
    }
    // Now that the isolines' source is known, the next steps can warm their files too
    if (seq === this.isoSeq) this.resumePrefetch();
  }

  private offerNewRun(domain: string) {
    if (!this.activeDomains().includes(domain)) return;
    const model = this.status.model;
    this.ctx.notices.show({
      id: this.side === 'a' ? NEW_RUN_NOTICE : `${NEW_RUN_NOTICE}-b`,
      kind: 'info',
      timeout: 0,
      text: L(`Une nouvelle prévision ${model.short} est disponible.`, `A new ${model.short} forecast is available.`),
      actions: [
        {
          label: L('Mettre à jour', 'Update'),
          run: () => {
            // Every controller showing these domains (this one included) reloads on accept
            this.ctx.runs.acceptPending(this.activeDomains());
            this.ctx.announce(L(`Prévision ${model.short} mise à jour.`, `${model.short} forecast updated.`));
          }
        },
        { label: L('Ignorer', 'Ignore'), run: () => this.ctx.runs.dismissPending(this.activeDomains()) }
      ]
    });
  }

  /** Retry after an error or for an unavailable domain. */
  retry(): void {
    const atmosphere = getModel(this.ctx.store.get().models.atmosphere);
    const domains = new Set([...this.status.model.domains, ...(atmosphere?.domains ?? []), ...this.activeDomains()]);
    for (const d of domains) this.ctx.runs.retry(d);
    void this.render(true);
    void this.renderIsolines(true);
  }

  /** Fade the forecast under observations (radar, satellite) so they stay readable. */
  setBackdrop(dimmed: boolean): void {
    this.field.setOpacity(dimmed ? 0.35 : 1);
    this.flow.setOpacity(dimmed ? 0.35 : 1);
  }

  dispose(): void {
    clearInterval(this.pollTimer);
    this.prefetcher.cancel();
    this.map.off('resize', this.onResize);
    this.map.off('movestart', this.pausePrefetch);
    this.map.off('moveend', this.resumePrefetch);
    this.map.off('moveend', this.onMoved);
    document.removeEventListener('visibilitychange', this.onVisibility);
    for (const u of this.unsubs) u();
    this.listeners.clear();
    for (const l of [this.field, this.flow, this.iso]) l.remove();
  }
}
