import { describe, expect, it } from 'vitest';
import { BasemapFeed } from '../../src/map/basemap-feed';

/** A view inside tile 10/502/358 (Belle-Île). */
const VIEW = { west: -3.3, east: -3.2, south: 47.3, north: 47.35 };
const T10 = { z: 10, x: 502, y: 358 };
const up = (levels: number) => ({ z: 10 - levels, x: 502 >> levels, y: 358 >> levels });

describe('BasemapFeed', () => {
  it('says nothing of tiles that are loading or loaded', () => {
    const feed = new BasemapFeed();
    expect(feed.stateIn(10.4, VIEW)).toEqual({ state: 'exact', gaps: [] });
    feed.record(T10, 'loaded');
    expect(feed.stateIn(10.4, VIEW).state).toBe('exact');
  });

  it('says nothing while the climb from a failed tile is under way', () => {
    const feed = new BasemapFeed();
    feed.record(T10, 'failed');
    feed.record(up(1), 'failed');
    expect(feed.stateIn(10, VIEW)).toEqual({ state: 'exact', gaps: [] });
  });

  it('takes the parent for the tile, and an ancestor two levels up for a coarse coast', () => {
    const feed = new BasemapFeed();
    feed.record(T10, 'failed');
    feed.record(up(1), 'loaded');
    expect(feed.stateIn(10, VIEW).state).toBe('exact');
    const far = new BasemapFeed();
    for (const l of [0, 1, 2]) far.record(up(l), 'failed');
    far.record(up(3), 'loaded');
    expect(far.stateIn(10, VIEW)).toEqual({ state: 'coarse', gaps: [] });
  });

  it('names the tiles whose whole climb failed', () => {
    const feed = new BasemapFeed();
    for (let l = 0; l <= 10; l++) feed.record(up(l), 'failed');
    expect(feed.stateIn(10, VIEW)).toEqual({ state: 'none', gaps: [T10] });
  });

  it('stops the climb ten levels up, where MapLibre stops', () => {
    const feed = new BasemapFeed();
    const view = { west: -3.21, east: -3.2, south: 47.3, north: 47.305 };
    const col = Math.floor(((-3.205 + 180) / 360) * 2 ** 13);
    const row = Math.floor(((1 - Math.asinh(Math.tan((47.3025 * Math.PI) / 180)) / Math.PI) / 2) * 2 ** 13);
    for (let l = 0; l <= 10; l++) feed.record({ z: 13 - l, x: col >> l, y: row >> l }, 'failed');
    // Zoom 2 and above are never asked for from zoom 13
    expect(feed.stateIn(13, view).state).toBe('none');
  });

  it('calls coarse a region saved two levels short of the scale, not one saved at the scale', () => {
    const feed = new BasemapFeed();
    feed.record(T10, 'loaded');
    expect(feed.stateIn(12.5, VIEW, 10).state).toBe('coarse');
    expect(feed.stateIn(11.5, VIEW, 10).state).toBe('exact');
    // Past the deepest tiles of the service nothing finer exists
    const deep = new BasemapFeed();
    deep.record({ z: 14, x: 8040, y: 5739 }, 'loaded');
    expect(deep.stateIn(17, { west: -3.33, east: -3.3295, south: 47.3, north: 47.3005 }).state).toBe('exact');
  });

  it('forgets a failure when the tile loads, and all of them when they are asked for again', () => {
    const feed = new BasemapFeed();
    for (let l = 0; l <= 10; l++) feed.record(up(l), 'failed');
    expect(feed.hasFailures).toBe(true);
    expect(feed.record(T10, 'loaded')).toBe(true);
    expect(feed.record(T10, 'loaded')).toBe(false);
    expect(feed.stateIn(10, VIEW).state).toBe('exact');
    expect(feed.failures()).toHaveLength(10);
    expect(feed.failures()).toContainEqual(up(10));
    expect(feed.empty).toBe(false);
  });

  it('counts the climb from the zoom of the view, past the deepest tiles', () => {
    // Zoom 16: MapLibre asks for 14 down to 6 and stops
    const view = { west: -3.2005, east: -3.2, south: 47.3, north: 47.3003 };
    const col = Math.floor(((-3.2002 + 180) / 360) * 2 ** 14);
    const row = Math.floor(((1 - Math.asinh(Math.tan((47.30015 * Math.PI) / 180)) / Math.PI) / 2) * 2 ** 14);
    const feed = new BasemapFeed();
    for (let l = 0; l <= 7; l++) feed.record({ z: 14 - l, x: col >> l, y: row >> l }, 'failed');
    expect(feed.stateIn(16.3, view).state).toBe('exact');
    feed.record({ z: 6, x: col >> 8, y: row >> 8 }, 'failed');
    expect(feed.stateIn(16.3, view)).toEqual({ state: 'none', gaps: [{ z: 14, x: col, y: row }] });
    // A region saved to zoom 10 seen at zoom 12: the climb ends at zoom 2
    const pinned = new BasemapFeed();
    for (let l = 0; l <= 7; l++) pinned.record(up(l), 'failed');
    expect(pinned.stateIn(12, VIEW, 10).state).toBe('exact');
    pinned.record(up(8), 'failed');
    expect(pinned.stateIn(12, VIEW, 10).state).toBe('none');
  });

  it('does not call empty a tile whose place is drawn from tiles loaded at a closer zoom', () => {
    const feed = new BasemapFeed();
    for (let l = 0; l <= 10; l++) feed.record(up(l), 'failed');
    feed.record({ z: 12, x: 502 * 4 + 1, y: 358 * 4 + 2 }, 'loaded');
    expect(feed.stateIn(10, VIEW)).toEqual({ state: 'exact', gaps: [] });
    const far = new BasemapFeed();
    for (let l = 0; l <= 10; l++) far.record(up(l), 'failed');
    far.record({ z: 14, x: 502 * 16, y: 358 * 16 }, 'loaded');
    expect(far.stateIn(10, VIEW).state).toBe('none');
  });

  it('keeps the tiles it reads when many others come after', () => {
    const feed = new BasemapFeed();
    for (const l of [0, 1, 2]) feed.record(up(l), 'failed');
    feed.record(up(3), 'loaded');
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < 1000; i++) feed.record({ z: 14, x: i, y: round }, 'loaded');
      for (const l of [0, 1, 2]) feed.record(up(l), 'failed');
      expect(feed.stateIn(10, VIEW).state).toBe('coarse');
    }
  });

  it('covers a view across the antimeridian without running round the world', () => {
    const feed = new BasemapFeed();
    for (const x of [0, 1, 2, 3]) for (const y of [0, 1, 2, 3]) for (const z of [2, 1, 0]) feed.record({ z, x: x >> (2 - z), y: y >> (2 - z) }, 'failed');
    const { gaps } = feed.stateIn(2, { west: 170, east: 190, south: -10, north: 10 });
    expect(gaps.map((t) => t.x).sort()).toEqual([0, 0, 3, 3]);
  });
});
