import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ setUrl: vi.fn<(url: string, signal?: AbortSignal) => Promise<void>>() }));

vi.mock('@openmeteo/weather-map-layer/gpu', () => ({
  WeatherGpuLayer: class {
    map: { triggerRepaint(): void } | undefined;
    setUrl = h.setUrl;
    onAdd(map: { triggerRepaint(): void }) {
      this.map = map;
    }
    onRemove() {}
    /** The library asks for the next picture at the end of each one. */
    render() {
      this.map!.triggerRepaint();
    }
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
  return { addLayer: vi.fn(), removeLayer: vi.fn(), getLayer: vi.fn(() => undefined), getSource: vi.fn(), triggerRepaint: vi.fn(), getContainer: () => document.body, isMoving: vi.fn(() => false) };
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

describe('WeatherLayer: the part in view first', () => {
  beforeEach(() => {
    h.setUrl.mockReset();
    h.setUrl.mockResolvedValue(undefined);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
  });
  afterEach(() => void vi.unstubAllGlobals());

  function withView(open: (url: string) => Promise<string | null>) {
    let warmed!: () => void;
    const warm = vi.fn(() => new Promise<void>((r) => (warmed = r)));
    const layer = new WeatherLayer(fakeMap() as never, { id: 't', drawRaster: true, settings: {} as never, firstView: { open, warm } });
    return { layer, warm, warmed: () => warmed() };
  }
  const urls = () => h.setUrl.mock.calls.map(([u]) => u);
  const settle = () => new Promise((r) => setTimeout(r));

  it('shows the view, says so, and swaps in the whole field once it is read', async () => {
    const { layer, warmed } = withView(async (u) => `${u}#view`);
    const onView = vi.fn();
    const load = layer.show('om://a', false, onView);
    await settle();
    expect(urls()).toEqual(['om://a#view']);
    expect(onView).toHaveBeenCalledTimes(1);
    // The value picker reads what is on screen
    expect(layer.currentUrl).toBe('om://a#view');
    warmed();
    await load;
    expect(urls()).toEqual(['om://a#view', 'om://a']);
    expect(layer.currentUrl).toBe('om://a');
  });

  it('follows the map while the rest is being read, and no longer', async () => {
    let view = 1;
    const { layer, warmed } = withView(async (u) => `${u}#${view}`);
    const load = layer.show('om://a', false, () => undefined);
    await settle();
    await layer.viewMoved();
    expect(urls()).toEqual(['om://a#1']);
    view = 2;
    await layer.viewMoved();
    expect(urls()).toEqual(['om://a#1', 'om://a#2']);
    warmed();
    await load;
    view = 3;
    await layer.viewMoved();
    expect(urls()).toEqual(['om://a#1', 'om://a#2', 'om://a']);
  });

  it('reads the whole field at once when there is no view to show, or when it cannot be read', async () => {
    const onView = vi.fn();
    await withView(async () => null).layer.show('om://a', false, onView);
    await withView(() => Promise.reject(new Error('cut'))).layer.show('om://b', false, onView);
    expect(urls()).toEqual(['om://a', 'om://b']);
    expect(onView).not.toHaveBeenCalled();
  });

  it('a newer hour stops the older one before its whole field', async () => {
    const { layer, warmed } = withView(async (u) => `${u}#view`);
    void layer.show('om://a', false, () => undefined).catch(() => undefined);
    await settle();
    void layer.show('om://b', false, () => undefined);
    warmed();
    await settle();
    expect(urls()).toEqual(['om://a#view', 'om://b#view']);
  });
});

describe('WeatherLayer at rest', () => {
  type Gpu = { onAdd(map: unknown, gl: unknown): void; render(gl: unknown, options: unknown): void; map: { triggerRepaint(): void } };
  const SLOW = { count: 10, sizePx: 1, color: [1, 1, 1] as [number, number, number] };
  function drawn() {
    vi.useFakeTimers();
    const { map, layer } = make();
    const gpu = (map.addLayer.mock.calls[0] as unknown as [Gpu])[0];
    gpu.onAdd(map, {});
    return { map, layer, gpu };
  }
  afterEach(() => void vi.useRealTimers());

  it('slow particles wait before they ask the map for another picture', () => {
    const { map, layer, gpu } = drawn();
    layer.setParticles(SLOW);
    gpu.render({}, {});
    expect(map.triggerRepaint).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30);
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1);
  });

  it('rain, a fade without particles and a new field do not wait', () => {
    const { map, layer, gpu } = drawn();
    gpu.render({}, {});
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1);
    layer.setParticles({ ...SLOW, mode: 'rain' });
    gpu.render({}, {});
    expect(map.triggerRepaint).toHaveBeenCalledTimes(2);
    layer.setParticles(SLOW);
    gpu.map.triggerRepaint();
    expect(map.triggerRepaint).toHaveBeenCalledTimes(3);
  });

  it('nothing waits while the map moves', () => {
    const { map, layer, gpu } = drawn();
    layer.setParticles(SLOW);
    map.isMoving.mockReturnValue(true);
    gpu.render({}, {});
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1);
  });

  it('a cleared layer that never held anything is left alone; one that did is emptied', async () => {
    h.setUrl.mockResolvedValue(undefined);
    const { map, layer } = make();
    layer.clear();
    expect(map.removeLayer).not.toHaveBeenCalled();
    await layer.show('om://a');
    layer.clear();
    layer.clear();
    expect(map.removeLayer).toHaveBeenCalledTimes(1);
  });
});
