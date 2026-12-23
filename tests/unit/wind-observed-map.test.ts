// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WindObserved, setWindObserved, windObservedShown } from '../../src/map/wind-observed';
import type { AppContext } from '../../src/app';
import type { Station } from '../../src/data/observations';
import { DEFAULT_UNITS } from '../../src/data/units';

const NOW = Date.parse('2026-12-23T09:00:00Z') / 1000;
const station = (over: Partial<Station> = {}): Station => ({ id: 'a', name: 'Locmaria', provider: 'openwindmap', lat: 47.3, lon: -3.1, alt: 8, peak: false, tz: 'Europe/Paris', time: NOW - 360, direction: 225, speed: 16 * 0.514444, gust: 22 * 0.514444, ...over });

function setup(opts: { zoom?: number; stations?: Station[]; offline?: boolean } = {}) {
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  let zoom = opts.zoom ?? 9;
  const handlers: Record<string, () => void> = {};
  const map = {
    getZoom: () => zoom,
    getBounds: () => ({ getWest: () => -3.4, getEast: () => -2.8, getSouth: () => 47.1, getNorth: () => 47.6 }),
    project: ([lon, lat]: [number, number]) => ({ x: lon * 1000, y: lat * 1000 }),
    on: (name: string, f: () => void) => (handlers[name] = f),
    getContainer: () => container,
    getSource: () => undefined,
    addSource: vi.fn(),
    addLayer: vi.fn(),
    isStyleLoaded: () => false
  };
  const update = vi.fn();
  const notices = { show: vi.fn(), dismiss: vi.fn() };
  const state = { palette: 'default', point: null };
  const ctx = {
    store: { get: () => state, update },
    settings: { get: () => ({ units: DEFAULT_UNITS }), subscribe: () => () => {} },
    connectivity: { state: opts.offline ? 'offline' : 'online', browserOffline: Boolean(opts.offline), subscribe: () => () => {} },
    notices,
    activeTool: null as string | null
  };
  const client = { inBox: vi.fn(async () => opts.stations ?? [station()]) };
  const layer = new WindObserved(ctx as unknown as AppContext, map as never, {
    client,
    clock: () => NOW * 1000,
    marker: (element) => {
      container.append(element);
      return { remove: () => element.remove() };
    }
  });
  const marks = () => [...container.querySelectorAll<HTMLButtonElement>('.wind-mark')];
  return { layer, ctx, map, client, update, notices, marks, move: (z: number) => ((zoom = z), handlers.moveend()) };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  localStorage.clear();
  setWindObserved(null);
});

describe('the measured wind on the map', () => {
  it('is on by itself from zoom 8 and off when wider, and the choice made wins', () => {
    expect(windObservedShown(7.9)).toBe(false);
    expect(windObservedShown(8)).toBe(true);
    setWindObserved(false);
    expect(windObservedShown(12)).toBe(false);
    setWindObserved(true);
    expect(windObservedShown(4)).toBe(true);
  });

  it('draws a named button per station, with the speed and the direction the wind goes', async () => {
    const s = setup();
    await settle();
    const [mark] = s.marks();
    expect(mark.getAttribute('aria-label')).toBe('Locmaria : vent de SO, 16 nd, rafales 22 nd, il y a 6 min');
    expect(mark.textContent).toContain('16');
    expect(mark.querySelector('path')!.getAttribute('transform')).toBe('rotate(45 22 22)');
  });

  it('credits the networks on the map even while its tiles are still loading', async () => {
    const s = setup();
    await settle();
    expect((s.map.addSource.mock.calls[0] as unknown as [string, { attribution: string }])[1].attribution).toContain('OpenWindMap');
  });

  it('a redraw keeps the keyboard on the same station', async () => {
    const s = setup();
    await settle();
    s.marks()[0].focus();
    setWindObserved(true);
    await settle();
    expect(document.activeElement).toBe(s.marks()[0]);
  });

  it('asks nothing when wide, and appears on zooming in', async () => {
    const s = setup({ zoom: 6 });
    await settle();
    expect(s.client.inBox).not.toHaveBeenCalled();
    s.move(9);
    await new Promise((r) => setTimeout(r, 700));
    expect(s.marks()).toHaveLength(1);
    s.move(6);
    await new Promise((r) => setTimeout(r, 700));
    expect(s.marks()).toHaveLength(0);
  });

  it('keeps arrows apart and marks a stale one', async () => {
    const s = setup({ stations: [station({ id: 'a' }), station({ id: 'b', lon: -3.09, time: NOW - 900 }), station({ id: 'c', lon: -3.0, time: NOW - 3000 })] });
    await settle();
    expect(s.marks()).toHaveLength(2);
    expect(s.marks().filter((m) => m.classList.contains('is-stale'))).toHaveLength(1);
  });

  it('a tap opens the forecast of the station, unless a tool has the map', async () => {
    const s = setup();
    await settle();
    s.marks()[0].click();
    expect(s.update).toHaveBeenCalledWith({ point: { lat: 47.3, lon: -3.1, tab: 'forecast', name: 'Locmaria' } });
    s.update.mockClear();
    s.ctx.activeTool = 'route';
    s.marks()[0].click();
    expect(s.update).not.toHaveBeenCalled();
  });

  it('turned on without a network, says so and asks nothing', async () => {
    const s = setup({ offline: true });
    setWindObserved(true);
    await settle();
    expect(s.client.inBox).not.toHaveBeenCalled();
    expect(s.marks()).toHaveLength(0);
    expect(s.notices.show.mock.calls[0][0].text).toContain('Pas d’observation sans réseau');
  });
});
