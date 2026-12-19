import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ setUrl: vi.fn<(url: string, signal?: AbortSignal) => Promise<void>>() }));

vi.mock('@openmeteo/weather-map-layer/gpu', () => ({
  WeatherGpuLayer: class {
    setUrl = h.setUrl;
    setFadeMs() {}
    setOpacity() {}
    setSettings() {}
    setParticles() {}
    setArrows() {}
    setContours() {}
  }
}));

import { WeatherLayer } from '../../src/layers/weather-layer';

function fakeMap() {
  return { addLayer: vi.fn(), removeLayer: vi.fn(), getLayer: vi.fn(() => undefined), getSource: vi.fn(), triggerRepaint: vi.fn() };
}

function make() {
  const map = fakeMap();
  const layer = new WeatherLayer(map as never, { id: 't', drawRaster: true, settings: {} as never });
  return { map, layer };
}

describe('WeatherLayer.show', () => {
  beforeEach(() => {
    h.setUrl.mockReset();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16) as unknown as number);
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('a same-URL show while loading waits for the same load', async () => {
    let done!: () => void;
    h.setUrl.mockReturnValue(new Promise<void>((r) => (done = r)));
    const { layer } = make();
    const first = layer.show('om://a');
    let second = false;
    void layer.show('om://a').then(() => (second = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(second).toBe(false);
    done();
    await first;
    await Promise.resolve();
    expect(second).toBe(true);
    expect(h.setUrl).toHaveBeenCalledTimes(1);
  });

  it('a forced show of the shown URL reloads it without clearing the layer (the old field stays visible)', async () => {
    h.setUrl.mockResolvedValue(undefined);
    const { layer, map } = make();
    await layer.show('om://a');
    await layer.show('om://a');
    expect(h.setUrl).toHaveBeenCalledTimes(1);
    await layer.show('om://a', true);
    expect(h.setUrl).toHaveBeenCalledTimes(2);
    expect(map.removeLayer).not.toHaveBeenCalled();
  });

  it('a failed load is retried by the next show of the same URL', async () => {
    h.setUrl.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(undefined);
    const { layer } = make();
    await expect(layer.show('om://a')).rejects.toThrow('network');
    expect(layer.currentUrl).toBeNull();
    await layer.show('om://a');
    expect(h.setUrl).toHaveBeenCalledTimes(2);
  });

  it('a same-URL show during a failing load rejects too', async () => {
    let fail!: (e: Error) => void;
    h.setUrl.mockReturnValue(new Promise<void>((_, rej) => (fail = rej)));
    const { layer } = make();
    const first = layer.show('om://a').catch((e: Error) => e.message);
    const second = layer.show('om://a').catch((e: Error) => e.message);
    fail(new Error('boom'));
    expect(await first).toBe('boom');
    expect(await second).toBe('boom');
  });
});

describe('WeatherLayer repaint nudge', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.setUrl.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16) as unknown as number);
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('repeated shows share one chain that stops after the window', async () => {
    const { layer, map } = make();
    await layer.show('om://a');
    await layer.show('om://b');
    await layer.show('om://c');
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(vi.getTimerCount()).toBe(0);
    const frames = map.triggerRepaint.mock.calls.length;
    expect(frames).toBeLessThan(140);
    await vi.advanceTimersByTimeAsync(1000);
    expect(map.triggerRepaint.mock.calls.length).toBe(frames);
  });

  it('clear and remove cancel the chain', async () => {
    const { layer } = make();
    await layer.show('om://a');
    expect(vi.getTimerCount()).toBe(1);
    layer.clear();
    expect(vi.getTimerCount()).toBe(0);
    await layer.show('om://b');
    layer.remove();
    expect(vi.getTimerCount()).toBe(0);
  });
});
