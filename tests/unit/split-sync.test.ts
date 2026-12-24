import { beforeEach, describe, expect, it, vi } from 'vitest';

type Status = { kind: string; reason?: string; model?: { resolution: string } };

const { maps, controllers, pending, FakeMap, FakeController } = vi.hoisted(() => {
  const maps: FakeMap[] = [];
  const controllers: FakeController[] = [];
  const pending = { resolvers: [] as Array<() => void>, late: null as Promise<void> | null };

  class FakeMap {
    removed = false;
    handlers = new Map<string, Array<() => void>>();
    constructor(public opts: unknown) {
      maps.push(this);
    }
    once(ev: string, fn: () => void) {
      this.handlers.set(ev, [...(this.handlers.get(ev) ?? []), fn]);
    }
    fire(ev: string) {
      for (const fn of this.handlers.get(ev) ?? []) fn();
    }
    on() {}
    off() {}
    getCenter() {
      return { lng: 0, lat: 0 };
    }
    getZoom() {
      return 3;
    }
    getBearing() {
      return 0;
    }
    getCanvas() {
      return { getContext: () => null };
    }
    getPitch() {
      return 0;
    }
    resize() {}
    setStyle = vi.fn();
    setProjection() {}
    remove() {
      this.removed = true;
      this.fire('remove');
    }
  }

  class FakeController {
    disposed = false;
    retry = vi.fn();
    rebuild = vi.fn();
    listener?: (s: Status) => void;
    constructor() {
      controllers.push(this);
    }
    subscribe(fn: (s: Status) => void) {
      this.listener = fn;
    }
    dispose() {
      this.disposed = true;
    }
  }

    return { maps, controllers, pending, FakeMap, FakeController };
});
type FakeMap = InstanceType<typeof FakeMap>;

vi.mock('maplibre-gl', () => ({ Map: FakeMap }));
vi.mock('../../src/layers/controller', () => ({ WeatherController: FakeController }));
vi.mock('../../src/ui/model-picker', () => ({
  ModelPicker: class {
    chip = document.createElement('div');
    dialog = document.createElement('div');
    setController() {}
  }
}));
vi.mock('../../src/layers/chart-overlays', () => ({
  ChartOverlays: class {
    rebuild() {}
    dispose() {}
  }
}));
vi.mock('../../src/map/basemap', () => ({
  WEATHER_ANCHOR: 'anchor',
  setPoleFade: () => undefined,
  loadBasemap: async () => ({ version: 8, sources: {}, layers: [], metadata: 'real' }),
  openBasemap: () => new Promise((res) => pending.resolvers.push(() => res({ style: { version: 8, sources: {}, layers: [] }, late: pending.late })))
}));

import { SplitView } from '../../src/map/split';

