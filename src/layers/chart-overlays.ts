/**
 * What the chart adds to one map: its look, the seamarks, and the depth figures of the part in view.
 * Each map (the main one, the right half of the split view) has its own.
 */
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { AppContext } from '../app';
import { CHART_DEPTHS, CHART_SOUNDINGS, CHART_UNREAD, LAND_VEIL, SEAMARKS_ANCHOR, setBasemapView, type BasemapView } from '../map/basemap';
import { FULL_DETAIL_ZOOM, type CoastState, type FeedTile } from '../map/basemap-feed';
import { watchBasemapTiles, type BasemapWatch } from '../map/tile-fallback';
import { basemapView, seamarksShown } from '../map/chart-view';
import { placesToJudge } from '../map/tilted-scale';
import { insideWater, readWater, type WaterTile } from '../map/water-tiles';
import { boxOf, depthStore } from './chart-tiles';
import { DEPTH_MAX_ZOOM, DEPTH_MIN_ZOOM, gridsIn, levelFor, type Box } from './depth/grid';
import { inNarrows, pickSoundings, type Sounding } from './depth/soundings';
import { seamarkFeed, type MarkSource } from './marks/feed';
import { markStore } from './marks/store';
import { Reachability } from '../offline/reachability';
import { SEAMARKS_MIN_ZOOM, SEAMARKS_SOURCE, SeamarksOverlay } from './seamarks';
import { DetailedSeamarks } from './seamarks-detail';

/** `far` and `close`: the scale does not suit the source. `none`: the source has nothing there. */
export type DepthKind = 'off' | 'far' | 'close' | 'loading' | 'ok' | 'none' | 'error';
export interface DepthState {
  kind: DepthKind;
  spacingM: number;
  /** Where the sea marks on screen come from; absent when none are shown. */
  marks?: MarkSource;
  /** How the coastline on screen falls short of the scale, in either view; `late`: nothing of the basemap has come yet. Absent when it does not. */
  coast?: Exclude<CoastState, 'exact'> | 'late';
}

/** Room between two figures, pixels. */
const SOUNDING_GAP = 78;
const SOUNDINGS_MIN_ZOOM = 10;
const SETTLE_MS = 200;
/** A basemap that has given nothing after this long is said to be missing; it is usually there before. */
const BASEMAP_LATE_MS = 3000;
const WHOLE_MAP: FeedTile = { z: 0, x: 0, y: 0 };

