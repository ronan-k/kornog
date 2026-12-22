import { afterEach, describe, expect, it, vi } from 'vitest';
import { recoverContext } from '../../src/map/context-recovery';

function fakeMap() {
  const on = new Map<string, Set<() => void>>();
  const add = (e: string, f: () => void) => (on.get(e) ?? on.set(e, new Set()).get(e)!).add(f);
  return {
    on: add,
    off: (e: string, f: () => void) => on.get(e)?.delete(f),
    once: (e: string, f: () => void) => {
      const g = () => (on.get(e)?.delete(g), f());
      add(e, g);
    },
    fire: (e: string) => [...(on.get(e) ?? [])].forEach((f) => f())
  };
}
const flush = () => new Promise((r) => queueMicrotask(() => queueMicrotask(() => r(null))));
afterEach(() => vi.useRealTimers());

describe('recoverContext', () => {
  it('rebuilds once the context and the style are both back, whichever comes first', async () => {
    for (const order of [['style.load', 'webglcontextrestored'], ['webglcontextrestored', 'style.load']]) {
      const map = fakeMap();
      const rebuild = vi.fn();
      recoverContext(map as never, rebuild);
      map.fire('webglcontextlost');
      map.fire(order[0]);
      await flush();
      expect(rebuild).not.toHaveBeenCalled();
      map.fire(order[1]);
      await flush();
      expect(rebuild).toHaveBeenCalledTimes(1);
    }
  });

  it('a theme change alone does not rebuild', async () => {
    const map = fakeMap();
    const rebuild = vi.fn();
    recoverContext(map as never, rebuild);
    map.fire('style.load');
    await flush();
    expect(rebuild).not.toHaveBeenCalled();
  });

  it('says so when the context never comes back, and not when it does', async () => {
    vi.useFakeTimers();
    const map = fakeMap();
    const stuck = vi.fn();
    recoverContext(map as never, vi.fn(), stuck);
    map.fire('webglcontextlost');
    map.fire('webglcontextrestored');
    vi.advanceTimersByTime(20_000);
    expect(stuck).not.toHaveBeenCalled();
    map.fire('webglcontextlost');
    vi.advanceTimersByTime(20_000);
    expect(stuck).toHaveBeenCalledTimes(1);
  });

  it('stops after disposal', async () => {
    const map = fakeMap();
    const rebuild = vi.fn();
    recoverContext(map as never, rebuild)();
    map.fire('webglcontextlost');
    map.fire('webglcontextrestored');
    map.fire('style.load');
    await flush();
    expect(rebuild).not.toHaveBeenCalled();
  });
});
