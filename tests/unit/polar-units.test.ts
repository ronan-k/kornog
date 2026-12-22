import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_UNITS, type UnitPrefs } from '../../src/data/units';
import { createPolarPanel } from '../../src/tools/polar-view';
import { assumptions } from '../../src/tools/routing/plan';
import { DEFAULT_SAIL, loadPolarPrefs, type PolarPrefs } from '../../src/tools/polars';

const KMH: UnitPrefs = { ...DEFAULT_UNITS, speed: 'kmh' };
const BFT: UnitPrefs = { ...DEFAULT_UNITS, speed: 'bft' };

function panel(units: UnitPrefs, reefTws: number | null) {
  let prefs: PolarPrefs = { ...loadPolarPrefs(), reefTws };
  let shown = units;
  const { root, refresh } = createPolarPanel({ getPrefs: () => prefs, update: (next) => (prefs = next), units: () => shown });
  document.body.append(root);
  const field = () => [...root.querySelectorAll<HTMLElement>('.pro__field')].find((f) => f.textContent!.startsWith('Ris'))!;
  const type = (v: string) => {
    const input = field().querySelector('input')!;
    input.value = v;
    input.dispatchEvent(new Event('change'));
  };
  return { root, field, type, reef: () => prefs.reefTws, use: (u: UnitPrefs) => ((shown = u), refresh()) };
}
afterEach(() => document.body.replaceChildren());

describe('polar settings in the wind unit chosen', () => {
  it('the reef threshold is shown and typed in km/h, and kept in knots', () => {
    const p = panel(KMH, 20);
    expect(p.field().querySelector('label')!.textContent).toMatch(/km\/h/);
    expect(p.field().querySelector('input')!.value).toBe('37');
    p.type('40');
    expect(p.reef()).toBeCloseTo(21.6, 1);
    p.type('500');
    expect(p.field().querySelector('.pro__error')!.textContent).toMatch(/entre 19 et 111 km\/h/);
    expect(p.reef()).toBeCloseTo(21.6, 1);
    p.type('');
    expect(p.reef()).toBeNull();
  });
  it('beyond force 5 is kept as the last whole knot of force 5', () => {
    const p = panel(BFT, null);
    p.type('5');
    expect(p.reef()).toBe(20);
    p.use(BFT);
    expect(p.field().querySelector('input')!.value).toBe('5');
  });
  it('knots keep their decimals', () => {
    const p = panel(DEFAULT_UNITS, 22.5);
    expect(p.field().querySelector('input')!.value).toBe('22,5');
  });
  it('winds of the diagram and of the table follow, boat speeds stay in knots', () => {
    const p = panel(KMH, null);
    expect(p.root.querySelector('option')!.textContent).toMatch(/km\/h$/);
    expect(p.root.querySelector('.polar__legend li')!.textContent).toMatch(/km\/h$/);
    expect(p.root.querySelector('.polar__vmg-text')!.textContent).toMatch(/^À \d+\skm\/h de vent .* nd, VMG/);
    expect(p.root.querySelector('.polar__grid thead')!.textContent).toMatch(/vent \(km\/h\)/);
    p.use(BFT);
    // Two columns can share a force: the knots stay beside it
    expect(p.root.querySelector('option')!.textContent).toMatch(/^\d+\sBft \(\d+ nd\)$/);
  });
  it('the assumptions say the threshold in the same unit', () => {
    const rows = assumptions({ calc: 'polar', profileLabel: 'x', imported: false, edited: false, settings: { ...DEFAULT_SAIL, reefTws: 20 }, marginPct: 0, stepMin: 60, fetchedAt: 0, stale: false, units: KMH });
    expect(rows.find((r) => r.label === 'Ris')!.value).toMatch(/au-delà de 37\skm\/h/);
  });
});
