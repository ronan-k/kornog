// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { getModel } from '../../src/data/catalogue';
import { getLayer } from '../../src/layers/registry';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { CHART_WARNING } from '../../src/ui/chart-key';
import { Legend } from '../../src/ui/legend';

describe('legend', () => {
  it('names the particles only while there are some', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    let emit: (s: unknown) => void = () => undefined;
    const settings = { get: () => ({ units: {} }), reducedMotion: () => false, subscribe: () => undefined };
    const legend = new Legend({ store: new Store({ ...DEFAULT_STATE, layer: 'swell' }), settings } as never, { subscribe: (l: typeof emit) => (emit = l) } as never);
    const said = () => legend.el.querySelector('.legend__moving')!.textContent;
    const status = { layer: getLayer('swell'), model: getModel('mf_wave') };
    emit({ ...status, kind: 'ready' });
    expect(said()).toContain('houle');
    emit({ ...status, kind: 'unavailable', reason: 'x' });
    expect(said()).toBe('');
  });
});

it('the chart warning says the error that puts a boat aground', () => {
  expect(CHART_WARNING).toContain('Peut indiquer de l’eau là où ça découvre');
});
