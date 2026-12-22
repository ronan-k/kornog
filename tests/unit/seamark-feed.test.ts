import { describe, expect, it, vi } from 'vitest';
import { SeamarkFeed } from '../../src/layers/marks/feed';
import { boxOf } from '../../src/layers/chart-tiles';
import { Connectivity } from '../../src/offline/connectivity';
import { Reachability } from '../../src/offline/reachability';

describe('where the marks on screen come from', () => {
  const near = { z: 12, x: 1995, y: 1421 };
  const view = boxOf(near);
  const zoom = 11;

  it('is the worst of the tiles in view, at the scale in view', () => {
    const feed = new SeamarkFeed();
    expect(feed.stateIn(zoom, view)).toBe('live');
    feed.record(near, 'saved');
    expect(feed.stateIn(zoom, view)).toBe('saved');
    feed.record({ ...near, x: near.x + 40 }, 'missing');
    feed.record({ z: 9, x: 249, y: 177 }, 'missing');
    expect(feed.stateIn(zoom, view)).toBe('saved');
    feed.record(near, 'missing');
    expect(feed.stateIn(zoom, view)).toBe('missing');
    feed.record(near, 'live');
    expect(feed.stateIn(zoom, view)).toBe('live');
  });

  it('is told when it changes', () => {
    const feed = new SeamarkFeed();
    const heard = vi.fn();
    feed.subscribe(heard);
    feed.record(near, 'saved');
    feed.record(near, 'saved');
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('a map that gets nothing', () => {
  const events = { addEventListener: () => undefined };
  const setup = (answers: boolean[]) => {
    vi.useFakeTimers();
    const connectivity = new Connectivity({ onLine: true }, events);
    const probe = vi.fn(async () => {
      if (!(answers.shift() ?? true)) throw new TypeError('no network');
    });
    return { connectivity, probe, reach: new Reachability(connectivity, probe) };
  };

  it('says offline once the app’s own site does not answer either, and online when it does again', async () => {
    const { connectivity, probe, reach } = setup([false, false, true]);
    reach.suspect();
    reach.suspect();
    await vi.advanceTimersByTimeAsync(0);
    expect(connectivity.state).toBe('offline');
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(connectivity.state).toBe('online');
    // Then it asks nothing more
    await vi.advanceTimersByTimeAsync(300_000);
    expect(probe).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('stays online when only the service of the tiles is down', async () => {
    const { connectivity, probe, reach } = setup([true, true, true]);
    reach.suspect();
    await vi.advanceTimersByTimeAsync(100);
    reach.suspect();
    await vi.advanceTimersByTimeAsync(100);
    expect(connectivity.state).toBe('online');
    // Many tiles fail together: the site is not asked for each
    expect(probe).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
