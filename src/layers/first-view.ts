/**
 * The weather of the part of the map in view, before the rest of the world.
 *
 * A file holds a whole global field cut in tiles of 32 x 32 cells. One hour of wind is about
 * 1.3 MB, of which a phone screen over France uses less than 10 KB. So a new file is read in two
 * steps: the tiles in view, in small requests, drawn at once at full resolution; then the whole
 * field, which replaces them without any visible change and lets the map be moved freely.
 *
 * The map library keys everything it holds by the address of the file, so the part in view goes by
 * an address of its own (`….view3.om`), which this module answers: a field of the full grid, unknown
 * (NaN, drawn as nothing) outside the part read.
 */
import { defaultOmProtocolSettings, getProtocolInstance, GridFactory, type BlockCache, type Bounds, type Data, type Domain, type OmProtocolSettings, type ReadContext, type WeatherMapLayerFileReader } from '@openmeteo/weather-map-layer';
import { fileSize, OM_BLOCK_BYTES, readRange, readTail, type Fetcher, type FileTail } from '../data/early';

type Ranges = { start: number; end: number }[];
type AnyBlockCache = BlockCache<string | bigint>;

/** Small reads: a row of tiles in view is 2 to 5 KB. */
const SMALL_BLOCK = 8 * 1024;
/** Two stretches closer than this are read in one request: a round trip costs more than the bytes. */
const JOIN_BYTES = 32 * 1024;
/** Small blocks kept for the next views of the same file. */
const SMALL_BLOCKS_KEPT = 256;
/** Read around the view too, as a share of its size on each side, for the first small move. */
const MARGIN = 0.25;
/** Above this share of the grid in view, reading the whole field directly is as quick. */
const MAX_SHARE = 0.35;
/** The unknown rest of the grid takes memory too: not for the finest world grids. */
const MAX_CELLS = 10_000_000;
/** Files and views remembered. */
const MAX_FILES = 8;

/** Parts of `om://<file>?<params>`. */
function splitOmUrl(omUrl: string): { file: string; query: string; variable: string } | null {
  const m = /^om:\/\/([^?]+)\?(.*)$/.exec(omUrl);
  const variable = m && new URLSearchParams(m[2]).get('variable');
  return m && variable ? { file: m[1], query: m[2], variable } : null;
}

/** Drops the oldest entries beyond `max`. */
function trim(map: Map<string, unknown>, max: number): void {
  while (map.size > max) map.delete(map.keys().next().value as string);
}

/** The view widened by `margin`, as bounds that do not cross the antimeridian: one, or two halves. */
export function viewParts([west, south, east, north]: Bounds, margin = MARGIN): Bounds[] {
  const dx = (east - west) * margin;
  const dy = (north - south) * margin;
  const s = Math.max(-90, south - dy);
  const n = Math.min(90, north + dy);
  if (east - west + 2 * dx >= 360) return [[-180, s, 180, n]];
  const turn = 360 * Math.floor((west - dx + 180) / 360);
  const w = west - dx - turn;
  const e = east + dx - turn;
  return e <= 180 ? [[w, s, e, n]] : [[w, s, 180, n], [-180, s, e - 360, n]];
}

const cells = (r: Ranges): number => r.reduce((n, { start, end }) => n * Math.max(0, end - start), 1);

/** The cells of `domain` to read for a view, or null when the whole field should be read at once. */
export function rangesInView(domain: Domain, bounds: Bounds, margin = MARGIN): Ranges[] | null {
  const { grid } = domain;
  if (grid.type === 'gaussian' || grid.nx * grid.ny > MAX_CELLS) return null;
  const all = GridFactory.create(grid, null);
  const [gw, gs, ge, gn] = all.getBounds();
  const parts = viewParts(bounds, margin)
    // A grid may count its longitudes from 0 to 360
    .flatMap(([w, s, e, n]): Bounds[] => (ge > 180 ? [[w, s, e, n], [w + 360, s, e + 360, n]] : [[w, s, e, n]]))
    .map(([w, s, e, n]): Bounds => [Math.max(w, gw), Math.max(s, gs), Math.min(e, ge), Math.min(n, gn)])
    .filter(([w, s, e, n]) => w < e && s < n)
    .map(([w, s, e, n]) => all.getCoveringRanges(s, w, n, e) as Ranges)
    .filter((r) => cells(r) > 0);
  const read = parts.reduce((sum, r) => sum + cells(r), 0);
  return read > 0 && read <= MAX_SHARE * grid.nx * grid.ny ? parts : null;
}

