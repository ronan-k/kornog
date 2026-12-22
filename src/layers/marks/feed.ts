/** Where the marks of each tile came from, so that the chart can say when they are not the live ones. */
import type { MarkBox } from './store';

/** live: OpenSeaMap. saved: drawn from the files on the device. missing: neither. */
export type MarkSource = 'live' | 'saved' | 'missing';

interface TileAddress {
  z: number;
  x: number;
  y: number;
}

const WORST: MarkSource[] = ['missing', 'saved', 'live'];
/** The deepest tiles of OpenSeaMap. */
const MAX_TILE_ZOOM = 18;
/** Tiles remembered; a view needs about thirty. */
const KEEP = 600;

export class SeamarkFeed {
  private tiles = new Map<string, MarkSource>();
  private listeners = new Set<(source: MarkSource) => void>();

  record({ z, x, y }: TileAddress, source: MarkSource): void {
    const key = `${z}/${x}/${y}`;
    const changed = (this.tiles.get(key) ?? 'live') !== source;
    this.tiles.delete(key);
    this.tiles.set(key, source);
    if (this.tiles.size > KEEP) this.tiles.delete(this.tiles.keys().next().value!);
    if (changed) for (const l of this.listeners) l(source);
  }

  /** The worst source among the tiles of a view. */
  stateIn(mapZoom: number, box: MarkBox): MarkSource {
    // Tiles of 256 pixels: one zoom deeper than the map's own scale
    const z = Math.min(MAX_TILE_ZOOM, Math.round(mapZoom + 1));
    const n = 2 ** z;
    // Not the neighbours that only share an edge with the view
    const e = 1e-6;
    const col = (lon: number) => ((lon + 180) / 360) * n;
    const row = (lat: number) => ((1 - Math.asinh(Math.tan((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180)) / Math.PI) / 2) * n;
    const seen = new Set<MarkSource>();
    for (let x = Math.floor(col(box.west) + e); x <= Math.floor(col(box.east) - e); x++)
      for (let y = Math.floor(row(box.north) + e); y <= Math.floor(row(box.south) - e); y++) seen.add(this.tiles.get(`${z}/${((x % n) + n) % n}/${y}`) ?? 'live');
    return WORST.find((s) => seen.has(s)) ?? 'live';
  }

  subscribe(l: (source: MarkSource) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

/** One for the page, filled by the tile painter. */
export const seamarkFeed = new SeamarkFeed();
