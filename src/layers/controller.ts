/**
 * Map weather controller: turns the app state (layer, level, model, time, overlays) into the three
 * GPU layers on the map — the coloured field, the wind particles and the isolines — and reports
 * one status the timeline, model chip and legend all read.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';
import { defaultOmProtocolSettings, variableHasDirections, variableUsesDeltaTime, type OmProtocolSettings } from '@openmeteo/weather-map-layer';
import type { GpuArrowConfig, GpuContourStyle, GpuParticleConfig } from '@openmeteo/weather-map-layer/gpu';
import type { AppContext } from '../app';
import { resolveSource, type ResolvedSource } from '../data/availability';
import { getModel, type ModelInfo } from '../data/catalogue';
import type { AppState } from '../state/store';
import { nearestStepIndex, omFileUrl, stepHours, type Step } from '../data/runs';
import { colorScalesFor } from './palettes';
import { getLayer, layerVariable, type LayerDef } from './registry';
import { WeatherLayer } from './weather-layer';

export type MapStatusKind = 'resolving' | 'loading' | 'ready' | 'unavailable' | 'error';

export interface MapStatus {
  kind: MapStatusKind;
  layer: LayerDef;
  model: ModelInfo;
  source?: ResolvedSource;
  steps: Step[];
  stepIndex: number;
  /** Why the layer cannot be shown (unavailable / error). */
  reason?: string;
  /** The requested time was outside the model's horizon and was moved to the nearest step. */
  clamped?: boolean;
}

const POLL_MS = 10 * 60_000;
const NEW_RUN_NOTICE = 'new-run';

function dark(ctx: AppContext) {
  return ctx.settings.dark();
}

interface ProtocolInputs {
  dark: boolean;
  palette: string;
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
  private unsubs: (() => void)[] = [];
  private lastInputs: ProtocolInputs;