/** Values of a few parts of a grid laid on the full grid; the rest is unknown. */
export function onFullGrid(parts: { ranges: Ranges; values: Float32Array }[], nx: number, ny: number, make: (length: number) => Float32Array = (n) => new Float32Array(n)): Float32Array {
  const full = make(nx * ny).fill(NaN);
  for (const { ranges: [y, x], values } of parts) {
    const width = x.end - x.start;
    for (let row = y.start, at = 0; row < y.end; row++, at += width) full.set(values.subarray(at, at + width), row * nx + x.start);
  }
  return full;
}

/**
 * Cache of small blocks: the index of a file comes from its tail, already read; the blocks asked for
 * together and close to each other are read in one request.
 */
export class SmallBlocks implements BlockCache<string> {
  readonly keyKind = 'string';
  private tails = new Map<string, FileTail>();
  private kept = new Map<string, Promise<Uint8Array>>();
  private asked = new Map<string, Map<number, (bytes: Promise<Uint8Array>) => void>>();

  constructor(private fetcher: Fetcher) {}

  blockSize(): number {
    return SMALL_BLOCK;
  }

  setTail(url: string, tail: FileTail): void {
    this.tails.set(url, tail);
    trim(this.tails, MAX_FILES);
  }

  async size(key: string): Promise<number | undefined> {
    return this.tails.get(key.replace(/\/block\/\d+$/, ''))?.size;
  }

  get(key: string): Promise<Uint8Array> {
    const [, url, block] = /^(.*)\/block\/(\d+)$/.exec(key)!;
    const tail = this.tails.get(url);
    if (!tail) return Promise.reject(new Error(`no index for ${url}`));
    const index = Number(block);
    const { from, to } = this.span(tail.size, index);
    const tailStart = tail.size - tail.bytes.length;
    if (from >= tailStart) return Promise.resolve(tail.bytes.subarray(from - tailStart, to - tailStart));
    const held = this.kept.get(key);
    if (held) return held;
    const read = new Promise<Uint8Array>((resolve) => {
      let asked = this.asked.get(url);
      if (!asked) {
        asked = new Map();
        this.asked.set(url, asked);
        // The blocks of one read are all asked for before the next task runs
        setTimeout(() => this.flush(url, tail.size));
      }
      asked.set(index, resolve);
    });
    this.kept.set(key, read);
    trim(this.kept, SMALL_BLOCKS_KEPT);
    // What failed is asked for again next time
    read.catch(() => {
      if (this.kept.get(key) === read) this.kept.delete(key);
    });
    return read;
  }

  async prefetch(key: string): Promise<void> {
    await this.get(key).catch(() => {});
  }

  clear(): void {
    this.kept.clear();
    this.tails.clear();
  }

  private span(size: number, block: number) {
    const to = size - block * SMALL_BLOCK;
    return { from: Math.max(0, to - SMALL_BLOCK), to };
  }

  private flush(url: string, size: number): void {
    const asked = [...(this.asked.get(url) ?? [])].sort(([a], [b]) => a - b);
    this.asked.delete(url);
    const gap = JOIN_BYTES / SMALL_BLOCK;
    for (let i = 0; i < asked.length; ) {
      let last = i;
      while (last + 1 < asked.length && asked[last + 1][0] - asked[last][0] <= gap) last++;
      // Blocks are numbered from the end of the file: the last one starts first
      const { from } = this.span(size, asked[last][0]);
      const { to } = this.span(size, asked[i][0]);
      const bytes = readRange(this.fetcher, url, from, to);
      for (; i <= last; i++) {
        const [index, give] = asked[i];
        const s = this.span(size, index);
        give(bytes.then((b) => b.subarray(s.from - from, s.to - from)));
      }
    }
  }
}

/** The library's own record of a file it reads over HTTP. */
interface KnownFile {
  fileSize: number | null;
  metadataPromise: Promise<void> | null;
}

/**
 * Tell a reader the size of a file already known, which saves it a round trip. This reaches into the
 * library: should its insides change, the reader asks for the size itself, as it always did.
 */
export function tellSize(reader: WeatherMapLayerFileReader, url: string, size: number): void {
  const pool = (reader as unknown as { backendPool?: { backend?: (url: string) => KnownFile } }).backendPool;
  const file = pool?.backend?.(url);
  if (!file || file.fileSize !== null) return;
  file.fileSize = size;
  file.metadataPromise = Promise.resolve();
}

