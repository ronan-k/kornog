import { describe, expect, it, vi } from 'vitest';
import { TabLoader } from '../../src/panels/charts';

const ctx = { loading: { begin: vi.fn(), end: vi.fn(), fail: vi.fn() } } as never;
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('TabLoader suspend', () => {
  it('drops the drawn charts when left and redraws from loaded data when shown again, without a new request', async () => {
    const fetch = vi.fn(async () => ({ data: { n: 1 }, stale: false, fetchedAt: 0 }));
    const draw = vi.fn((_d: unknown, body: HTMLElement) => void body.append(document.createElement('canvas')));
    const loader = new TabLoader<{ n: number }>(ctx, { fetch, draw });
    await loader.load();
    expect(loader.el.querySelectorAll('canvas')).toHaveLength(1);
    loader.suspend();
    expect(loader.el.querySelectorAll('canvas')).toHaveLength(0);
    loader.render();
    await tick();
    expect(loader.el.querySelectorAll('canvas')).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it('does not draw a load that lands while the tab is left', async () => {
    let done!: (v: { data: { n: number }; stale: boolean; fetchedAt: number }) => void;
    const fetch = () => new Promise<{ data: { n: number }; stale: boolean; fetchedAt: number }>((r) => (done = r));
    const draw = vi.fn();
    const loader = new TabLoader<{ n: number }>(ctx, { fetch, draw });
    const p = loader.load();
    loader.suspend();
    done({ data: { n: 1 }, stale: false, fetchedAt: 0 });
    await p;
    expect(draw).not.toHaveBeenCalled();
    loader.render();
    await tick();
    expect(draw).toHaveBeenCalledTimes(1);
  });
});
