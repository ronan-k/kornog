/**
 * Which tiles of the basemap loaded and which failed, so that the chart can tell a coast drawn at
 * full detail from one stretched from a far ancestor, and from no map at all.
 */
export interface FeedTile {
  z: number;
  x: number;
  y: number;
}

export interface FeedBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** exact: what the scale asks for, or still loading. coarse: two zoom levels short or more. none: nothing to draw. */
export type CoastState = 'exact' | 'coarse' | 'none';
export type TileOutcome = 'loaded' | 'failed';

/** The deepest tiles the basemap service has. */
export const FULL_DETAIL_ZOOM = 14;
/** How far up MapLibre looks for an ancestor of a tile that failed, counted from the zoom of the view. */
export const CLIMB_LEVELS = 10;
/** How far down it takes loaded tiles to stand in for one that has nothing. */
const CHILD_LEVELS = 3;
/** Zoom levels a coast may be short of the scale before it is called coarse. */
const COARSE_FROM = 2;
/** Tiles remembered; a view and its ancestors need a few dozen. */
const KEEP = 3000;
/** Tiles looked at in one view: more than a screen ever holds. */
const VIEW_TILES = 400;

const key = (z: number, x: number, y: number) => `${z}/${x}/${y}`;

export class BasemapFeed {
  private tiles = new Map<string, TileOutcome>();

  /** True when this changes what was known of the tile. */
  record({ z, x, y }: FeedTile, outcome: TileOutcome): boolean {
    const k = key(z, x, y);
    const changed = this.tiles.get(k) !== outcome;
    this.tiles.delete(k);
    this.tiles.set(k, outcome);
    if (this.tiles.size > KEEP) this.tiles.delete(this.tiles.keys().next().value!);
    return changed;
  }

  get empty(): boolean {
    return this.tiles.size === 0;
  }

  get hasFailures(): boolean {
    for (const outcome of this.tiles.values()) if (outcome === 'failed') return true;
    return false;
  }

  /** The tiles that failed, to ask for them again. */
  failures(): FeedTile[] {
    const failed: FeedTile[] = [];
    for (const [k, outcome] of this.tiles) {
      if (outcome !== 'failed') continue;
      const [z, x, y] = k.split('/').map(Number);
      failed.push({ z, x, y });
    }
    return failed;
  }

  /**
   * The worst coast among the tiles of a view, and the tiles that have nothing to draw.
   * `sourceMaxZoom`: the deepest tiles the source asks for (a saved region stops earlier than the service).
   */
  stateIn(mapZoom: number, box: FeedBox, sourceMaxZoom: number = FULL_DETAIL_ZOOM): { state: CoastState; gaps: FeedTile[] } {
    const wanted = Math.max(0, Math.min(FULL_DETAIL_ZOOM, Math.floor(mapZoom)));
    const z = Math.min(wanted, Math.max(0, Math.floor(sourceMaxZoom)));
    // MapLibre counts its climb from the zoom of the view, even past the deepest tiles
    const top = Math.max(0, Math.floor(mapZoom) - CLIMB_LEVELS);
    const n = 2 ** z;
    // Not the neighbours that only share an edge with the view
    const e = 1e-9;
    const col = (lon: number) => ((lon + 180) / 360) * n;
    const row = (lat: number) => ((1 - Math.asinh(Math.tan((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180)) / Math.PI) / 2) * n;
    const x0 = Math.floor(col(box.west) + e);
    const x1 = Math.min(Math.floor(col(box.east) - e), x0 + n - 1);
    const y0 = Math.max(0, Math.floor(row(box.north) + e));
    const y1 = Math.min(n - 1, Math.floor(row(box.south) - e));
    const gaps: FeedTile[] = [];
    let coarse = false;
    let seen = 0;
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        if (++seen > VIEW_TILES) break;
        const tile = { z, x: ((x % n) + n) % n, y };
        const found = this.drawnFrom(tile, top);
        if (found === null) {
          // Tiles loaded at a closer zoom are drawn in its place
          if (!this.hasLoadedBelow(tile, CHILD_LEVELS)) gaps.push(tile);
        } else if (found !== undefined && wanted - found >= COARSE_FROM) coarse = true;
      }
    }
    return { state: gaps.length ? 'none' : coarse ? 'coarse' : 'exact', gaps };
  }

  /**
   * The coast at one place seen at the scale `zoom`, for a tilted view. The map may never have
   * asked for the tile that scale calls for: what counts is the closest one it does have.
   */
  stateAt(zoom: number, { lat, lon }: { lat: number; lon: number }, sourceMaxZoom: number = FULL_DETAIL_ZOOM): CoastState {
    const wanted = Math.max(0, Math.min(FULL_DETAIL_ZOOM, Math.floor(zoom)));
    const z = Math.min(wanted, Math.max(0, Math.floor(sourceMaxZoom)));
    const n = 2 ** z;
    const sin = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
    let x = ((Math.floor(((lon + 180) / 360) * n) % n) + n) % n;
    let y = Math.min(n - 1, Math.max(0, Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n)));
    if (this.hasLoadedBelow({ z, x, y }, CHILD_LEVELS)) return 'exact';
    for (let p = z; p >= 0; p--, x >>= 1, y >>= 1) {
      if (this.tiles.get(key(p, x, y)) === 'loaded') return wanted - p >= COARSE_FROM ? 'coarse' : 'exact';
    }
    return 'exact';
  }

  /** Zoom of the tile drawn in place of this one; null when the climb ended on nothing; undefined while it is not known. */
  private drawnFrom({ z, x, y }: FeedTile, top: number): number | null | undefined {
    for (let p = z; ; p--, x >>= 1, y >>= 1) {
      const k = key(p, x, y);
      const outcome = this.tiles.get(k);
      if (outcome === 'loaded') {
        // Read, so kept: a tile that stays on screen raises no new event
        this.tiles.delete(k);
        this.tiles.set(k, outcome);
        return p;
      }
      if (outcome === undefined) return undefined;
      if (p <= top) return null;
    }
  }

  private hasLoadedBelow({ z, x, y }: FeedTile, levels: number): boolean {
    if (levels === 0 || z >= FULL_DETAIL_ZOOM) return false;
    for (const dx of [0, 1])
      for (const dy of [0, 1]) {
        const child = { z: z + 1, x: 2 * x + dx, y: 2 * y + dy };
        if (this.tiles.get(key(child.z, child.x, child.y)) === 'loaded' || this.hasLoadedBelow(child, levels - 1)) return true;
      }
    return false;
  }
}
