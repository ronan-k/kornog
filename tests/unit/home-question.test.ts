// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HomePort } from '../../src/state/home';
import { SettingsStore } from '../../src/state/settings';
import { DEFAULT_STATE, Store, type AppState } from '../../src/state/store';
import { HomeQuestion } from '../../src/ui/home-question';

const memory = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const tick = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

describe('« D’où naviguez-vous ? »', () => {
  let storage: ReturnType<typeof memory>;
  let store: Store;
  let home: HomePort;
  let q: HomeQuestion;
  let busy = false;
  const onChosen = vi.fn();
  const outside = document.createElement('button');
  const get = vi.fn(async () => ({ data: { results: [{ name: 'Brest', latitude: 48.39, longitude: -4.49, admin1: 'Bretagne', country: 'France', population: 140000 }] } }));
  const mount = (point = false, from: ReturnType<typeof memory> | undefined = storage, state: Partial<AppState> = {}) => {
    store = new Store({ ...DEFAULT_STATE, ...state, point: point ? { lat: 47, lon: -3, tab: 'forecast' } : null });
    home = new HomePort(from);
    const ctx = { store, settings: new SettingsStore(from), client: { get }, notices: { show: vi.fn() }, announce: vi.fn(), map: null };
    q = new HomeQuestion(ctx as never, { home, storage: from, nameNear: () => null, onChosen, busy: () => busy });
    document.body.replaceChildren(outside, q.el);
    q.askOnce();
    return q;
  };
  const press = (name: string) => [...q.el.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
  beforeEach(() => {
    q?.close();
    storage = memory();
    onChosen.mockReset();
  });

  it('is asked once, also to someone who used Kornog before it existed', () => {
    storage = memory({ 'kornog.settings.v1': '{}' });
    expect(mount().el.hidden).toBe(false);
    // The service worker reloads the page during a first visit
    q.close(false);
    expect(mount().el.hidden).toBe(false);
    press('Plus tard');
    expect(q.el.hidden).toBe(true);
    expect(mount().el.hidden).toBe(true);
  });
  it('is not asked with a home port, over a place, or when the answer could not be kept', () => {
    expect(mount(true).el.hidden).toBe(true);
    new HomePort(storage).set({ name: 'Brest', lat: 48, lon: -4 });
    expect(mount().el.hidden).toBe(true);
    q = new HomeQuestion({ store, settings: new SettingsStore(undefined), client: { get } } as never, { home: new HomePort(memory()), storage: undefined, nameNear: () => null, onChosen });
    q.askOnce();
    expect(q.el.hidden).toBe(true);
  });
  it('waits while a shared route is open, and is asked at the next visit without one', () => {
    const route = { points: [{ lat: 48.27, lon: -4.6 }, { lat: 48.01, lon: -4.54 }] };
    expect(mount(false, storage, { route }).el.hidden).toBe(true);
    // The route tool opens by a press of its own: that is not an answer
    outside.click();
    store.update({ route: null });
    expect(q.el.hidden).toBe(true);
    expect(mount().el.hidden).toBe(false);
    press('Plus tard');
    expect(mount().el.hidden).toBe(true);
  });
  it('makes way for a route or a navigation that comes by itself, and is asked again later', async () => {
    mount();
    store.update({ route: { points: [{ lat: 48.27, lon: -4.6 }, { lat: 48.01, lon: -4.54 }] } });
    await tick();
    expect(q.el.hidden).toBe(true);
    expect(mount().el.hidden).toBe(false);
    busy = true;
    expect(mount().el.hidden).toBe(true);
    busy = false;
    expect(mount().el.hidden).toBe(false);
  });
  it('goes as soon as the user does something else, for good', () => {
    mount();
    outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(q.el.hidden).toBe(true);
    expect(mount().el.hidden).toBe(true);
  });
  it('stays while it is being answered, and while the keyboard only passes by', () => {
    mount();
    q.el.querySelector('input')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    outside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(q.el.hidden).toBe(false);
    outside.click();
    expect(q.el.hidden).toBe(true);
  });
  it('goes when a place opens by any way', async () => {
    mount();
    store.update({ point: { lat: 47, lon: -3, tab: 'forecast' } });
    await tick();
    expect(q.el.hidden).toBe(true);
  });
  it('keeps the port that was searched, without opening its full forecast', async () => {
    mount();
    const input = q.el.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.value = 'Brest';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await tick();
    q.el.querySelector<HTMLElement>('[role="option"]')!.click();
    expect(home.get()).toEqual({ name: 'Brest', lat: 48.39, lon: -4.49, region: 'Bretagne, France' });
    expect(onChosen).toHaveBeenCalledOnce();
    expect(store.get().point).toBeNull();
    expect(q.el.hidden).toBe(true);
  });
  it('one main action: the weather where the sailor is', () => {
    mount();
    expect([...q.el.querySelectorAll('.btn--primary')].map((b) => b.textContent)).toEqual(['Utiliser ma position']);
  });
  it('rounds a position, which is stored, and gives it a name', () => {
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: (ok: (p: unknown) => void) => ok({ coords: { latitude: 48.387654, longitude: -4.491234 } }) } });
    mount();
    press('Utiliser ma position');
    expect(home.get()).toEqual({ name: 'Mon port', lat: 48.39, lon: -4.49 });
    vi.unstubAllGlobals();
  });
  it('can be asked again from the settings, and Escape leaves it', () => {
    mount();
    press('Plus tard');
    q.open();
    expect(q.el.hidden).toBe(false);
    q.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(q.el.hidden).toBe(true);
  });
});
