// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nearName } from '../../src/data/near-name';
import { createToday } from '../../src/panels/today';
import { PointPanel } from '../../src/panels/point-panel';
import { HomePort } from '../../src/state/home';
import { SettingsStore } from '../../src/state/settings';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { createFavouriteToggle, Favourites } from '../../src/tools/favourites';
import { createHomeToggle } from '../../src/tools/home-toggle';
import { createSettingsDialog } from '../../src/ui/dialogs';

vi.mock('uplot', () => ({ default: class {} }));
vi.mock('uplot/dist/uPlot.min.css', () => ({}));

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const near = (lat: number, lon: number) => nearName(lat, lon, []);

let ctx: never;
let store: Store;
let home: HomePort;
let show: ReturnType<typeof vi.fn>;
beforeEach(() => {
  store = new Store({ ...DEFAULT_STATE });
  home = new HomePort(memory());
  show = vi.fn();
  ctx = { store, settings: new SettingsStore(memory()), client: { get: () => new Promise(() => undefined), budget: { usage: () => ({ hour: 0, day: 0 }) } }, loading: { begin: vi.fn(), end: vi.fn(), fail: vi.fn() }, notices: { show }, announce: vi.fn(), map: null } as never;
});
afterEach(() => vi.useRealTimers());
const open = async (name?: string) => {
  store.update({ point: { lat: 48.39, lon: -4.49, tab: 'forecast', ...(name ? { name, region: 'Bretagne, France' } : {}) } });
  await Promise.resolve();
};

describe('« Mon port » in a place panel', () => {
  it('makes the open place the home port, says so, and can be undone', async () => {
    home.set({ name: 'Lorient', lat: 47.75, lon: -3.36 });
    const b = createHomeToggle(ctx, home, near);
    document.body.replaceChildren(b);
    await open('Brest');
    expect(b.getAttribute('aria-pressed')).toBe('false');
    b.click();
    expect(home.get()).toEqual({ name: 'Brest', lat: 48.39, lon: -4.49, region: 'Bretagne, France' });
    expect(b.getAttribute('aria-pressed')).toBe('true');
    const notice = show.mock.calls[0][0];
    expect(notice.text).toContain('Brest est votre port');
    notice.actions[0].run();
    expect(home.get()?.name).toBe('Lorient');
    expect(b.getAttribute('aria-pressed')).toBe('false');
  });
  it('removes it with a second press', async () => {
    const b = createHomeToggle(ctx, home, near);
    document.body.replaceChildren(b);
    await open();
    b.click();
    expect(home.get()?.name).toBe('Près de Brest');
    b.click();
    expect(home.get()).toBeNull();
  });
});

describe('name of a place opened on the map', () => {
  it('is the port close by, with the coordinates under it', async () => {
    const panel = new PointPanel(ctx, near);
    document.body.replaceChildren(panel.el);
    await open();
    expect(text(panel.el.querySelector('h2'))).toBe('Près de Brest');
    expect(text(panel.el.querySelector('.point-panel__coords'))).toMatch(/48°23,40′/);
  });
  it('a position typed in the search is not written twice', async () => {
    const panel = new PointPanel(ctx);
    document.body.replaceChildren(panel.el);
    await open('48°23,40′ N, 4°29,40′ O');
    expect(text(panel.el.querySelector('h2'))).toMatch(/48°23,40′/);
    expect(panel.el.querySelector<HTMLElement>('.point-panel__coords')!.hidden).toBe(true);
  });
  it('is the one the star keeps', async () => {
    const favs = new Favourites(memory());
    const b = createFavouriteToggle(ctx, favs, near);
    document.body.replaceChildren(b);
    await open();
    b.click();
    expect(favs.list()[0].name).toBe('Près de Brest');
  });
  it('is the very name of a place of mine opened again', () => {
    expect(nearName(48.39, -4.49, [{ name: 'Mon mouillage', lat: 48.39, lon: -4.49 }])).toBe('Mon mouillage');
  });
});

describe('« Mon port » in the settings', () => {
  it('shows the port, changes it and removes it', () => {
    const ask = vi.fn();
    const d = createSettingsDialog(ctx, { home, ask });
    d.close = vi.fn();
    document.body.replaceChildren(d);
    const button = (name: string) => [...d.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === name && !b.hidden);
    expect(text(d.querySelector('.settings__home'))).toContain('Aucun');
    expect(button('Retirer')).toBeUndefined();
    button('Choisir')!.click();
    expect(ask).toHaveBeenCalledOnce();
    expect(d.close).toHaveBeenCalled();
    home.set({ name: 'Brest', lat: 48.39, lon: -4.49 });
    expect(text(d.querySelector('.settings__home'))).toContain('Brest');
    expect(button('Changer')).toBeTruthy();
    button('Retirer')!.click();
    expect(home.get()).toBeNull();
  });
});

describe('« Sources et limites »', () => {
  const T0 = Date.parse('2026-06-01T00:00:00Z') / 1000;
  const time = Array.from({ length: 48 }, (_, i) => T0 + i * 3600);
  const forecast = { timezone: 'UTC', utc_offset_seconds: 0, hourly: { time, wind_speed_10m: time.map(() => 6), wind_gusts_10m: time.map(() => 9), wind_direction_10m: time.map(() => 270), temperature_2m: time.map(() => 15), precipitation: time.map(() => 0), is_day: time.map(() => 1) } };
  const sea = { timezone: 'UTC', utc_offset_seconds: 0, hourly: { time, wave_height: time.map(() => 1) } };
  it('folds where the numbers come from, never the safety warning, and stays open through a refresh', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime((T0 + 9 * 3600) * 1000);
    const note = document.createElement('p');
    note.textContent = 'Courbes : AROME.';
    const t = createToday(ctx, { lat: 48.39, lon: -4.49 }, { provenance: [note] });
    t.update({ forecast, sea, seaSettled: true, rest: 'ready', wind: 'ready' } as never);
    const fold = t.el.querySelector('details')!;
    expect(text(fold.querySelector('summary'))).toBe('Sources et limites');
    expect(fold.open).toBe(false);
    for (const inside of ['Limites par défaut', 'Vent et temps :', 'Courbes : AROME']) expect(text(fold)).toContain(inside);
    expect(fold.querySelector('.today__caveat')).toBeNull();
    expect(t.el.querySelector('.today__caveat')).not.toBeNull();
    // The line for the measured wind: right under the tile, no trace while empty, kept by a refresh
    t.observed.textContent = 'Observé 12 nd, 4 km, il y a 8 min';
    t.refresh();
    expect(text(t.el.querySelector('.today__now + *'))).toBe('Observé 12 nd, 4 km, il y a 8 min');
    fold.open = true;
    t.refresh();
    expect(t.el.querySelector('details')!.open).toBe(true);
  });
});
