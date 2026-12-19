/**
 * Adapter around the map library's GPU weather layer. It hides an experimental API behind three
 * small operations (show a URL, particles on/off, isolines style) and falls back to the tile
 * protocol when the GPU path fails on this device, stepping without blending.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';
import { WeatherGpuLayer, type GpuContourStyle, type GpuParticleConfig } from '@openmeteo/weather-map-layer/gpu';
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

export class WeatherLayer {
  private gpu: WeatherGpuLayer | null;
  private fallbackUrl: string | null = null;
  private url: string | null = null;
  private abort: AbortController | null = null;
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

  /** Load and show an om:// URL; resolves once visible. Newer calls supersede older ones. */
  async show(url: string): Promise<void> {
    if (url === this.url) return;
    this.url = url;
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    if (!this.gpu) {
      this.showRaster(url);
      return;
    }
    try {
      const commit = await this.gpu.prepareUrl(url, abort.signal);
      if (commit && this.url === url) commit();
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') return;
      throw e;
    }
  }

  clear(): void {
    this.url = null;
    this.abort?.abort();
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

  setContours(style: GpuContourStyle | undefined): void {
    this.gpu?.setContours(style);
  }

  remove(): void {
    this.abort?.abort();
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