export class ChartOverlays {
  private seamarks: SeamarksOverlay;
  private detail: DetailedSeamarks;
  /** The detailed marks did not come: the plain ones stand in until the page is opened again. */
  private detailFailed = false;
  private listeners = new Set<(s: DepthState) => void>();
  private state: DepthState = { kind: 'off', spacingM: 0 };
  private water = new Map<string, WaterTile | null>();
  private waterZoom = 0;
  private seq = 0;
  private timer = 0;
  private onMove = () => {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.readView(), SETTLE_MS);
  };
  private unsubs: (() => void)[] = [];
  private reach: Reachability | null = null;
  /** What became of the basemap tiles of this map, since the map exists. */
  private basemap: BasemapWatch;
  private gapsDrawn = '';
  private coastTimer = 0;
  private lateTimer = 0;
  private late = false;
  /** Where the boat is, when a position is followed: a tilted chart is judged there. */
  boat: () => { lat: number; lon: number } | null = () => null;

  constructor(
    private ctx: Pick<AppContext, 'store' | 'settings' | 'connectivity'>,
    private map: MapLibreMap,
    /** Look the basemap was loaded with. */
    private view: BasemapView = basemapView(ctx.store.get())
  ) {
    this.seamarks = new SeamarksOverlay(map, SEAMARKS_ANCHOR, () => ctx.settings.dark());
    this.detail = new DetailedSeamarks(map, SEAMARKS_ANCHOR, () => {
      this.detailFailed = true;
      this.sync();
    });
    this.unsubs.push(ctx.store.on(['layer', 'seamarks', 'chartSeamarks', 'seamarksDetail', 'depths'], () => this.sync()));
    // Depth and land tiles that failed without a network are asked for again
    if (ctx.connectivity) {
      const reach = new Reachability(ctx.connectivity);
      this.reach = reach;
      // Without a network the detailed marks give way to the plain ones, which the device keeps
      this.unsubs.push(ctx.connectivity.subscribe((s) => {
        if (s === 'online') this.retry();
        this.sync();
      }), () => reach.dispose());
    }
    this.unsubs.push(
      seamarkFeed.subscribe((source) => {
        if (source !== 'live') this.reach?.suspect();
        this.readMarks();
      })
    );
    map.on('moveend', this.onMove);
    this.basemap = watchBasemapTiles(map as never);
    this.unsubs.push(
      this.basemap.subscribe(() => {
        // A basemap tile that does not come: is it the network? Its return is then heard, and they are asked for again
        if (this.basemap.feed.hasFailures) this.reach?.suspect();
        // A view fills tile by tile: one reading once they settle
        clearTimeout(this.coastTimer);
        this.coastTimer = window.setTimeout(() => this.readBasemap(), SETTLE_MS);
      })
    );
    this.lateTimer = window.setTimeout(() => {
      this.late = true;
      if (this.basemap.feed.empty) this.reach?.suspect();
      this.readBasemap();
    }, BASEMAP_LATE_MS);
    this.sync();
  }

  /** After the basemap style was replaced (`view`: the look it was loaded with) or the graphics context restored. */
  rebuild(view: BasemapView = this.view): void {
    this.view = view;
    this.gapsDrawn = '';
    this.sync();
    this.seamarks.rebuild();
    this.detail.rebuild();
  }

  subscribe(l: (s: DepthState) => void): () => void {
    this.listeners.add(l);
    l(this.state);
    return () => this.listeners.delete(l);
  }

  /** Depth at a place as far as it is loaded; null on land, or where no depth is on screen. */
  depthAt(lat: number, lon: number): number | null {
    if (this.state.kind !== 'ok' && this.state.kind !== 'none') return null;
    if (!this.sounded(lat, lon)) return null;
    return depthStore.depthAt(levelFor(Math.round(this.map.getZoom())), lat, lon);
  }

  dispose(): void {
    this.seq++;
    clearTimeout(this.timer);
    clearTimeout(this.coastTimer);
    clearTimeout(this.lateTimer);
    this.map.off('moveend', this.onMove);
    for (const u of this.unsubs) u();
    this.listeners.clear();
  }

  private lost(): boolean {
    return (this.map.style as unknown) === null;
  }

  private sync(): void {
    // No style while the graphics context is lost: `rebuild` comes back here
    if (this.lost()) return;
    const s = this.ctx.store.get();
    const next = basemapView(s);
    setBasemapView(this.map, this.ctx.settings.dark(), this.view, next);
    this.view = next;
    const detail = seamarksShown(s) && s.seamarksDetail && !this.detailFailed && this.ctx.connectivity?.state !== 'offline';
    this.seamarks.set(seamarksShown(s) && !detail);
    this.detail.set(detail);
    void this.readView();
  }

  private emit(kind: DepthKind, spacingM = 0): void {
    if (this.state.kind === kind && this.state.spacingM === spacingM) return;
    this.state = { ...this.state, kind, spacingM };
    for (const l of this.listeners) l(this.state);
  }

  /** Say where the marks in view come from, and have their files on the device before the network goes. */
  private readMarks(): void {
    if (this.lost()) return;
    const zoom = this.map.getZoom();
    let marks: MarkSource | undefined;
    if (seamarksShown(this.ctx.store.get()) && zoom >= SEAMARKS_MIN_ZOOM) {
      const b = this.map.getBounds();
      const box: Box = { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
      marks = seamarkFeed.stateIn(zoom, box);
      for (const cell of markStore.cellsIn(box)) markStore.load(cell).catch(() => undefined);
    }
    if (this.state.marks === marks) return;
    this.state = { ...this.state, marks };
    for (const l of this.listeners) l(this.state);
  }

  /** Say how the coastline in view falls short of the scale, and paint what has no tile at all. */
  private readBasemap(): void {
    if (this.lost()) return;
    let coast: DepthState['coast'];
    let gaps: FeedTile[] = [];
    const { feed } = this.basemap;
    const source = this.map.getSource(this.basemap.sourceId() ?? '') as { maxzoom?: number } | undefined;
    const maxZoom = source?.maxzoom ?? FULL_DETAIL_ZOOM;
    if (this.late && feed.empty) {
      // The address of the tiles or every tile is still awaited: bare land would be drawn where the sea may be
      coast = 'late';
      if (this.view.chart) gaps = [WHOLE_MAP];
    }
    // Nothing failed and tiles as deep as the service has: nothing to look for, the usual case
    else if (feed.hasFailures || maxZoom < FULL_DETAIL_ZOOM) {
      const b = this.map.getBounds();
      const read = feed.stateIn(this.map.getZoom(), { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() }, maxZoom);
      if (read.state !== 'exact') coast = read.state;
      // Tilted, the boat or the foreground may be far larger than the zoom says: the worse of the two is told
      else if (placesToJudge(this.map, this.boat()).some((p) => feed.stateAt(p.zoom, p, maxZoom) === 'coarse')) coast = 'coarse';
      // Only the chart paints what has no tile: under the weather colours the grey would hide the field
      if (this.view.chart) gaps = read.gaps;
    }
    const drawn = gaps.map((t) => `${t.z}/${t.x}/${t.y}`).join(' ');
    if (drawn !== this.gapsDrawn) {
      const features = gaps.map((t) => {
        const { west, south, east, north } = boxOf(t);
        return { type: 'Feature' as const, properties: {}, geometry: { type: 'Polygon' as const, coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] } };
      });
      const src = this.map.getSource(CHART_UNREAD) as GeoJSONSource | undefined;
      if (src?.setData) {
        src.setData({ type: 'FeatureCollection', features });
        this.gapsDrawn = drawn;
      }
    }
    if (this.state.coast === coast) return;
    this.state = { ...this.state, coast };
    for (const l of this.listeners) l(this.state);
  }

  private retry(): void {
    if (this.lost()) return;
    // Basemap tiles that failed stay failed until they are asked for again; each one that loads clears its own mark
    this.askBasemapAddress();
    const failed = this.basemap.feed.failures();
    const basemap = this.basemap.sourceId();
    if (failed.length && basemap) {
      try {
        this.map.refreshTiles(basemap, failed);
      } catch (e) {
        console.warn('[kornog] basemap tiles not asked again', e);
      }
    }
    for (const id of [CHART_DEPTHS, LAND_VEIL, SEAMARKS_SOURCE]) {
      const src = this.map.getSource(id) as { tiles?: string[]; setTiles?: (t: string[]) => void } | undefined;
      if (src?.tiles) src.setTiles?.(src.tiles);
    }
    void this.readView();
  }

  /** Without the address of its tiles the basemap asks for none, and the library does not ask for it twice. */
  private askBasemapAddress(): void {
    try {
      for (const [id, spec] of Object.entries(this.map.getStyle().sources)) {
        const src = this.map.getSource(id) as { url?: string; tiles?: string[]; setUrl?: (url: string) => void } | undefined;
        if (spec.type === 'vector' && src?.url && !src.tiles) src.setUrl?.(src.url);
      }
    } catch (e) {
      console.warn('[kornog] basemap address not asked again', e);
    }
  }

  private write(soundings: Sounding[]): void {
    const src = this.map.getSource(CHART_SOUNDINGS) as GeoJSONSource | undefined;
    const features = soundings.map((s) => ({ type: 'Feature' as const, properties: { d: s.label }, geometry: { type: 'Point' as const, coordinates: [s.lon, s.lat] } }));
    src?.setData?.({ type: 'FeatureCollection', features });
  }

  /** Load the depths and coast of the view, say what there is, and write the figures. */
  private async readView(): Promise<void> {
    const seq = ++this.seq;
    this.readMarks();
    this.readBasemap();
    if (!this.view.chart || !this.view.depths) {
      this.water.clear();
      return this.emit('off');
    }
    const zoom = this.map.getZoom();
    if (zoom < DEPTH_MIN_ZOOM) return this.emit('far');
    if (zoom >= DEPTH_MAX_ZOOM) return this.emit('close', levelFor(zoom).spacingM);
    const level = levelFor(Math.round(zoom));
    const b = this.map.getBounds();
    const box: Box = { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
    const ids = gridsIn(level, box);
    if (ids.some((id) => depthStore.peek(id) === undefined)) this.emit('loading');
    try {
      await Promise.all([this.readCoast(box, Math.min(13, Math.floor(zoom))), ...ids.map((id) => depthStore.load(id))]);
    } catch (e) {
      if (seq !== this.seq) return;
      console.warn('[kornog] depths unavailable', e);
      this.reach?.suspect();
      return this.emit('error');
    }
    if (seq !== this.seq || this.lost()) return;
    this.emit(ids.some((id) => depthStore.peek(id)) ? 'ok' : 'none', level.spacingM);
    if (zoom < SOUNDINGS_MIN_ZOOM) return;
    const cellPx = (512 * 2 ** zoom * level.span) / 240 / 360;
    // Powers of two, so that figures come and go by whole patches as the scale changes
    const cells = 2 ** Math.max(0, Math.ceil(Math.log2(SOUNDING_GAP / cellPx)));
    this.write(pickSoundings(depthStore, level, box, cells, (lat, lon) => this.sounded(lat, lon)));
  }

  private tileOf(lat: number, lon: number): { x: number; y: number } {
    const n = 2 ** this.waterZoom;
    const s = Math.sin((lat * Math.PI) / 180);
    return { x: ((lon + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
  }

  private async readCoast(box: Box, zoom: number): Promise<void> {
    if (zoom !== this.waterZoom) {
      this.water.clear();
      this.waterZoom = zoom;
    }
    const a = this.tileOf(box.north, box.west);
    const b = this.tileOf(box.south, box.east);
    const wanted = new Map<string, [number, number]>();
    for (let x = Math.floor(a.x); x <= Math.floor(b.x); x++) for (let y = Math.floor(a.y); y <= Math.floor(b.y); y++) wanted.set(`${x}/${y}`, [x, y]);
    for (const key of this.water.keys()) if (!wanted.has(key)) this.water.delete(key);
    const n = 2 ** zoom;
    await Promise.all(
      [...wanted].map(async ([key, [x, y]]) => {
        if (this.water.get(key)) return;
        const tile = await readWater(zoom, ((x % n) + n) % n, y);
        if (zoom === this.waterZoom) this.water.set(key, tile);
      })
    );
  }

  /** undefined when the coast there is not known. */
  /** Water where the grid may be read as a figure: not in a channel narrower than it can resolve. */
  private sounded(lat: number, lon: number): boolean {
    return this.isWater(lat, lon) === true && !inNarrows((a, b) => this.isWater(a, b), lat, lon);
  }

  private isWater(lat: number, lon: number): boolean | undefined {
    const { x, y } = this.tileOf(lat, lon);
    const tile = this.water.get(`${Math.floor(x)}/${Math.floor(y)}`);
    if (!tile) return undefined;
    return insideWater(tile.shapes, (x - Math.floor(x) + tile.dx) / tile.scale, (y - Math.floor(y) + tile.dy) / tile.scale);
  }
}
