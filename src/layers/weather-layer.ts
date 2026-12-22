/**
 * Adapter around the map library's GPU weather layer. It hides an experimental API behind three
 * small operations (show a URL, particles on/off, isolines style) and falls back to the tile
 * protocol when the GPU path fails on this device, stepping without blending.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';
import { WeatherGpuLayer, type GpuArrowConfig, type GpuContourStyle, type GpuParticleConfig } from '@openmeteo/weather-map-layer/gpu';
import type { OmProtocolSettings } from '@openmeteo/weather-map-layer';

export interface WeatherLayerOptions {
  id: string;
  /** Draw the coloured field; false for particles-only or isolines-only layers. */
  drawRaster: boolean;
  /** Layer to insert below (labels and borders stay on top). */
  beforeId?: string;
  settings: OmProtocolSettings;
  onFatal?: (error: Error) => void;
}

/** Repaint window after a swap: the 300 ms fade plus time to upload the field. */
const NUDGE_MS = 1500;

export class WeatherLayer {
  private gpu: WeatherGpuLayer | null;
  private fallbackUrl: string | null = null;
  private url: string | null = null;
  private abort: AbortController | null = null;
  /** The load of `url`, shared by same-URL callers; null once settled or cleared. */
  private loading: Promise<void> | null = null;
  private nudgeUntil = 0;
  private nudgeFrame = 0;
  private opacity = 1;
  readonly id: string;

  constructor(private map: MapLibreMap, private opts: WeatherLayerOptions) {
    this.id = opts.id;
    this.gpu = new WeatherGpuLayer({
      id: opts.id,
      settings: opts.settings,
      drawRaster: opts.drawRaster,
      fadeMs: 300,
      opacity: 1,
      onFatalError: (e) => this.toFallback(e)
    });
    map.addLayer(this.gpu, opts.beforeId && map.getLayer(opts.beforeId) ? opts.beforeId : undefined);
  }

  get currentUrl(): string | null {
    return this.url;
  }

  get usesFallback(): boolean {
    return this.gpu === null;
  }

  /**
   * Load and show an om:// URL; resolves once visible. Newer calls supersede older ones. What is
   * on screen stays until the new field has landed. `force` loads the URL again even when it is
   * the one shown (new colour scales), still without blanking the layer.
   */
  async show(url: string, force = false): Promise<void> {
    if (url === this.url && !force) return this.loading ?? undefined;
    this.url = url;
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    if (!this.gpu) {
      this.loading = null;
      this.showRaster(url);
      return;
    }
    const load = this.load(url, abort);
    this.loading = load;
    return load;
  }

  private async load(url: string, abort: AbortController): Promise<void> {
    try {
      // setUrl keeps only the latest load and swaps it in on the next frame
      await this.gpu!.setUrl(url, abort.signal);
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
    this.loading = null;
    this.abort?.abort();
    this.stopNudge();
    // While the graphics context is lost there is no style: the layers are built again afterwards
    if (this.map.style === null) return;
    if (this.gpu) {
      this.map.removeLayer(this.id);
      this.gpu = new WeatherGpuLayer({ id: this.id, settings: this.opts.settings, drawRaster: this.opts.drawRaster, fadeMs: 300, opacity: this.opacity, onFatalError: (e) => this.toFallback(e) });
      this.map.addLayer(this.gpu, this.opts.beforeId && this.map.getLayer(this.opts.beforeId) ? this.opts.beforeId : undefined);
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
