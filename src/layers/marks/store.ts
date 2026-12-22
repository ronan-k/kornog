/** The files of marks, read when a view or a route needs them. The service worker keeps each one read. */
import index from './index.json';
import { readMarks, type Mark } from './marks';

export interface MarkBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

interface MarkIndex {
  /** Day of the OpenStreetMap data. */
  date: string;
  /** What was extracted: [south, west, north, east]. Outside, nothing is known. */
  areas: number[][];
  /** Files there are; inside the areas, no file means no mark. */
  cells: string[];
}

export interface MarkStoreDeps {
  index?: MarkIndex;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  url?: (cell: string) => string;
}

const TIMEOUT_MS = 10_000;

/** Dated, so that a stored file is never mistaken for a newer one. */
const fileUrl = (cell: string, date: string) => new URL(`seamarks/${cell}.json?d=${date}`, document.baseURI).href;

export class MarkStore {
  private index: MarkIndex;
  private cells: Set<string>;
  private held = new Map<string, Promise<Mark[]>>();

  constructor(private deps: MarkStoreDeps = {}) {
    this.index = deps.index ?? index;
    this.cells = new Set(this.index.cells);
  }

  get date(): string {
    return this.index.date;
  }

  /** The files a box touches. */
  cellsIn({ west, south, east, north }: MarkBox): string[] {
    const out: string[] = [];
    for (let lat = Math.floor(south); lat <= Math.floor(north); lat++)
      for (let lon = Math.floor(west); lon <= Math.floor(east); lon++) if (this.cells.has(`${lat}_${lon}`)) out.push(`${lat}_${lon}`);
    return out;
  }

  urlsIn(box: MarkBox): string[] {
    return this.cellsIn(box).map((c) => this.url(c));
  }

  /** Whether the whole box was extracted. */
  covers(box: MarkBox): boolean {
    // Cut along the edges of the areas, each piece is inside one of them or outside all
    const cuts = (from: number, to: number, edges: number[]) => [from, ...edges.filter((e) => e > from && e < to).sort((a, b) => a - b), to];
    const lats = cuts(box.south, box.north, this.index.areas.flatMap(([s, , n]) => [s, n]));
    const lons = cuts(box.west, box.east, this.index.areas.flatMap(([, w, , e]) => [w, e]));
    const middles = (v: number[]) => v.slice(1).map((x, i) => (x + v[i]) / 2);
    return middles(lats).every((lat) => middles(lons).every((lon) => this.index.areas.some(([s, w, n, e]) => lat >= s && lat <= n && lon >= w && lon <= e)));
  }

  load(cell: string): Promise<Mark[]> {
    let read = this.held.get(cell);
    if (!read) {
      read = this.read(cell);
      this.held.set(cell, read);
      read.catch(() => this.held.delete(cell));
    }
    return read;
  }

  private url(cell: string): string {
    return this.deps.url?.(cell) ?? fileUrl(cell, this.index.date);
  }

  private async read(cell: string): Promise<Mark[]> {
    const get = this.deps.fetch ?? ((u: string, i?: RequestInit) => fetch(u, i));
    const r = await get(this.url(cell), { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) throw new Error(`marks: ${r.status}`);
    return readMarks(await r.json());
  }
}

/** One for the page: the map, the downloads and the route read the same files. */
export const markStore = new MarkStore();
