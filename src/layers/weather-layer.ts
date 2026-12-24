/**
 * Adapter around the map library's GPU weather layer. It hides an experimental API behind three
 * small operations (show a URL, particles on/off, isolines style) and falls back to the tile
 * protocol when the GPU path fails on this device, stepping without blending.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';
import { WeatherGpuLayer, type GpuArrowConfig, type GpuContourStyle, type GpuParticleConfig } from '@openmeteo/weather-map-layer/gpu';
import type { OmProtocolSettings } from '@openmeteo/weather-map-layer';
import { mapCovered, ParticlePace } from './particle-pace';

/** The part of a field in view, read and shown before the whole of it (see first-view.ts). */
export interface FirstViewSource {
  /** Address of the part in view of a field, null when it should be read whole at once. */
  open(url: string): Promise<string | null>;
  /** Reads the whole field into the block cache. */
  warm(url: string, signal: AbortSignal): Promise<void>;
}

export interface WeatherLayerOptions {
  id: string;
  /** Draw the coloured field; false for particles-only or isolines-only layers. */
  drawRaster: boolean;
  /** Layer to insert below (labels and borders stay on top). */
  beforeId?: string;
  settings: OmProtocolSettings;
  onFatal?: (error: Error) => void;
  firstView?: FirstViewSource;
}

/** Repaint window after a swap: the 300 ms fade plus time to upload the field. */
const NUDGE_MS = 1500;

/** Fast enough for a missing picture to show: they fall across the screen in a second or two. */
const isFast = (config: GpuParticleConfig) => config.mode === 'rain';

/** The library's layer, which redraws the map without end while it has particles: here it asks at our pace. */
class PacedGpuLayer extends WeatherGpuLayer {
  private pace: ParticlePace | null = null;
  private inFrame = false;
  private frameStart = 0;
  private moving: GpuParticleConfig | undefined;

  override onAdd(map: MapLibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    const pace = new ParticlePace(() => map.triggerRepaint(), () => mapCovered(map.getContainer()));
    this.pace = pace;
    // The same map, but for the request made at the end of a picture
    const paced = Object.create(map, {
      triggerRepaint: {
        value: () => {
          if (!this.inFrame || !this.moving) return map.triggerRepaint();
          pace.slow = !isFast(this.moving) && !map.isMoving();
          pace.next(this.frameStart);
        }
      }
    }) as MapLibreMap;
    super.onAdd(paced, gl);
  }

  override onRemove(): void {
    this.pace?.stop();
    this.pace = null;
    super.onRemove();
  }

  override setParticles(config: GpuParticleConfig | undefined): void {
    this.moving = config;
    super.setParticles(config);
  }

  override render(...args: Parameters<WeatherGpuLayer['render']>): void {
    this.inFrame = true;
    this.frameStart = performance.now();
    try {
      super.render(...args);
    } finally {
      this.inFrame = false;
    }
  }
}

export class WeatherLayer {
  private gpu: WeatherGpuLayer | null;
  private fallbackUrl: string | null = null;
  private url: string | null = null;
  private abort: AbortController | null = null;
  /** The load of `url`, shared by same-URL callers; null once settled or cleared. */
  private loading: Promise<void> | null = null;
  /** Address of the part of `url` on screen while the rest is being read. */
  private partUrl: string | null = null;
  /** The rest of the field is being read: until it is swapped in, the part shown may follow the map. */
  private warming = false;
  /** Something was asked of the layer since it was made: there may be something to empty. */
  private used = false;
  private nudgeUntil = 0;
  private nudgeFrame = 0;
  private opacity = 1;
  readonly id: string;

  constructor(private map: MapLibreMap, private opts: WeatherLayerOptions) {
    this.id = opts.id;
    this.gpu = this.addGpuLayer();
  }

  private addGpuLayer(): WeatherGpuLayer {
    const { id, settings, drawRaster, beforeId } = this.opts;
    const gpu = new PacedGpuLayer({ id, settings, drawRaster, fadeMs: 300, opacity: this.opacity, onFatalError: (e) => this.toFallback(e) });
    this.map.addLayer(gpu, beforeId && this.map.getLayer(beforeId) ? beforeId : undefined);
    return gpu;
  }

  get currentUrl(): string | null {
    return this.partUrl ?? this.url;
  }

  get usesFallback(): boolean {
    return this.gpu === null;
  }

  /**
   * Load and show an om:// URL; resolves once visible. Newer calls supersede older ones. What is
   * on screen stays until the new field has landed. `force` loads the URL again even when it is
   * the one shown (new colour scales), still without blanking the layer. `onView` is called when the
   * part in view is on screen before the whole field.
   */
  async show(url: string, force = false, onView?: () => void): Promise<void> {
    if (url === this.url && !force) return this.loading ?? undefined;
    this.url = url;
    this.used = true;
    this.partUrl = null;
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    if (!this.gpu) {
      this.loading = null;
      this.showRaster(url);
      return;
    }
    const load = this.load(url, abort, force ? undefined : onView);
    this.loading = load;
    return load;
  }