function makeCtx() {
  let split: unknown = { model: 'x' };
  let cb: () => void = () => undefined;
  const ctx = {
    map: new FakeMap({}),
    store: {
      get: () => ({ split, layer: 'wind', projection: 'mercator', models: {} }),
      on: (_k: string[], fn: () => void) => (cb = fn),
      update: (p: { split: unknown }) => {
        split = p.split;
        cb();
      }
    },
    settings: { dark: () => false },
    loading: { begin: vi.fn(), end: vi.fn(), fail: vi.fn() }
  };
  maps.length = 0;
  return { ctx, setSplit: (v: unknown) => ((split = v), cb()) };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
/** Resolve the oldest pending basemap load, then let the continuation run. */
async function finishBasemap(i = 0) {
  pending.resolvers[i]();
  await tick();
}

beforeEach(() => {
  maps.length = 0;
  controllers.length = 0;
  pending.resolvers = [];
  pending.late = null;
  document.body.innerHTML = '';
});

describe('SplitView sync across the basemap load', () => {
  it('a second sync during the load leaves exactly one live map B', async () => {
    const { ctx, setSplit } = makeCtx();
    const split = new SplitView(ctx as never, document.createElement('div'), {} as never);
    split.el.append(Object.assign(document.createElement('div'), { className: 'split__map' }));
    await tick();
    setSplit({ model: 'x' }); // second sync while the first style is still loading
    await tick();
    expect(pending.resolvers.length).toBe(2);
    await finishBasemap(0);
    await finishBasemap(1);
    const created = maps.filter((m) => m !== ctx.map);
    for (const m of created) m.fire('style.load');
    await tick();
    expect(created.filter((m) => !m.removed)).toHaveLength(1);
    expect(controllers).toHaveLength(1);
  });

  it('closing during the style load creates no map and no controller', async () => {
    const { ctx, setSplit } = makeCtx();
    new SplitView(ctx as never, document.createElement('div'), {} as never).el.append(Object.assign(document.createElement('div'), { className: 'split__map' }));
    await tick();
    setSplit(null);
    await finishBasemap(0);
    expect(maps.filter((m) => m !== ctx.map)).toHaveLength(0);
    expect(controllers).toHaveLength(0);
  });

  it('closing during the map load removes that map and builds no controller', async () => {
    const { ctx, setSplit } = makeCtx();
    new SplitView(ctx as never, document.createElement('div'), {} as never).el.append(Object.assign(document.createElement('div'), { className: 'split__map' }));
    await tick();
    await finishBasemap(0);
    const mapB = maps.find((m) => m !== ctx.map)!;
    setSplit(null);
    mapB.fire('style.load');
    await tick();
    expect(mapB.removed).toBe(true);
    expect(controllers).toHaveLength(0);
  });

  it('can be reopened after a close that happened mid-load', async () => {
    const { ctx, setSplit } = makeCtx();
    new SplitView(ctx as never, document.createElement('div'), {} as never).el.append(Object.assign(document.createElement('div'), { className: 'split__map' }));
    await tick();
    setSplit(null);
    setSplit({ model: 'x' });
    await finishBasemap(0);
    await finishBasemap(1);
    for (const m of maps.filter((x) => x !== ctx.map)) m.fire('style.load');
    await tick();
    expect(controllers).toHaveLength(1);
    expect(maps.filter((m) => m !== ctx.map && !m.removed)).toHaveLength(1);
  });
});

describe('SplitView status label', () => {
  async function open() {
    const { ctx } = makeCtx();
    const view = new SplitView(ctx as never, document.createElement('div'), {} as never);
    view.el.append(Object.assign(document.createElement('div'), { className: 'split__map' }));
    await tick();
    await finishBasemap(0);
    maps.find((m) => m !== ctx.map)!.fire('style.load');
    await tick();
    return { view, controller: controllers[0] };
  }

  it('shows the reason and a retry button when side B fails', async () => {
    const { view, controller } = await open();
    controller.listener!({ kind: 'error', reason: 'Le téléchargement des données a échoué.' });
    expect(view.el.querySelector('.split__status')!.textContent).toBe('Le téléchargement des données a échoué.');
    const retry = view.el.querySelector('button.btn--small') as HTMLButtonElement;
    expect(retry.hidden).toBe(false);
    retry.click();
    expect(controller.retry).toHaveBeenCalledTimes(1);
  });

  it('shows loading while loading and hides retry once ready', async () => {
    const { view, controller } = await open();
    const retry = view.el.querySelector('button.btn--small') as HTMLButtonElement;
    controller.listener!({ kind: 'loading' });
    expect(view.el.querySelector('.split__status')!.textContent).toBe('chargement…');
    expect(retry.hidden).toBe(true);
    controller.listener!({ kind: 'ready', model: { resolution: '1,3 km' } });
    expect(view.el.querySelector('.split__status')!.textContent).toBe('1,3 km');
    expect(retry.hidden).toBe(true);
  });

  it('opens on the plain style, then takes the real basemap and draws its weather again', async () => {
    let came = () => {};
    pending.late = new Promise((r) => (came = r));
    const { ctx } = makeCtx();
    new SplitView(ctx as never, document.createElement('div'), {} as never).el.append(Object.assign(document.createElement('div'), { className: 'split__map' }));
    await tick();
    await finishBasemap(0);
    const mapB = maps.find((m) => m !== ctx.map)!;
    mapB.fire('style.load');
    await tick();
    expect(controllers).toHaveLength(1);
    came();
    await tick();
    expect(mapB.setStyle).toHaveBeenCalledWith(expect.objectContaining({ metadata: 'real' }), { diff: false });
    mapB.fire('style.load');
    await tick();
    expect(controllers[0].rebuild).toHaveBeenCalledTimes(1);
  });
});
