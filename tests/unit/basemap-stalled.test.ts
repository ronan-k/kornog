import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STYLE = { version: 8, sources: {}, layers: [] };
/** A request the network never answers: it ends only when it is given up. */
const stalled = (_url: string, o?: RequestInit) => new Promise<Response>((_, no) => o?.signal?.addEventListener('abort', () => no(o.signal!.reason)));
const answers = async () => new Response(JSON.stringify(STYLE));

describe('a basemap that does not answer', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is asked for again, and the map opens', async () => {
    const fetch = vi.fn().mockImplementationOnce(stalled).mockImplementation(answers);
    vi.stubGlobal('fetch', fetch);
    const { loadBasemap } = await import('../../src/map/basemap');
    const style = loadBasemap(false);
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await style).version).toBe(8);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('is given up after the second try, so that the page can say so', async () => {
    vi.stubGlobal('fetch', vi.fn(stalled));
    const { loadBasemap } = await import('../../src/map/basemap');
    const failed = vi.fn();
    void loadBasemap(false).catch(failed);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('is not asked for twice when the answer is a refusal', async () => {
    const fetch = vi.fn(async () => new Response('', { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    const { loadBasemap } = await import('../../src/map/basemap');
    await expect(loadBasemap(false)).rejects.toThrow('503');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