  private async load(url: string, abort: AbortController, onView?: () => void): Promise<void> {
    try {
      if (onView && this.opts.firstView) await this.loadView(url, abort, onView);
      // setUrl keeps only the latest load and swaps it in on the next frame
      await this.gpu?.setUrl(url, abort.signal);
      if (this.abort === abort) this.partUrl = null;
      this.nudge();
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') return;
      // A failed URL must be retried by the next show, not reported as already shown
      // (unless the GPU path just gave way to the tile fallback, which shows this URL itself)
      if (this.url === url && this.gpu) {
        this.url = null;
        this.loading = null;
      }
      throw e;
    } finally {
      if (this.abort === abort) this.loading = null;
    }
  }

  /** Show the part in view, then read the rest. A part that cannot be read leaves it to the whole field. */
  private async loadView(url: string, abort: AbortController, onView: () => void): Promise<void> {
    const source = this.opts.firstView!;
    try {
      if (!(await this.showPart(url, abort))) return;
      onView();
      this.warming = true;
      await source.warm(url, abort.signal);
    } catch (e) {
      if (!abort.signal.aborted) console.warn('[kornog] first view failed', e);
    } finally {
      if (this.abort === abort) this.warming = false;
    }
    abort.signal.throwIfAborted();
  }

  private async showPart(url: string, abort: AbortController, wanted = () => true): Promise<boolean> {
    const part = await this.opts.firstView!.open(url);
    // The whole field, or another one, may have been asked for meanwhile: it must not be replaced
    if (!part || part === this.partUrl || abort.signal.aborted || !wanted()) return false;
    await this.gpu?.setUrl(part, abort.signal);
    if (!this.gpu || abort.signal.aborted || !wanted()) return false;
    this.partUrl = part;
    this.nudge();
    return true;
  }

  /** The map has moved: while only a part of the field is there, read what is in view now. */
  async viewMoved(): Promise<void> {
    const { url, abort } = this;
    if (!url || !abort || !this.warming) return;
    await this.showPart(url, abort, () => this.warming && this.abort === abort).catch(() => false);
  }

  /**
   * Keep the map drawing for the cross-fade: the swapped-in field is uploaded and faded in over
   * several frames, and an idle map would otherwise not draw again until the user moves it (the
   * library only repaints while the document has focus). One chain serves every call.
   */
  private nudge(ms = NUDGE_MS) {
    this.nudgeUntil = Math.max(this.nudgeUntil, performance.now() + ms);
    if (this.nudgeFrame) return;
    const tick = () => {
      this.nudgeFrame = 0;
      this.map.triggerRepaint();
      if (performance.now() < this.nudgeUntil) this.nudgeFrame = requestAnimationFrame(tick);
    };
    this.nudgeFrame = requestAnimationFrame(tick);
  }

  private stopNudge() {
    if (this.nudgeFrame) cancelAnimationFrame(this.nudgeFrame);
    this.nudgeFrame = 0;
    this.nudgeUntil = 0;
  }

  clear(): void {
    this.url = null;
    this.partUrl = null;
    this.loading = null;
    this.abort?.abort();
    this.stopNudge();
    // While the graphics context is lost there is no style: the layers are built again afterwards
    if (this.map.style === null) return;
    if (this.gpu) {
      // Every hour of the wind clears the layers it does not use
      if (!this.used) return;
      this.used = false;
      this.map.removeLayer(this.id);
      this.gpu = this.addGpuLayer();
    } else this.removeRaster();
  }

  setFadeMs(ms: number): void {
    this.gpu?.setFadeMs(ms);
  }

  setOpacity(opacity: number): void {
    this.opacity = opacity;
    this.gpu?.setOpacity(opacity);
    if (!this.gpu && this.map.getLayer(`${this.id}-raster`)) this.map.setPaintProperty(`${this.id}-raster`, 'raster-opacity', opacity);
  }

  setSettings(settings: OmProtocolSettings): void {
    this.opts.settings = settings;
    this.gpu?.setSettings(settings);
  }

  setParticles(config: GpuParticleConfig | undefined): void {
    this.gpu?.setParticles(config);
  }

  setArrows(config: GpuArrowConfig | undefined): void {
    this.gpu?.setArrows(config);
  }

  setContours(style: GpuContourStyle | undefined): void {
    this.gpu?.setContours(style);
  }

  remove(): void {
    this.abort?.abort();
    this.stopNudge();
    if (this.gpu && this.map.getLayer(this.id)) this.map.removeLayer(this.id);
    this.removeRaster();
  }

  private toFallback(error: Error) {
    if (!this.gpu) return;
    if (this.map.getLayer(this.id)) this.map.removeLayer(this.id);
    this.gpu = null;
    this.opts.onFatal?.(error);
    if (this.opts.drawRaster && this.url) this.showRaster(this.url);
  }

  private showRaster(url: string) {
    if (!this.opts.drawRaster) return;
    if (url === this.fallbackUrl) return;
    this.removeRaster();
    this.fallbackUrl = url;
    this.map.addSource(`${this.id}-src`, { type: 'raster', url, tileSize: 256 });
    this.map.addLayer({ id: `${this.id}-raster`, type: 'raster', source: `${this.id}-src`, paint: { 'raster-opacity': this.opacity, 'raster-fade-duration': 0 } }, this.opts.beforeId && this.map.getLayer(this.opts.beforeId) ? this.opts.beforeId : undefined);
  }

  private removeRaster() {
    if (this.map.getLayer(`${this.id}-raster`)) this.map.removeLayer(`${this.id}-raster`);
    if (this.map.getSource(`${this.id}-src`)) this.map.removeSource(`${this.id}-src`);
    this.fallbackUrl = null;
  }
}
