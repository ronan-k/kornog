// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { PlaceHour, windAt } from '../../src/ui/place-hour';

const T0 = Date.parse('2026-12-22T12:00:00Z');
const at = (h: number) => new Date(T0 + h * 3_600_000);
const data = {
  hourly: {
    time: [0, 1, 2, 3].map((h) => T0 / 1000 + h * 3600),
    wind_speed_10m: [5, 10, null, 0],
    wind_gusts_10m: [8, 15, null, null],
    wind_direction_10m: [270, 300, null, 90]
  }
};
const units = { ...DEFAULT_UNITS, speed: 'kt' as const };
const settle = () => new Promise((r) => setTimeout(r));

describe('windAt', () => {
  it('says wind, gusts and direction of the hour asked for, in the user’s unit', () => {
    expect(windAt(data, at(1), units)).toBe('ONO 19 nd, raf. 29');
    expect(windAt(data, at(1), { ...units, speed: 'bft' })).toBe('ONO F5, raf. F7');
  });
  it('never shows an unknown wind as calm', () => {
    expect(windAt(data, at(2), units)).toBe('vent inconnu à cette heure');
    expect(windAt(data, at(40), units)).toBe('vent inconnu à cette heure');
  });
  it('leaves out gusts that are missing', () => {
    expect(windAt(data, at(3), units)).toBe('E 0 nd');
  });
});

describe('PlaceHour', () => {
  let get: ReturnType<typeof vi.fn>;
  let store: Store;
  const mount = (enabled = true) => {
    store = new Store({ ...DEFAULT_STATE });
    const settings = { get: () => ({ units }), subscribe: () => undefined };
    return new PlaceHour({ store, settings, client: { get } } as never, () => enabled);
  };
  const open = (lat = 47.5) => store.update({ point: { lat, lon: -3, tab: 'forecast' } });
  beforeEach(() => {
    get = vi.fn(async () => ({ data, stale: false, fetchedAt: T0 }));
  });

  it('follows the hour without asking again', async () => {
    const p = mount();
    p.setTime(at(0));
    open();
    await settle();
    await settle();
    expect(p.el.textContent).toBe('O 10 nd, raf. 16');
    p.setTime(at(1));
    expect(p.el.textContent).toBe('ONO 19 nd, raf. 29');
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('asks for nothing with no place, or on a wide screen', async () => {
    mount();
    await settle();
    mount(false);
    open();
    await settle();
    expect(get).not.toHaveBeenCalled();
  });

  it('says that the wind could not be loaded', async () => {
    get = vi.fn(async () => Promise.reject(new Error('x')));
    const p = mount();
    p.setTime(at(0));
    open();
    expect((await settle(), await settle(), p.el.textContent)).toBe('vent non chargé');
  });

  it('drops the answer of a place that is no longer the one open', async () => {
    let answer: (v: unknown) => void = () => undefined;
    get = vi.fn(() => new Promise((r) => (answer = r)));
    const p = mount();
    p.setTime(at(0));
    open(47);
    await settle();
    const first = answer;
    open(48);
    await settle();
    first({ data, stale: false, fetchedAt: T0 });
    await settle();
    expect(p.el.textContent).toBe('vent…');
  });
});
