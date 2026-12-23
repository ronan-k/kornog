import { describe, expect, it, vi } from 'vitest';
import { offerChartAtSea } from '../../src/map/chart-view';
import { DEFAULT_STATE, Store } from '../../src/state/store';

type Live = { following: boolean; fix: { lat: number; lon: number } | null };
function setup(sea: boolean, layer = 'wind') {
  const store = new Store({ ...DEFAULT_STATE, layer });
  const show = vi.fn();
  const dismiss = vi.fn();
  let emit: (s: Live) => void = () => undefined;
  offerChartAtSea({ store, notices: { show, dismiss } } as never, { subscribe: (l: (s: Live) => void) => ((emit = l), () => undefined) } as never, async () => sea);
  const fix = { lat: 47.5, lon: -3 };
  return { store, show, emit: async (following: boolean) => (emit({ following, fix }), await new Promise((r) => setTimeout(r, 0))) };
}

describe('chart offered while the boat is followed', () => {
  it('is offered once per following, at sea, and opens the chart', async () => {
    const { store, show, emit } = setup(true);
    await emit(true);
    await emit(true);
    expect(show).toHaveBeenCalledTimes(1);
    show.mock.calls[0][0].actions[0].run();
    expect(store.get().layer).toBe('chart');
  });
  it('is not offered ashore, nor when the chart is already there', async () => {
    const ashore = setup(false);
    await ashore.emit(true);
    expect(ashore.show).not.toHaveBeenCalled();
    const chart = setup(true, 'chart');
    await chart.emit(true);
    expect(chart.show).not.toHaveBeenCalled();
  });
  it('is not offered when the position is not followed', async () => {
    const s = setup(true);
    await s.emit(false);
    expect(s.show).not.toHaveBeenCalled();
  });
  it('waits for the cockpit to close: it covers the map, and the offer would cover its figures', async () => {
    const s = setup(true);
    document.documentElement.dataset.cockpit = 'on';
    await s.emit(true);
    expect(s.show).not.toHaveBeenCalled();
    document.documentElement.dataset.cockpit = 'off';
    await s.emit(true);
    expect(s.show).toHaveBeenCalledTimes(1);
  });
});
