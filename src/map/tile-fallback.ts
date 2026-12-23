/**
 * The basemap tiles of a map, watched from the moment the map exists.
 *
 * A tile that fails is replaced on screen by the nearest ancestor that loads, and MapLibre asks for
 * that ancestor the next time it updates its sources. A tile the network refused only raises an
 * error. On a map that redraws all the time (the weather field) the climb goes on by itself. On a
 * still one (the chart, offline, next to a saved region) it stops after one step: the tiles held by
 * the region are never asked for, and the sea keeps the colour of the land. So each failure has the
 * sources looked at again, and what became of every tile is kept for the chart to tell.
 */
import { COAST_SOURCE } from './basemap';
import { BasemapFeed, type FeedTile } from './basemap-feed';

interface WatchedMap {
  on(type: never, listener: never): unknown;
  getSource?(id: string): unknown;
}

/** A tile event of the map, as far as it is read here. */
interface TileEvent {
  sourceId?: string;
  tile?: { state?: string; tileID?: { canonical?: FeedTile } };
}

export interface BasemapWatch {
  feed: BasemapFeed;
  /** The source the land and the water are drawn from, once one of its tiles was seen. */
  sourceId(): string | undefined;
  /** Called when what is known of a tile changes. */
  subscribe(listener: () => void): () => void;
}

const watches = new WeakMap<object, BasemapWatch>();

/** Watch the basemap tiles of a map and keep its climbs going; the same watch for the same map. */
export function watchBasemapTiles(map: WatchedMap): BasemapWatch {
  const known = watches.get(map);
  if (known) return known;
  const feed = new BasemapFeed();
  const listeners = new Set<() => void>();
  let sourceId: string | undefined;
  const onTile = (event: TileEvent | null) => {
    const id = event?.sourceId;
    if (!event?.tile || id === undefined || id === COAST_SOURCE) return;
    if (id !== sourceId) {
      if ((map.getSource?.(id) as { type?: string } | undefined)?.type !== 'vector') return;
      sourceId = id;
    }
    const failed = event.tile.state === 'errored';
    if (failed) {
      // The only way to have the sources looked at again without moving the camera
      const update = (map as { _update?: () => unknown })._update;
      if (typeof update === 'function') update.call(map);
    }
    const tile = event.tile.tileID?.canonical;
    if (!tile || (!failed && event.tile.state !== 'loaded')) return;
    if (feed.record(tile, failed ? 'failed' : 'loaded')) for (const l of listeners) l();
  };
  map.on('error' as never, onTile as never);
  map.on('sourcedata' as never, onTile as never);
  const watch: BasemapWatch = {
    feed,
    sourceId: () => sourceId,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    }
  };
  watches.set(map, watch);
  return watch;
}
