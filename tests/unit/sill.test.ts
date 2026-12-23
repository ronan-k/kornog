import { describe, expect, it } from 'vitest';
import { TIDE_PORTS } from '../../src/data/tide-ports';
import { placeTides } from '../../src/data/tides';
import { DEFAULT_UNITS } from '../../src/data/units';
import { tideNotes } from '../../src/panels/tide-view';
import { loadSill, portErrors, removeSill, saveSill, sillAt, sillPassages, sillSentence } from '../../src/tools/sill';

const H = 3600;
const M = 60;
const fmt = { units: DEFAULT_UNITS, zone: 'Europe/Paris' };
/** A high water at 03:00 in Paris, the night the clocks go forward (02:00 → 03:00). */
const T0 = Date.parse('2027-03-28T01:00:00Z') / 1000;
/** A 12 h tide around 4 m above datum, high water at T0. */
const tide = (amplitude: number) => (t: number) => 4 + amplitude * Math.cos((2 * Math.PI * (t - T0)) / (12 * H));
const exact = { heightM: 0.3, minutes: 0 };
const passages = (amplitude: number, threshold: number, errors = exact, from = T0 - 5 * H, to = T0 + 5 * H) =>
  sillPassages(tide(amplitude), threshold, from, to, errors);

describe('passing a sill on a sinusoidal tide', () => {
  // Threshold at mean level: nominally open 3 h either side of high water. With the level 30 cm
  // lower, cos >= 0.1, that is 10 111 s: 168 whole minutes, 12 short of the 180.
  it('gives the cautious edge, the expected one and the minutes between', () => {
    const r = passages(3, 4);
    expect(r.status).toBe('windows');
    expect(r.windows).toHaveLength(1);
    const { open, close } = r.windows[0];
    expect(open.safe).toBe(T0 - 168 * M);
    expect(close.safe).toBe(T0 + 168 * M);
    expect(Math.abs(open.expected! - (T0 - 3 * H))).toBeLessThanOrEqual(2);
    expect(Math.abs(close.expected! - (T0 + 3 * H))).toBeLessThanOrEqual(2);
    expect([open.minutes, close.minutes]).toEqual([12, 12]);
    expect(r.doubtful).toEqual([]);
  });

  it('adds the error on the times of the tide', () => {
    const r = passages(3, 4, { heightM: 0.3, minutes: 10 });
    expect(r.windows[0].open.safe).toBe(T0 - 158 * M);
    expect(r.windows[0].open.minutes).toBe(22);
  });

  it('widens the error near slack water, where the level hardly moves', () => {
    // Nominal half width acos(2.6/3): 3591 s. Cautious acos(2.9/3): 1780 s, 29 whole minutes.
    const r = passages(3, 6.6);
    expect(r.windows[0].open.safe).toBe(T0 - 29 * M);
    expect(r.windows[0].open.minutes).toBe(31);
  });

  it('says never on a neap tide that does not reach, and the same sill passes on springs', () => {
    expect(passages(1, 5.6).status).toBe('never');
    expect(passages(1, 5.6).highest).toBeCloseTo(5, 3);
    expect(passages(3.5, 5.6).status).toBe('windows');
  });

  it('says doubtful when the water only just reaches, and always when it never gets too low', () => {
    const r = passages(3, 6.9);
    expect(r.status).toBe('doubtful');
    expect(r.windows).toEqual([]);
    expect(r.doubtful).toHaveLength(1);
    expect(passages(3, 0.5).status).toBe('always');
  });

  it('marks an edge cut by the period, with no minutes on it', () => {
    const r = passages(3, 4, exact, T0 - H, T0 + 5 * H);
    expect(r.windows[0].open).toEqual({ safe: T0 - H, expected: null, minutes: null, clipped: true });
    expect(r.windows[0].close.safe).toBe(T0 + 168 * M);
  });

  it('crosses midnight and the change of clocks', () => {
    const r = passages(3, 4);
    const s = sillSentence(r, fmt);
    expect(s).toMatch(/sam\. 23:12/);
    expect(s).toMatch(/dim\. 05:48/);
    expect((r.windows[0].close.safe - r.windows[0].open.safe) / M).toBe(336);
  });

  it('puts the cautious times before the computed ones', () => {
    const s = sillSentence(passages(3, 4), fmt);
    expect(s).toMatch(/sam\. 23:12.*dim\. 05:48.*sam\. 23:00.*dim\. 06:00.*12 min/);
  });

  it('words never, always and doubtful', () => {
    expect(sillSentence(passages(1, 5.6), fmt)).toMatch(/^Jamais/);
    expect(sillSentence(passages(3, 0.5), fmt)).toMatch(/^Toujours/);
    expect(sillSentence(passages(3, 6.9), fmt)).toMatch(/Incertain/);
  });
});

