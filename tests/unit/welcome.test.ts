// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsStore } from '../../src/state/settings';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { createWelcome, firstVisit } from '../../src/ui/welcome';

const memory = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v)
  } as unknown as Storage;
};

describe('firstVisit', () => {
  it('stays true over the reload that the service worker does on a first visit', () => {
    const s = memory();
    expect(firstVisit(s)).toBe(true);
    s.setItem('kornog.running.v1', '1');
    expect(firstVisit(s)).toBe(true);
  });
  it('is false for someone who used Kornog before this aid existed', () => {
    expect(firstVisit(memory({ 'kornog.settings.v1': '{}' }))).toBe(false);
  });
  it('is false when storage is refused: the aid would come back each time', () => {
    expect(firstVisit(undefined)).toBe(false);
  });
});

describe('welcome card', () => {
  let storage: Storage;
  let store: Store;
  let settings: SettingsStore;
  const help = vi.fn();
  const mount = () => {
    store = new Store({ ...DEFAULT_STATE });
    settings = new SettingsStore(storage);
    const el = createWelcome({ store, settings } as never, storage, help);
    if (el) document.body.replaceChildren(el);
    return el;
  };
  const press = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
  beforeEach(() => {
    document.body.replaceChildren();
    storage = memory();
    help.mockReset();
  });

  it('goes for good once understood', () => {
    mount();
    press('Compris');
    expect(document.querySelector('.welcome')).toBeNull();
    expect(mount()).toBeNull();
  });
  it('goes when a place is opened: the main gesture is known', async () => {
    mount();
    store.update({ point: { lat: 47, lon: -3, tab: 'forecast' } });
    await Promise.resolve();
    expect(document.querySelector('.welcome')).toBeNull();
    expect(firstVisit(storage)).toBe(false);
  });
  it('lets the wind unit be chosen at once', () => {
    mount();
    document.querySelector<HTMLInputElement>('input[value="kmh"]')!.click();
    expect(settings.get().units.speed).toBe('kmh');
  });
  it('leads to the help', () => {
    mount();
    press('Aide');
    expect(help).toHaveBeenCalledOnce();
  });
});
