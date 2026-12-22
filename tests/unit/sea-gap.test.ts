import { describe, expect, it, vi } from 'vitest';
import { SeaGapNote, finerModel, hasGap } from '../../src/ui/sea-gap';
import { getModel } from '../../src/data/catalogue';
import { getLayer } from '../../src/layers/registry';
import { DEFAULT_STATE, Store } from '../../src/state/store';

const wait = () => new Promise((r) => setTimeout(r, 0));

function setup(layer: string, values: (number | null)[]) {
  const store = new Store({ ...DEFAULT_STATE, layer, models: { ...DEFAULT_STATE.models, waves: 'ecmwf_wam' } });
  let emit: (s: unknown) => void = () => undefined;
  const controller = { subscribe: (l: (s: unknown) => void) => void (emit = l), fieldUrl: 'om://x' };
  const map = { on: vi.fn() };
  const note = new SeaGapNote({ store, map } as never, controller as never, async () => values);
  const model = getModel(store.get().models[getLayer(layer)!.kind])!;
  return { store, note, ready: async () => (emit({ kind: 'ready', layer: getLayer(layer), model }), await wait()) };
}

describe('sea layer empty near the coast', () => {
  it('counts only points on water', () => {
    expect(hasGap([NaN, 1, 1])).toBe(true);
    expect(hasGap([1, 1, 1, 1, NaN])).toBe(false);
    expect(hasGap([null, null, null])).toBe(false);
  });

  it('proposes the finest other model of the same kind, if finer', () => {
    expect(finerModel(getModel('ecmwf_wam')!)!.id).toBe('mf_wave');
    expect(finerModel(getModel('mf_wave')!)).toBeNull();
  });

  it('says why there is no colour and switches to the finer model on request', async () => {
    const { store, note, ready } = setup('waves', [NaN, NaN, NaN, 1.2]);
    await ready();
    expect(note.el.hidden).toBe(false);
    expect(note.el.textContent).toMatch(/trop large/);
    note.el.querySelector('button')!.click();
    expect(store.get().models.waves).toBe('mf_wave');
  });

  it('stays away when the field reaches the coast, and on layers that cover land', async () => {
    const full = setup('waves', [1, 1, 1]);
    await full.ready();
    expect(full.note.el.hidden).toBe(true);
    const wind = setup('wind', [NaN, NaN]);
    await wind.ready();
    expect(wind.note.el.hidden).toBe(true);
  });
});