describe('a sill near a French port', () => {
  const settings = { draught: 1.2, margin: 0.3, sill: 5 };
  const day = (d: string) => Date.parse(`${d}T00:00:00+01:00`) / 1000;

  it('never passes on a neap tide of Brest, passes on springs', () => {
    const neap = sillAt(48.383, -4.495, settings, day('2026-01-12'), day('2026-01-13'));
    const spring = sillAt(48.383, -4.495, settings, day('2026-12-25'), day('2026-12-26'));
    if (neap.status === 'refused' || spring.status === 'refused') throw new Error('refused');
    expect(neap.status).toBe('never');
    expect(spring.status).toBe('windows');
    expect(spring.port).toMatchObject({ name: 'Brest' });
    // High water published at 05:32, 7.31 m
    const w = spring.windows[0];
    expect(w.open.safe).toBeLessThan(Date.parse('2026-12-25T05:32:00+01:00') / 1000);
    expect(w.close.safe).toBeGreaterThan(Date.parse('2026-12-25T05:32:00+01:00') / 1000);
    expect(sillSentence(spring, fmt)).toMatch(/Marée calculée à Brest/);
  });

  it('takes the errors the tide tab states, larger away from the gauge', () => {
    const brest = TIDE_PORTS.find((p) => p.name === 'Brest')!;
    expect(portErrors(brest, 0)).toEqual({ heightM: 0.3, minutes: 10 });
    const tides = placeTides(48.35, -4.6, [0], null, 0, H);
    if (tides.kind !== 'port') throw new Error(tides.kind);
    const e = portErrors(tides.port, tides.km);
    expect(tideNotes(tides)).toContain(`à ${e.minutes} min près`);
    expect(tideNotes(tides)).toContain(`à ${Math.round(e.heightM * 100)} cm près`);
  });

  it('refuses far from a port, in enclosed waters and on settings that make no sense', () => {
    const at = (lat: number, lon: number, s = settings) => sillAt(lat, lon, s, day('2026-12-25'), day('2026-12-26'));
    expect(at(43.28, 5.35)).toMatchObject({ status: 'refused', reason: 'far' });
    expect(at(47.638, -2.76)).toMatchObject({ status: 'refused', reason: 'enclosed' });
    expect(at(48.383, -4.495, { ...settings, draught: 0 })).toMatchObject({ status: 'refused', reason: 'settings' });
    expect(at(48.383, -4.495, { ...settings, sill: NaN })).toMatchObject({ status: 'refused', reason: 'settings' });
    expect(sillSentence(at(43.28, 5.35), fmt)).toMatch(/15 km/);
  });
});

describe('the settings remembered for a place', () => {
  const memory = () => {
    const map = new Map<string, string>();
    return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
  };
  const s = { draught: 1.5, margin: 0.5, sill: -0.4 };

  it('keeps, gives back and removes them', () => {
    const store = memory();
    saveSill(48.38, -4.5, s, store);
    expect(loadSill(48.38, -4.5, store)).toEqual(s);
    expect(loadSill(47, -3, store)).toBeNull();
    removeSill(48.38, -4.5, store);
    expect(loadSill(48.38, -4.5, store)).toBeNull();
  });

  it('never keeps nonsense, and tolerates a corrupt storage', () => {
    const store = memory();
    saveSill(48.38, -4.5, { ...s, draught: -1 }, store);
    expect(loadSill(48.38, -4.5, store)).toBeNull();
    for (const raw of ['{', '[]', '{"places":3}', '{"places":[null,{"k":"48.3800,-4.5000","draught":"2"}]}']) {
      store.map.set('kornog.sill.v1', raw);
      expect(loadSill(48.38, -4.5, store)).toBeNull();
      saveSill(48.38, -4.5, s, store);
      expect(loadSill(48.38, -4.5, store)).toEqual(s);
    }
    expect(() => saveSill(48.38, -4.5, s, undefined)).not.toThrow();
  });
});
