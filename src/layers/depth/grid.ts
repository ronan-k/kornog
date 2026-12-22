/**
 * Depths from the EMODnet Digital Bathymetry (DTM 2024, CC BY 4.0), read as numbers rather than as
 * pictures so that the app colours, contours and quotes them itself. The service needs no key and
 * answers browsers (CORS `*`).
 *
 * What these numbers are: one mean depth per cell of 1/16 arc minute (about 115 m), in metres below
 * the lowest astronomical tide, tide not included. A rock between two points does not show. The
 * producer says "do not use for navigation", and so must every screen that shows them.
 */
export interface DepthLevel {
  /** Side of one grid, degrees. */
  span: number;
  minZoom: number;
  /** Distance between two depths, metres (north-south). */
  spacingM: number;
}

/**
 * Map zooms between which depths are shown. From the last one on, one point covers 35 pixels: smooth
 * colours and lines would look like a survey of the harbour entrance, which this is not.
 */
export const DEPTH_MIN_ZOOM = 6;
export const DEPTH_MAX_ZOOM = 14;

const CELLS = 240;
/** The full grid has 960 points per degree; the wider views read one point in 4, then in 16. */
export const DEPTH_LEVELS: DepthLevel[] = [
  { span: 0.25, minZoom: 10, spacingM: 115 },
  { span: 1, minZoom: 8, spacingM: 460 },
  { span: 4, minZoom: 0, spacingM: 1850 }
];

const SERVICE = 'https://ows.emodnet-bathymetry.eu/wcs';
const AXIS = 'http://www.opengis.net/def/axis/OGC/1/';
/** Grids kept: about 230 kB each. */
const KEEP = 32;
const PARALLEL = 4;

export interface GridId {
  level: DepthLevel;
  /** West and south edges, in spans. */
  i: number;
  j: number;
}

export interface DepthGrid {
  width: number;
  height: number;
  /** Metres below the zero, rows from the north; negative above it, NaN where unknown. */
  values: Float32Array;
}

export interface Box {
  west: number;
  south: number;
  east: number;
  north: number;
}

export function levelFor(zoom: number): DepthLevel {
  return DEPTH_LEVELS.find((l) => zoom >= l.minZoom)!;
}

export function gridAt(level: DepthLevel, lat: number, lon: number): GridId {
  return { level, i: Math.floor(lon / level.span), j: Math.floor(lat / level.span) };
}

/** Every grid a box touches, with one cell of margin for the values read between points. */
export function gridsIn(level: DepthLevel, box: Box): GridId[] {
  const m = level.span / CELLS;
  const a = gridAt(level, box.south - m, box.west - m);
  const b = gridAt(level, box.north + m, box.east + m);
  const out: GridId[] = [];
  for (let j = a.j; j <= b.j; j++) for (let i = a.i; i <= b.i; i++) out.push({ level, i, j });
  return out;
}

export function gridUrl({ level, i, j }: GridId): string {
  // A quarter of a cell inside the edges: the service then answers with exactly the cells of this grid
  const inset = level.span / CELLS / 4;
  const from = (n: number) => (n * level.span + inset).toFixed(6);
  const to = (n: number) => ((n + 1) * level.span - inset).toFixed(6);
  const p = new URLSearchParams({ service: 'WCS', version: '2.0.1', request: 'GetCoverage', coverageId: 'emodnet__mean', format: 'image/tiff', 'geotiff:compression': 'Deflate' });
  p.append('subset', `Lat(${from(j)},${to(j)})`);
  p.append('subset', `Long(${from(i)},${to(i)})`);
  if (level !== DEPTH_LEVELS[0]) p.append('scalesize', `${AXIS}i(${CELLS}),${AXIS}j(${CELLS})`);
  return `${SERVICE}?${p.toString()}`;
}

async function inflate(bytes: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  const stream = new Response(bytes).body!.pipeThrough(new DecompressionStream('deflate'));
  return new Response(stream).arrayBuffer();
}

/** The one kind of TIFF this service sends: one band of 32-bit floats, tiled or in strips, deflated or not. */
export async function decodeDepthTiff(buffer: ArrayBuffer): Promise<DepthGrid> {
  const view = new DataView(buffer);
  const order = buffer.byteLength > 8 ? view.getUint16(0) : 0;
  if (order !== 0x4d4d && order !== 0x4949) throw new Error('not a depth grid');
  const le = order === 0x4949;
  const dir = view.getUint32(4, le);
  const tags = new Map<number, number[]>();
  for (let k = 0; k < view.getUint16(dir, le); k++) {
    const at = dir + 2 + k * 12;
    const type = view.getUint16(at + 2, le);
    const count = view.getUint32(at + 4, le);
    if (type !== 3 && type !== 4) continue;
    const size = type === 3 ? 2 : 4;
    const from = size * count <= 4 ? at + 8 : view.getUint32(at + 8, le);
    tags.set(view.getUint16(at, le), Array.from({ length: count }, (_, n) => (type === 3 ? view.getUint16(from + n * 2, le) : view.getUint32(from + n * 4, le))));
  }
  const tag = (id: number) => tags.get(id)?.[0];
  const width = tag(256) ?? 0;
  const height = tag(257) ?? 0;
  if (!width || !height || tag(258) !== 32 || tag(339) !== 3) throw new Error('not a depth grid');
  const tw = tag(322) ?? width;
  const th = tag(323) ?? tag(278) ?? height;
  const offsets = tags.get(324) ?? tags.get(273) ?? [];
  const sizes = tags.get(325) ?? tags.get(279) ?? [];
  const across = Math.ceil(width / tw);
  const values = new Float32Array(width * height).fill(NaN);
  for (const [k, offset] of offsets.entries()) {
    const raw = new Uint8Array(buffer, offset, sizes[k]);
    const data = new DataView(tag(259) === 1 ? raw.slice().buffer : await inflate(raw.slice()));
    const x0 = (k % across) * tw;
    const y0 = Math.floor(k / across) * th;
    for (let y = 0; y < th && y0 + y < height; y++)
      for (let x = 0; x < tw && x0 + x < width; x++) {
        const at = (y * tw + x) * 4;
        if (at + 4 > data.byteLength) continue;
        const v = data.getFloat32(at, le);
        // No real height or depth goes past 12 km: larger numbers are the file's "no value"
        if (Math.abs(v) < 12_000) values[(y0 + y) * width + x0 + x] = -v;
      }
  }
  return { width, height, values };
}

