import { describe, expect, it, vi } from 'vitest';
import { beaufort, convert, DEFAULT_UNITS, KN_PER_MS } from '../../src/data/units';
import { createEnsembleTab } from '../../src/panels/ensemble';
import { limitToBase } from '../../src/panels/window-tab';
import { SettingsStore } from '../../src/state/settings';
import fixture from '../fixtures/panels/ensemble-51.json';

vi.mock('uplot', () => ({
  default: class {
    constructor(_o: unknown, _d: unknown, host: HTMLElement) {
      host.append(document.createElement('canvas'));
    }
    destroy() {}
    setSize() {}
    setData() {}
    static paths = { bars: () => () => null, spline: () => () => null, linear: () => () => null, stepped: () => () => null };
  }
}));
vi.mock('uplot/dist/uPlot.min.css', () => ({}));

const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(ok: () => boolean, ms = 1500): Promise<void> {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await tick();
}
const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

describe('ensemble thresholds', () => {
  it('redraw the probability chart from loaded data when a threshold changes', async () => {
    const settings = new SettingsStore(memory());
    settings.update({ units: { ...settings.get().units, speed: 'ms' } });
    const get = vi.fn(async () => ({ data: fixture, stale: false, fetchedAt: 0 }));
    const ctx = { client: { get }, loading: { begin: vi.fn(), end: vi.fn(), fail: vi.fn() }, settings } as never;
    const tab = createEnsembleTab(ctx, { lat: 45, lon: 4 });
    const text = () => tab.el.textContent ?? '';
    await until(() => text().includes('Vent >'));
    expect(text()).toContain('Vent > 10 m/s');
    const label = [...tab.el.querySelectorAll('label')].find((l) => l.textContent === 'Seuil de vent')!;
    const input = tab.el.querySelector<HTMLInputElement>(`#${label.htmlFor}`)!;
    input.value = '17';
    input.dispatchEvent(new Event('change'));
    await until(() => text().includes('Vent > 17'));
    expect(text()).toContain('Vent > 17');
    expect(get).toHaveBeenCalledTimes(1);
    tab.destroy();
  });
});

describe('Beaufort limits in the « Quand sortir ? » tab', () => {
  const bft = { ...DEFAULT_UNITS, speed: 'bft' as const };

  it('a maximum force lets winds of that force through, and the field still reads the force', () => {
    for (const key of ['windMax', 'gustMax'] as const) {
      for (let n = 0; n <= 12; n++) {
        const stored = limitToBase(key, n, 'speed', bft);
        expect(convert(stored, 'speed', bft)).toBe(n);
        // the strongest wind of force n is within the limit
        expect(beaufort(stored)).toBe(n);
      }
    }
    // force 5 spans 8 to 10.8 m/s: 10.7 m/s is within "max force 5", 10.9 m/s is not
    const max5 = limitToBase('windMax', 5, 'speed', bft);
    expect(10.7 <= max5).toBe(true);
    expect(10.9 <= max5).toBe(false);
  });

  it('keeps a minimum at the lower bound of the force', () => {
    expect(limitToBase('windMin', 5, 'speed', bft)).toBe(8);
  });

  it('leaves other units and other fields alone', () => {
    expect(limitToBase('windMax', 20, 'speed', DEFAULT_UNITS)).toBeCloseTo(20 / KN_PER_MS, 6);
    expect(limitToBase('waveMax', 2, 'waveHeight', bft)).toBe(2);
  });
});
