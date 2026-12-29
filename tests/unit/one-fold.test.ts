import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEnsembleTab } from '../../src/panels/ensemble';
import { CAUTIOUS_LIMITS, DEFAULT_WINDOW_LIMITS } from '../../src/panels/window';
import { createWindowTab } from '../../src/panels/window-tab';
import { DEFAULT_SETTINGS, SettingsStore } from '../../src/state/settings';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { createAnchorLogControls } from '../../src/tools/anchor-log-ui';
import { createSettingsDialog } from '../../src/ui/dialogs';
import { LayerDrawer } from '../../src/ui/drawer';

// Every menu works at once with its defaults; what most sailors never change is under one fold, its last thing.

const plain = (s: string | null | undefined) => (s ?? '').replace(/[\u00a0\u202f]/g, ' ').trim();
/** The names of the settings that are neither folded away nor hidden. */
function inSight(root: Element): string[] {
  const names = new Set<string>();
  for (const e of root.querySelectorAll<HTMLInputElement>('input, select, [role="radiogroup"]')) {
    if (e.closest('[hidden]') || e.closest('details:not([open])')) continue;
    const group = e.closest('fieldset, [role="radiogroup"]');
    names.add(plain(group?.querySelector('legend')?.textContent ?? (group?.getAttribute('aria-labelledby') ? (root.querySelector(`#${group.getAttribute('aria-labelledby')}`)?.textContent ?? '') : (e.labels?.[0]?.textContent ?? e.getAttribute('aria-label')))));
  }
  return [...names];
}
function fold(root: Element): HTMLDetailsElement {
  const all = root.querySelectorAll<HTMLDetailsElement>('details.advanced');
  expect(all).toHaveLength(1);
  expect(all[0].open).toBe(false);
  expect(all[0].querySelector('details'), 'no fold in the fold').toBeNull();
  return all[0];
}
const title = (f: Element) => plain(f.querySelector('summary')!.textContent);
const reset = (f: Element) => f.querySelector<HTMLButtonElement>('.advanced__reset')!.click();
const type = (f: Element, label: string, v: string) => {
  const l = [...f.querySelectorAll('label')].find((x) => plain(x.textContent).startsWith(label))!;
  const input = (l.control ?? f.querySelector(`#${l.htmlFor}`)) as HTMLInputElement;
  input.value = v;
  input.dispatchEvent(new Event('change', { bubbles: true }));
};
const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};
function context() {
  const settings = new SettingsStore(memory());
  const get = vi.fn(() => new Promise(() => undefined));
  const store = new Store({ ...DEFAULT_STATE });
  return { settings, store, client: { get, budget: { usage: () => ({ hour: 1, day: 2 }) } }, loading: { begin: vi.fn(), end: vi.fn(), fail: vi.fn() }, announce: vi.fn() };
}

beforeEach(() => {
  localStorage.clear();
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined })) as never;
});
afterEach(() => document.body.replaceChildren());

describe('Settings', () => {
  it('shows the wind unit, the language and the theme; the rest is folded, and comes back to its defaults', () => {
    const ctx = context();
    const d = createSettingsDialog(ctx as never);
    document.body.append(d);
    expect(inSight(d)).toEqual(['Vent', 'Langue', 'Thème']);
    const f = fold(d);
    expect(d.querySelector('.dialog__body')!.lastElementChild).toBe(f);
    expect(title(f)).toBe('Réglages avancés');
    [...f.querySelectorAll('label')].find((l) => l.textContent === '°F')!.click();
    [...f.querySelectorAll('label')].find((l) => l.textContent === 'Réduites')!.click();
    expect(title(f)).toBe('Réglages avancés · 2 modifiés');
    ctx.settings.update({ theme: 'dark' });
    reset(f);
    expect(ctx.settings.get()).toMatchObject({ units: DEFAULT_SETTINGS.units, motion: 'auto', theme: 'dark' });
    expect(f.querySelector<HTMLInputElement>('input[value="C"]')!.checked).toBe(true);
    expect(title(f)).toBe('Réglages avancés');
  });
});

describe('Ensembles of a place', () => {
  it('asks nothing before the charts; the thresholds and the ensemble are folded at the end', () => {
    const ctx = context();
    const tab = createEnsembleTab(ctx as never, { lat: 45, lon: 4 });
    expect(inSight(tab.el)).toEqual([]);
    const f = fold(tab.el);
    expect(tab.el.lastElementChild).toBe(f);
    type(f, 'Seuil de rafales', '40');
    type(f, 'Seuil de vent', '30');
    expect(title(f)).toBe('Réglages avancés · 2 modifiés');
    reset(f);
    expect(ctx.settings.get().windThresholdMs).toBe(DEFAULT_SETTINGS.windThresholdMs);
    expect(title(f)).toBe('Réglages avancés');
    tab.destroy();
  });
});