interface View {
  file: string;
  domain: Domain;
  ranges: Ranges[];
  reads: Map<string, Promise<Data>>;
}

export interface FirstViewsDeps {
  settings: OmProtocolSettings;
  /** The block cache of the whole fields: it is given the index of each file read here. */
  blocks: AnyBlockCache;
  fetch: Fetcher;
}

export class FirstViews {
  private views = new Map<string, View>();
  private seq = 0;
  private small: SmallBlocks;
  private reader: WeatherMapLayerFileReader;
  private shared: WeatherMapLayerFileReader;
  private tails = new Map<string, Promise<FileTail | null>>();
  /** Files opened here whose whole field has not been read yet. */
  private partial = new Set<string>();

  constructor(private deps: FirstViewsDeps) {
    this.shared = getProtocolInstance(deps.settings).omFileReader;
    this.small = new SmallBlocks(deps.fetch);
    // The library exports the type of its reader only
    const Reader = this.shared.constructor as new (config: unknown) => WeatherMapLayerFileReader;
    this.reader = new Reader({ ...deps.settings.fileReaderConfig, cache: this.small });
    const whole = this.shared.readVariable.bind(this.shared);
    this.shared.readVariable = (url, variable, ranges, signal, context) => {
      const view = this.views.get(url);
      return view ? this.read(view, variable, context) : whole(url, variable, ranges, signal, context);
    };
  }

  /**
   * Start reading the view of a file before the map exists. `tail` is the end of that file, when it
   * was asked for already.
   */
  prepare(file: string, variable: string, bounds: Bounds, tail?: Promise<FileTail | null>): void {
    const view = this.viewOf(file, bounds)?.view;
    if (!view) return;
    this.partial.add(file);
    if (tail) this.tails.set(file, tail.then((t) => t && this.adopt(file, t)));
    void this.read(view, variable, { domain: view.domain }).catch(() => {});
  }

  /**
   * The om:// address of the part in view of a field, or null when the field should be read whole at
   * once: too much of it is in view, or it is on the device already.
   */
  async open(omUrl: string, bounds: Bounds): Promise<string | null> {
    const parts = splitOmUrl(omUrl);
    if (!parts) return null;
    if (!this.partial.has(parts.file) && (await this.held(parts.file))) return null;
    const found = this.viewOf(parts.file, bounds);
    if (!found) return null;
    this.partial.add(parts.file);
    return `om://${found.url}?${parts.query}`;
  }

  /** Read a whole field into the block cache. */
  async warm(omUrl: string, signal?: AbortSignal): Promise<void> {
    const parts = splitOmUrl(omUrl);
    if (!parts) return;
    await this.shared.prefetchVariable(parts.file, parts.variable, null, signal);
    if (!signal?.aborted) this.partial.delete(parts.file);
  }

  /** Read a whole field that may be shown next. Cut short, it still leaves the view to come first. */
  async ahead(file: string, variable: string, signal: AbortSignal): Promise<void> {
    if (!(await this.held(file))) this.partial.add(file);
    await this.shared.prefetchVariable(file, variable, null, signal);
    if (!signal.aborted) this.partial.delete(file);
  }

  private async held(file: string): Promise<boolean> {
    return (await this.heldSize(file)) !== undefined;
  }

  /** Size of a file whose index is on the device. */
  private async heldSize(file: string): Promise<number | undefined> {
    if (this.deps.blocks.keyKind !== 'string') return undefined;
    return (this.deps.blocks as BlockCache<string>).size(`${file}/block/0`);
  }

  /** A view of the file that covers `bounds`: one already made, or a new one. */
  private viewOf(file: string, bounds: Bounds): { url: string; view: View } | null {
    const name = /\/data_spatial\/([^/]+)\//.exec(file)?.[1];
    const domain = (this.deps.settings.domainOptions as Domain[]).find((d) => d.value === name);
    if (!domain?.grid) return null;
    // The margin is there to be used: only the view itself has to be inside
    const needed = rangesInView(domain, bounds, 0);
    const covers = (view: View) => !!needed?.every((need) => view.ranges.some((have) => need.every((r, i) => have[i].start <= r.start && have[i].end >= r.end)));
    for (const [url, view] of this.views) if (view.file === file && covers(view)) return { url, view };
    const ranges = rangesInView(domain, bounds);
    if (!ranges) return null;
    const url = file.replace(/\.om$/, `.view${++this.seq}.om`);
    const view: View = { file, domain, ranges, reads: new Map() };
    this.views.set(url, view);
    trim(this.views, MAX_FILES);
    return { url, view };
  }

