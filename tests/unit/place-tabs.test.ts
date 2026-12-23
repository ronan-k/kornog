// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PanelTab } from '../../src/state/store';

// Four tabs on a place; every address saved when there were seven still opens the right thing.

const { made, calls, view } = vi.hoisted(() => {
  const made: string[] = [];
  const calls: string[] = [];
  const view = (name: string) => () => {
    made.push(name);
    const el = document.createElement('div');
    el.dataset.view = name;
    return { el, render: () => calls.push(`${name}:render`), suspend: () => calls.push(`${name}:suspend`), destroy: () => calls.push(`${name}:destroy`) };
  };
  return { made, calls, view };
});
vi.mock('../../src/panels/meteogram', async (original) => ({
  ...(await original<object>()),
  createForecastTab: (_c: unknown, _p: unknown, _cb: unknown, extra?: HTMLElement) => {
    const v = view('forecast')();
    if (extra) v.el.append(extra);
    return v;
  }
}));
vi.mock('../../src/panels/compare', () => ({ createCompareTab: view('models') }));
vi.mock('../../src/panels/ensemble', () => ({ createEnsembleTab: view('ensembles') }));
vi.mock('../../src/panels/marine', () => ({ createMarineTab: view('sea') }));
vi.mock('../../src/panels/window-tab', () => ({ createWindowTab: view('window') }));
vi.mock('../../src/panels/air', () => ({ createAirTab: view('air') }));
vi.mock('../../src/panels/land-note', () => ({ createLandNote: () => document.createElement('div'), searchSea: () => null }));
vi.mock('../../src/panels/skewt/skewt', () => ({ renderSounding: async (_c: unknown, host: HTMLElement) => { host.dataset.view = 'sounding'; } }));

import { PointPanel } from '../../src/panels/point-panel';
import { decodeState, encodeState } from '../../src/state/url';
import { DEFAULT_STATE, Store } from '../../src/state/store';

function open(tab: PanelTab) {
  const { state, invalid } = decodeState(`?pt=48.3,-4.6,${tab}`);
  expect(invalid).toEqual([]);
  const store = new Store({ ...DEFAULT_STATE, ...state });
  const ctx = { store, map: null, announce: () => undefined, client: { get: () => new Promise(() => undefined) }, settings: { get: () => ({ units: {} }), dark: () => false, subscribe: () => () => undefined, reducedMotion: () => true } };
  const panel = new PointPanel(ctx as never);
  document.body.replaceChildren(panel.el);
  return { store, panel, el: panel.el, tab: (name: string) => [...panel.el.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === name)!, now: () => store.get().point!.tab };
}
/** The store tells its listeners after the current task. */
const told = () => new Promise((r) => setTimeout(r, 0));
const selected = (el: HTMLElement) => el.querySelector('[role="tab"][aria-selected="true"]')!.textContent;
const seen = (el: HTMLElement, name: string) => {
  const v = el.querySelector(`[data-view="${name}"]`);
  return !!v && !v.closest('[hidden]') && !v.closest('details:not([open])');
};

beforeEach(() => {
  made.length = 0;
  calls.length = 0;
});

describe('the tabs of a place', () => {
  it('are four, the answers first and the models last', () => {
    const { el } = open('forecast');
    expect([...el.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(['Prévision', 'Quand sortir ?', 'Mer', 'Modèles']);
    expect(made).toEqual(['forecast']);
  });

  it.each([
    ['forecast', 'Prévision', 'forecast'],
    ['window', 'Quand sortir ?', 'window'],
    ['sea', 'Mer', 'sea'],
    ['models', 'Modèles', 'models'],
    ['ensembles', 'Modèles', 'ensembles'],
    ['sounding', 'Modèles', 'sounding'],
    ['air', 'Prévision', 'air']
  ] as [PanelTab, string, string][])('a saved address on « %s » opens %s on it, and stays the same address', async (tab, name, shown) => {
    const { el, store } = open(tab);
    expect(selected(el)).toBe(name);
    await vi.waitFor(() => expect(seen(el, shown)).toBe(true));
    expect(encodeState(store.get())).toContain(`,${tab}`);
  });

  it('« Modèles » shows one of its three views at a time, and comes back to the last one', async () => {
    const { el, tab, now } = open('forecast');
    tab('Modèles').click();
    await told();
    expect(now()).toBe('models');
    const choice = (name: string) => [...el.querySelectorAll<HTMLButtonElement>('.models-choice button')].find((b) => b.textContent === name)!;
    expect(choice('Comparaison').getAttribute('aria-pressed')).toBe('true');
    choice('Ensembles').click();
    await told();
    expect(now()).toBe('ensembles');
    expect([seen(el, 'models'), seen(el, 'ensembles')]).toEqual([false, true]);
    expect(calls).toContain('models:suspend');
    tab('Mer').click();
    await told();
    tab('Modèles').click();
    await told();
    expect(now()).toBe('ensembles');
    expect(made.filter((m) => m === 'ensembles')).toHaveLength(1);
  });

  it('the air is asked for only when its fold is opened, and the address follows', async () => {
    const { el, now } = open('forecast');
    const fold = el.querySelector<HTMLDetailsElement>('details.air-fold')!;
    expect(fold.querySelector('summary')!.textContent).toBe('Qualité de l’air, UV et pollens');
    expect(made).not.toContain('air');
    fold.open = true;
    await vi.waitFor(() => expect(now()).toBe('air'));
    expect(made).toContain('air');
    // The forecast stays drawn above it
    expect(calls).not.toContain('forecast:suspend');
    fold.open = false;
    await vi.waitFor(() => expect(now()).toBe('forecast'));
  });

  it('leaving the forecast frees the charts of the air too', async () => {
    const { tab } = open('air');
    await told();
    tab('Mer').click();
    await told();
    expect(calls).toEqual(expect.arrayContaining(['forecast:suspend', 'air:suspend']));
    tab('Prévision').click();
    await told();
    expect(calls).toEqual(expect.arrayContaining(['forecast:render', 'air:render']));
  });
});