  /**
   * Side 'b' is the right half of the split view: it shows the split model (and split time when
   * set) on its own map, without isolines. It polls and offers new runs for its own domains.
   */
  constructor(private ctx: AppContext, private map: MapLibreMap, private beforeId: string | undefined, private side: 'a' | 'b' = 'a') {
    this.protocol = this.buildProtocol();
    this.lastInputs = this.protocolInputs();
    [this.iso, this.field, this.flow] = this.createLayers();
    const s = ctx.store.get();
    const layer = getLayer(s.layer)!;
    this.status = { kind: 'resolving', layer, model: this.modelFor(s), steps: [], stepIndex: -1 };

    this.unsubs.push(
      ctx.store.on(['layer', 'level', 'models', 'time', 'split'], () => void this.render()),
      ctx.store.on(['particles', 'arrows'], () => this.applyParticles()),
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
    map.on('resize', () => this.applyParticles());
    if (side === 'a') {
      this.unsubs.push(
        ctx.store.on(['isolines', 'level', 'models', 'time'], () => void this.renderIsolines())
      );
    }
    // Each map polls its own domains: the split model is often a different one
    this.pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') void ctx.runs.poll(this.activeDomains());
    }, POLL_MS);
    void this.render();
    void this.renderIsolines();
  }

  private createLayers(): [WeatherLayer, WeatherLayer, WeatherLayer] {
    const onFatal = (e: Error) => this.onGpuFailure(e);
    const settings = this.protocol;
    const iso = new WeatherLayer(this.map, { id: 'wx-iso', drawRaster: false, beforeId: this.beforeId, settings, onFatal });
    // Field below isolines, particles on top of the field
    const field = new WeatherLayer(this.map, { id: 'wx-field', drawRaster: true, beforeId: 'wx-iso', settings, onFatal });
    const flow = new WeatherLayer(this.map, { id: 'wx-flow', drawRaster: false, beforeId: 'wx-iso', settings, onFatal });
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
    for (const l of this.listeners) l(this.status);
  }

  /** URL of the coloured field currently shown (for the value picker). */
  get fieldUrl(): string | null {
    return this.field.currentUrl;
  }

  private buildProtocol(): OmProtocolSettings {
    const mode = this.ctx.store.get().palette;
    return {
      ...defaultOmProtocolSettings,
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
      text: 'Votre carte graphique ne permet pas l’affichage animé : Kornog passe en mode tuiles, sans particules ni transitions.'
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

  /** Index of the step to show for a source and the requested time. */
  private pickIndex(src: ResolvedSource, time: string | null): { index: number; clamped: boolean } {
    const steps = src.runs.steps;
    const target = time ? new Date(time) : new Date();
    const index = nearestStepIndex(steps, target);
    const first = steps[0].time.getTime();
    const last = steps[steps.length - 1].time.getTime();
    const t = target.getTime();
    const tolerance = 3 * 3_600_000;
    return { index, clamped: time !== null && (t < first - tolerance || t > last + tolerance) };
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
    const seq = ++this.seq;
    const s = this.ctx.store.get();
    const layer = getLayer(s.layer)!;
    const model = this.modelFor(s);
    const variable = layerVariable(layer, s.level);
    const sameSource = this.status.source && this.status.layer.id === layer.id && this.status.model.id === model.id && this.status.source.variable === variable;
    if (!sameSource) this.emit({ kind: 'resolving', layer, model, reason: undefined });
    const res = await resolveSource(this.ctx.runs, model, variable);
    if (seq !== this.seq) return;
    if (!res.ok) {
      this.field.clear();
      this.flow.clear();
      this.flowSource = null;
      this.emit({
        kind: 'unavailable',
        layer,
        model,
        source: undefined,
        steps: [],
        stepIndex: -1,
        reason: res.reason === 'no-data' ? `Les cartes de ${model.short} ne sont pas publiées en ce moment.` : `${model.short} ne fournit pas « ${layer.label.toLowerCase()} »${layer.levels && s.level !== 'surface' ? ' à ce niveau' : ''}.`
      });
      return;
    }
    const src = res.source;
    const { index, clamped } = this.pickIndex(src, this.timeFor(s));
    this.emit({ kind: 'loading', layer, model, source: src, steps: src.runs.steps, stepIndex: index, clamped, reason: undefined });
    const url = this.buildUrl(src, index, variable);
    try {
      if (force && this.field.currentUrl === url) this.field.clear();
      await this.field.show(url);
      if (seq !== this.seq) return;
      this.emit({ kind: 'ready' });
    } catch (e) {
      if (seq !== this.seq) return;
      console.warn('[kornog] layer load failed', e);
      this.emit({ kind: 'error', reason: 'Le téléchargement des données a échoué. Vérifiez la connexion puis réessayez.' });
      return 'error';
    }
    await this.renderFlow(seq, src.runs.steps[index].time);
  }

  /** Particles: on the field itself when it has directions, else on a separate wind layer. */
  private async renderFlow(seq: number, time: Date) {
    const s = this.ctx.store.get();
    const layer = getLayer(s.layer)!;
    const variable = layerVariable(layer, s.level);
    if (variableHasDirections(variable)) {
      this.flow.clear();
      this.flowSource = null;
      this.applyParticles();
      return;
    }
    this.field.setParticles(undefined);
    if (!layer.particleVariable) {
      this.flow.clear();
      this.flowSource = null;
      return;
    }
    const windVar = layer.particleVariable(layer.levels?.includes(s.level) ? s.level : 'surface');
    const res = await resolveSource(this.ctx.runs, getModel(s.models.atmosphere)!, windVar);
    if (seq !== this.seq) return;
    if (!res.ok) {
      this.flow.clear();
      this.flowSource = null;
      return;
    }
    this.flowSource = res.source;
    const idx = nearestStepIndex(res.source.runs.steps, time);
    try {
      await this.flow.show(this.buildUrl(res.source, idx, windVar));
    } catch {
      // particles are decorative: a failure leaves the field visible
    }
    this.applyParticles();
  }

  private particleConfig(): GpuParticleConfig | undefined {
    const s = this.ctx.store.get();
    if (!s.particles || this.ctx.settings.reducedMotion()) return undefined;
    const canvas = this.map.getCanvas();
    const area = (canvas.clientWidth * canvas.clientHeight) / (1280 * 800);
    const count = Math.round(Math.min(24000, Math.max(2500, 9000 * area * this.ctx.settings.get().particleDensity)));
    const layer = getLayer(s.layer)!;
    const waves = layer.category === 'sea';
    return {
      count,
      sizePx: waves ? 1.6 : 1.3,
      color: [1, 1, 1],
      opacity: 0.85,
      speedPxPerSec: waves ? 4 : layer.id === 'currents' ? 18 : 1.4,
      zoomSpeedGain: 0.2,
      fadeOpacity: 0.955,
      maxAgeSec: 4,
      calmThreshold: waves ? 0.2 : 0.6,
      shape: waves ? 'dash' : 'point',
      fieldDownsample: 1
    };
  }

  private applyParticles() {
    const config = this.particleConfig();
    const arrows = this.arrowConfig();
    const variable = this.status.source?.variable;
    if (variable && variableHasDirections(variable)) {
      this.field.setParticles(config);
      this.field.setArrows(arrows);
      this.flow.setParticles(undefined);
      this.flow.setArrows(undefined);
    } else {
      this.field.setParticles(undefined);
      this.field.setArrows(undefined);
      this.flow.setParticles(this.flowSource ? config : undefined);
      this.flow.setArrows(this.flowSource ? arrows : undefined);
    }
  }

  /** Arrows pointing where the wind goes, thicker and more opaque as it strengthens (m/s). */
  private arrowConfig(): GpuArrowConfig | undefined {
    if (!this.ctx.store.get().arrows) return undefined;
    const ink: [number, number, number] = dark(this.ctx) ? [1, 1, 1] : [0.08, 0.1, 0.14];
    return {
      spacingPx: 52,
      sizePx: 28,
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
    if (s.isolines === 'none' || this.side === 'b') {
      this.iso.clear();
      this.isoSource = null;
      this.iso.setContours(undefined);
      return;
    }
    const level = s.level !== 'surface' && s.level.endsWith('hPa') ? s.level : null;
    const spec =
      s.isolines === 'pressure'
        ? { variable: 'pressure_msl', interval: 4, moduli: [8, 20, 1000] as [number, number, number] }
        : s.isolines === 'temperature'
          ? { variable: level ? `temperature_${level}` : 'temperature_2m', interval: 2, moduli: [10, 20, 1000] as [number, number, number] }
          : { variable: `geopotential_height_${level ?? '500hPa'}`, interval: 40, moduli: [200, 1000, 100000] as [number, number, number] };
    const res = await resolveSource(this.ctx.runs, getModel(s.models.atmosphere)!, spec.variable);
    if (seq !== this.isoSeq) return;
    if (!res.ok) {
      this.iso.clear();
      this.isoSource = null;
      this.ctx.notices.show({ id: 'iso', kind: 'info', text: `${getModel(s.models.atmosphere)!.short} ne fournit pas ces isolignes.` });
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
    const time = this.status.steps[this.status.stepIndex]?.time ?? (s.time ? new Date(s.time) : new Date());
    const idx = nearestStepIndex(res.source.runs.steps, time);
    const url = this.buildUrl(res.source, idx, spec.variable, `&contours=true&intervals=${spec.interval}`);
    if (force) this.iso.clear();
    this.iso.setContours(style);
    try {
      await this.iso.show(url);
    } catch {
      // isolines are an overlay: the field stays usable
    }
  }

  private offerNewRun(domain: string) {
    if (!this.activeDomains().includes(domain)) return;
    const model = this.status.model;
    this.ctx.notices.show({
      id: this.side === 'a' ? NEW_RUN_NOTICE : `${NEW_RUN_NOTICE}-b`,
      kind: 'info',
      timeout: 0,
      text: `Une nouvelle prévision ${model.short} est disponible.`,
      actions: [
        {
          label: 'Mettre à jour',
          run: () => {
            // Every controller showing these domains (this one included) reloads on accept
            this.ctx.runs.acceptPending(this.activeDomains());
            this.ctx.announce(`Prévision ${model.short} mise à jour.`);
          }
        },
        { label: 'Ignorer', run: () => this.ctx.runs.dismissPending(this.activeDomains()) }
      ]
    });
  }

  /** Retry after an error or for an unavailable domain. */
  retry(): void {
    for (const d of this.status.model.domains) this.ctx.runs.retry(d);
    void this.render(true);
  }

  /** Fade the forecast under observations (radar, satellite) so they stay readable. */
  setBackdrop(dimmed: boolean): void {
    this.field.setOpacity(dimmed ? 0.35 : 1);
    this.flow.setOpacity(dimmed ? 0.35 : 1);
  }

  dispose(): void {
    clearInterval(this.pollTimer);
    for (const u of this.unsubs) u();
    this.listeners.clear();
    for (const l of [this.field, this.flow, this.iso]) l.remove();
  }
}