  private read(view: View, variable: string, context?: ReadContext): Promise<Data> {
    const key = `${variable}|${context?.deltaTimeHours ?? ''}`;
    const known = view.reads.get(key);
    if (known) return known;
    const read = this.readNow(view, variable, context);
    view.reads.set(key, read);
    read.catch(() => view.reads.delete(key));
    return read;
  }

  private async readNow({ file, domain, ranges }: View, variable: string, context?: ReadContext): Promise<Data> {
    if (!(await this.index(file))) throw new Error(`${file} has no index`);
    const parts = await Promise.all(ranges.map((r) => this.reader.readVariable(file, variable, r, undefined, context)));
    const { nx, ny } = domain.grid;
    const make = (n: number) => (this.shared.config.useSAB ? new Float32Array(new SharedArrayBuffer(n * 4) as unknown as ArrayBuffer) : new Float32Array(n));
    const lay = (of: 'values' | 'directions') => (parts.every((p) => p[of]) ? onFullGrid(parts.map((p, i) => ({ ranges: ranges[i], values: p[of] as Float32Array })), nx, ny, make) : undefined);
    return { ...parts[0], values: lay('values'), directions: lay('directions') } as Data;
  }

  /** The end of the file, read once and handed to every reader. */
  private index(file: string): Promise<FileTail | null> {
    const tail = (this.tails.get(file) ?? Promise.resolve(null)).then((t) => t ?? this.readIndex(file));
    this.tails.set(file, tail);
    trim(this.tails, MAX_FILES);
    tail.catch(() => this.tails.delete(file));
    return tail;
  }

  private async readIndex(file: string): Promise<FileTail | null> {
    const known = this.deps.blocks.blockSize() === OM_BLOCK_BYTES ? await this.heldSize(file) : undefined;
    if (known !== undefined) {
      const bytes = await (this.deps.blocks as BlockCache<string>).get(`${file}/block/0`, async () => (await readTail(this.deps.fetch, file, known)).bytes, known);
      return this.adopt(file, { size: known, bytes });
    }
    const size = await fileSize(this.deps.fetch, file);
    return size === null ? null : this.adopt(file, await readTail(this.deps.fetch, file, size));
  }

  private adopt(file: string, tail: FileTail): FileTail {
    this.small.setTail(file, tail);
    for (const reader of [this.reader, this.shared]) tellSize(reader, file, tail.size);
    // It is the last block of the whole field too
    if (this.deps.blocks.keyKind === 'string' && this.deps.blocks.blockSize() === OM_BLOCK_BYTES) {
      void Promise.resolve((this.deps.blocks as BlockCache<string>).get(`${file}/block/0`, async () => tail.bytes, tail.size)).catch(() => {});
    }
    return tail;
  }
}

/** What a map of `width` x `height` pixels shows, before that map exists. */
export function boundsOfView(view: { lat: number; lon: number; zoom: number; bearing: number }, width: number, height: number): Bounds {
  const world = 512 * 2 ** view.zoom;
  // Turned, the map may show as far as its diagonal on every side
  const w = view.bearing ? Math.hypot(width, height) : width;
  const h = view.bearing ? Math.hypot(width, height) : height;
  const y = Math.log(Math.tan(Math.PI / 4 + (view.lat * Math.PI) / 360));
  const lat = (dy: number) => ((2 * Math.atan(Math.exp(y + dy)) - Math.PI / 2) * 180) / Math.PI;
  const dLon = (w / 2 / world) * 360;
  const dy = (h / 2 / world) * 2 * Math.PI;
  return [view.lon - dLon, lat(-dy), view.lon + dLon, lat(dy)];
}

let page: FirstViews | null = null;

/** One for the page, like the protocol instance and the block cache it works with. */
export function firstViews(blocks: AnyBlockCache, fetcher: Fetcher = (u, i) => fetch(u, i)): FirstViews {
  page ??= new FirstViews({ settings: { ...defaultOmProtocolSettings, fileReaderConfig: { ...defaultOmProtocolSettings.fileReaderConfig, cache: blocks } }, blocks, fetch: fetcher });
  return page;
}
