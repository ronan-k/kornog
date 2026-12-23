/**
 * One place read from the weather files of the map, without the map: a few small ranges per file.
 *
 * The map reads whole fields, or the part in view (first-view.ts). Here only the cells around the
 * place are wanted: the size of the file, its index at the very end, then a few blocks of 8 KB. The
 * index is taken from the map's own cache when the map has shown that hour.
 */
import { defaultOmProtocolSettings, getProtocolInstance, GridFactory, type BlockCache, type Bounds, type Domain, type WeatherMapLayerFileReader } from '@openmeteo/weather-map-layer';
import { fileSize, OM_BLOCK_BYTES, readRange, type Fetcher } from '../data/early';
import { withTimeout } from '../data/timeout';
import { SmallBlocks, tellSize } from './first-view';

type Ranges = { start: number; end: number }[];
export interface PointValue {
  value: number | null;
  /** Where the wind comes from, degrees; null when the file does not say. */
  direction: number | null;
}

/** The end of a file asked for first: the names of its variables and where each one lies. */
export const POINT_TAIL_BYTES = 16 * 1024;

/** A stalled request must end as a failure, not leave an hour on its way forever. */
const TIMEOUT_MS = 12_000;

/** The cells around a place, or null where the grid does not reach. */
export function cellsAround(domain: Domain, lat: number, lon: number): Ranges | null {
  const grid = GridFactory.create(domain.grid, null);
  const cell = grid.getCellPolygon(lat, lon);
  if (!cell) return null;
  const lons = cell.map(([x]) => x);
  const lats = cell.map(([, y]) => y);
  const [w, e, s, n] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
  const [gw, gs, ge, gn] = grid.getBounds();
  // A grid may count its longitudes from 0 to 360
  const turn = lon < gw ? 360 : 0;
  const [dx, dy] = [e - w, n - s];
  const box: Bounds = [Math.max(gw, w - dx + turn), Math.max(gs, s - dy), Math.min(ge, e + dx + turn), Math.min(gn, n + dy)];
  const ranges = grid.getCoveringRanges(box[1], box[0], box[3], box[2]) as Ranges;
  return ranges.every((r) => r.end > r.start) ? ranges : null;
}

/** Aborts with whichever of the two aborts first (AbortSignal.any is too recent). */
function either(a: AbortSignal | null | undefined, b: AbortSignal): AbortSignal {
  if (!a || b.aborted) return b;
  const ctl = new AbortController();
  for (const s of [a, b]) {
    if (s.aborted) ctl.abort(s.reason);
    s.addEventListener('abort', () => ctl.abort(s.reason), { once: true });
  }
  return ctl.signal;
}

const known = (v: number | undefined): number | null => (v === undefined || !Number.isFinite(v) ? null : v);

export class PointReader {
  private blocks: SmallBlocks;
  private reader: WeatherMapLayerFileReader;
  private fetcher: Fetcher;

  /** `signal` ends every read at once. `held` is the block cache of the map. */
  constructor(fetcher: Fetcher, private signal: AbortSignal, private held?: BlockCache<string | bigint>) {
    this.fetcher = (url, init) => fetcher(url, { ...init, signal: either(init?.signal, withTimeout(signal, TIMEOUT_MS)) });
    this.blocks = new SmallBlocks(this.fetcher);
    // The library exports the type of its reader only
    const Reader = getProtocolInstance(defaultOmProtocolSettings).omFileReader.constructor as new (config: unknown) => WeatherMapLayerFileReader;
    this.reader = new Reader({ ...defaultOmProtocolSettings.fileReaderConfig, useSAB: false, cache: this.blocks });
  }

  /** Values of `variables` at a place in one file. Rejects when the file cannot be read. */
  async read(domainName: string, file: string, variables: readonly string[], lat: number, lon: number): Promise<PointValue[]> {
    const nothing = variables.map(() => ({ value: null, direction: null }));
    const domain = (defaultOmProtocolSettings.domainOptions as Domain[]).find((d) => d.value === domainName);
    const ranges = domain?.grid && cellsAround(domain, lat, lon);
    if (!domain || !ranges) return nothing;
    await this.index(file);
    const grid = GridFactory.create(domain.grid, ranges);
    const [gw] = GridFactory.create(domain.grid, null).getBounds();
    const x = lon < gw ? lon + 360 : lon;
    return Promise.all(
      variables.map(async (variable) => {
        const { values, directions } = await this.reader.readVariable(file, variable, ranges, this.signal, { domain });
        return {
          value: known(values && grid.getLinearInterpolatedValue(values, lat, x)),
          direction: known(directions && grid.getLinearInterpolatedDirection(directions, lat, x))
        };
      })
    );
  }

  private async index(file: string): Promise<void> {
    const size = (await this.fromMap(file)) ?? (await this.fromNetwork(file));
    tellSize(this.reader, file, size);
  }

  /** The index the map holds of this file; undefined when it has none. */
  private async fromMap(file: string): Promise<number | undefined> {
    const { held } = this;
    if (held?.keyKind !== 'string' || held.blockSize() !== OM_BLOCK_BYTES) return undefined;
    const cache = held as BlockCache<string>;
    const key = `${file}/block/0`;
    try {
      const size = await cache.size(key);
      if (size === undefined) return undefined;
      const from = Math.max(0, size - OM_BLOCK_BYTES);
      this.blocks.setTail(file, { size, bytes: await cache.get(key, () => readRange(this.fetcher, file, from, size), size) });
      return size;
    } catch (e) {
      if (this.signal.aborted) throw e;
      return undefined;
    }
  }

  private async fromNetwork(file: string): Promise<number> {
    const size = await fileSize(this.fetcher, file);
    if (size === null) throw new Error(`${file} does not exist`);
    this.blocks.setTail(file, { size, bytes: await readRange(this.fetcher, file, Math.max(0, size - POINT_TAIL_BYTES), size) });
    return size;
  }
}
