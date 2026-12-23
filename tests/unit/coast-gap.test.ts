import { describe, expect, it } from 'vitest';
import type { DepthState } from '../../src/layers/chart-overlays';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { CoastGapNote, weatherCoastNote } from '../../src/ui/coast-gap';

/** Overlays whose state is pushed by hand. */
function overlays() {
  const ls = new Set<(s: DepthState) => void>();
  let state: DepthState = { kind: 'off', spacingM: 0 };
  return {
    subscribe(l: (s: DepthState) => void) {
      ls.add(l);
      l(state);
      return () => ls.delete(l);
    },
    push(s: Partial<DepthState>) {
      state = { ...state, ...s };
      for (const l of ls) l(state);
    }
  };
}

describe('the weather view without a base map', () => {
  it('says the coast is missing, or drawn coarse, and nothing when it is there', () => {
    expect(weatherCoastNote({ coast: 'none' })).toMatch(/côtes et îles ne sont pas dessinées/);
    expect(weatherCoastNote({ coast: 'coarse' })).toMatch(/approximatif/);
    expect(weatherCoastNote({ coast: 'late' })).toMatch(/pas encore arrivé.*ne sont pas dessinées/);
    expect(weatherCoastNote({})).toBe('');
  });

  it('is shown over the weather, and left to the chart key in the chart view', async () => {
    // The store tells its listeners once the current task is done
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const store = new Store({ ...DEFAULT_STATE, layer: 'wind' });
    const o = overlays();
    const note = new CoastGapNote({ store }, o);
    expect(note.el.hidden).toBe(true);
    o.push({ coast: 'none' });
    expect(note.el.hidden).toBe(false);
    expect(note.el.getAttribute('role')).toBe('status');
    store.update({ layer: 'chart' });
    await flush();
    expect(note.el.hidden).toBe(true);
    store.update({ layer: 'wind' });
    await flush();
    expect(note.el.hidden).toBe(false);
    o.push({ coast: undefined });
    expect(note.el.hidden).toBe(true);
  });
});