export type Fetcher = (url: string) => Promise<Response>;

const keyOf = (id: GridId) => `${id.level.span}/${id.i}/${id.j}`;

/** Loads grids once, keeps the last ones used, and answers with depths from those in memory. */
export class DepthStore {
  /** null: the service has nothing there. */
  private grids = new Map<string, DepthGrid | null>();
  private pending = new Map<string, Promise<DepthGrid | null>>();
  private running = 0;
  private queue: (() => void)[] = [];

  constructor(private fetcher: Fetcher = (url) => fetch(url)) {}

  put(id: GridId, grid: DepthGrid | null): void {
    const key = keyOf(id);
    this.grids.delete(key);
    this.grids.set(key, grid);
    while (this.grids.size > KEEP) this.grids.delete(this.grids.keys().next().value!);
  }

  /** undefined when the grid is not loaded. */
  peek(id: GridId): DepthGrid | null | undefined {
    return this.grids.get(keyOf(id));
  }

  load(id: GridId): Promise<DepthGrid | null> {
    const key = keyOf(id);
    const held = this.grids.get(key);
    if (held !== undefined) {
      this.put(id, held);
      return Promise.resolve(held);
    }
    const going = this.pending.get(key);
    if (going) return going;
    const p = this.read(id).finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }

  private async read(id: GridId): Promise<DepthGrid | null> {
    if (this.running >= PARALLEL) await new Promise<void>((go) => this.queue.push(go));
    this.running++;
    try {
      const r = await this.fetcher(gridUrl(id));
      // Outside the coverage the service answers 404: that is an answer, not a failure
      if (!r.ok && r.status !== 404) throw new Error(`depths: ${r.status}`);
      const grid = r.ok ? await decodeDepthTiff(await r.arrayBuffer()) : null;
      this.put(id, grid);
      return grid;
    } finally {
      this.running--;
      this.queue.shift()?.();
    }
  }

  /** One cell by its number from the zero meridian and the equator (rows counted northwards). */
  private cell(level: DepthLevel, col: number, row: number): number {
    const i = Math.floor(col / CELLS);
    const j = Math.floor(row / CELLS);
    const g = this.grids.get(`${level.span}/${i}/${j}`);
    if (!g) return NaN;
    const x = Math.min(g.width - 1, Math.floor(((col - i * CELLS) * g.width) / CELLS));
    const y = Math.min(g.height - 1, Math.floor(((CELLS - 1 - (row - j * CELLS)) * g.height) / CELLS));
    return g.values[y * g.width + x];
  }

  /** Depth at a place, weighted between the four points around it; NaN when unknown. */
  depthAt(level: DepthLevel, lat: number, lon: number): number {
    const x = (lon / level.span) * CELLS - 0.5;
    const y = (lat / level.span) * CELLS - 0.5;
    const c = Math.floor(x);
    const r = Math.floor(y);
    const fx = x - c;
    const fy = y - r;
    const sw = this.cell(level, c, r);
    const se = this.cell(level, c + 1, r);
    const nw = this.cell(level, c, r + 1);
    const ne = this.cell(level, c + 1, r + 1);
    const v = (sw * (1 - fx) + se * fx) * (1 - fy) + (nw * (1 - fx) + ne * fx) * fy;
    // Next to a gap, the nearest point alone
    return Number.isNaN(v) ? this.cell(level, Math.floor(x + 0.5), Math.floor(y + 0.5)) : v;
  }

  /** The points inside a box, each at its own place. */
  *pointsIn(level: DepthLevel, box: Box): Generator<{ lat: number; lon: number; depth: number; col: number; row: number }> {
    const step = level.span / CELLS;
    for (let row = Math.ceil(box.south / step - 0.5); (row + 0.5) * step <= box.north; row++)
      for (let col = Math.ceil(box.west / step - 0.5); (col + 0.5) * step <= box.east; col++) yield { lat: (row + 0.5) * step, lon: (col + 0.5) * step, depth: this.cell(level, col, row), col, row };
  }
}