describe('« Quand sortir ? »', () => {
  it('shows the ready-made limits and says the active ones in a line; the figures are folded at the end', () => {
    const ctx = context();
    const tab = createWindowTab(ctx as never, { lat: 48, lon: -5 });
    expect(inSight(tab.el)).toEqual([]);
    const said = () => plain(tab.el.querySelector('[data-testid="window-active"]')!.textContent);
    expect(said()).toMatch(/^Limites par défaut : vent \d+ à 20 nd, rafales 25 nd, mer 2,0 m, pluie 1,0 mm\/h, 4 h au moins, de jour$/);
    const f = fold(tab.el);
    expect(tab.el.lastElementChild).toBe(f);
    type(f, 'Rafales max', '17');
    expect(said()).toMatch(/^Vos limites : .*rafales 17 nd/);
    expect(title(f)).toBe('Réglages avancés · 1 modifié');
    reset(f);
    expect(ctx.settings.get()).toMatchObject({ window: DEFAULT_WINDOW_LIMITS, windowChosen: false });
    expect(said()).toMatch(/^Limites par défaut/);
    tab.destroy();
  });
  it('a ready-made choice is no advanced change', () => {
    const ctx = context();
    ctx.settings.update({ window: { ...CAUTIOUS_LIMITS } });
    const tab = createWindowTab(ctx as never, { lat: 48, lon: -5 });
    expect(title(fold(tab.el))).toBe('Réglages avancés');
    tab.destroy();
  });
});

describe('Layers', () => {
  const build = (patch = {}) => {
    const store = new Store({ ...DEFAULT_STATE, ...patch });
    const { drawer } = new LayerDrawer({ store, announce: () => undefined } as never);
    document.body.replaceChildren(drawer);
    drawer.hidden = false;
    return { store, drawer };
  };
  it('shows the layers, the observed wind, the radar and the globe; the rest is folded', async () => {
    const { store, drawer } = build({ layer: 'wind' });
    expect(inSight(drawer)).toEqual(['Vent', 'Vent observé (stations)', 'Observations', 'Globe 3D']);
    const f = fold(drawer);
    expect(drawer.lastElementChild).toBe(f);
    expect(title(f)).toBe('Réglages avancés');
    store.update({ projection: 'globe', particles: false, level: '850hPa' });
    await Promise.resolve();
    expect(title(f)).toBe('Réglages avancés · 2 modifiés');
    reset(f);
    await Promise.resolve();
    expect(store.get()).toMatchObject({ projection: 'globe', particles: true, level: 'surface', layer: 'wind' });
    expect(title(f)).toBe('Réglages avancés');
  });
  it('counts only what the view shown can change', async () => {
    const { drawer } = build({ layer: 'chart', particles: false, isolines: 'pressure', depths: false });
    expect(title(fold(drawer))).toBe('Réglages avancés · 1 modifié');
  });
});

describe('« Ma position » and its anchor watch', () => {
  it('folds the radius and the screen, says the radius before the anchor goes down', () => {
    const state = { status: 'active', fix: { lat: 48, lon: -5, t: Date.now(), accuracy: 5 }, motion: null, error: null, following: false, wakeLock: false };
    const setWakeLock = vi.fn(async (on: boolean) => void (state.wakeLock = on));
    const live = { state, wakeLockSupported: true, anchored: false, setWakeLock, setAnchored: vi.fn(), subscribe: (l: (s: unknown) => void) => (l(state), () => undefined), covers: new Set() };
    const root = createAnchorLogControls({ ...context(), map: null } as never, live as never, null);
    document.body.append(root);
    expect(inSight(root)).toEqual([]);
    const f = fold(root);
    expect(root.lastElementChild).toBe(f);
    const status = () => plain(root.querySelector('[data-testid="anchor-status"]')!.textContent);
    expect(status()).toContain('Alarme au-delà de 50 m.');
    const radius = f.querySelector('select')!;
    radius.value = '120';
    radius.dispatchEvent(new Event('change', { bubbles: true }));
    expect(title(f)).toBe('Réglages avancés · 1 modifié');
    expect(status()).toContain('Alarme au-delà de 120 m.');
    const wake = [...f.querySelectorAll('button')].find((b) => b.textContent === 'Écran allumé')!;
    wake.click();
    expect(setWakeLock).toHaveBeenCalledWith(true, true);
    reset(f);
    expect(status()).toContain('Alarme au-delà de 50 m.');
    expect(title(f)).toBe('Réglages avancés');
  });
});
