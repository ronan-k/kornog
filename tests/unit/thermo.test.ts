import { describe, expect, it } from 'vitest';
import fixture from '../fixtures/skewt/ecmwf-lyon.json';
import {
  saturationVapourPressure,
  lcl,
  moistAdiabat,
  parcelProfile,
  capeCin,
  type EnvLevel
} from '../../src/panels/skewt/thermo';
import { LoadingTracker } from '../../src/ui/loading-bar';
import { renderSounding, extractSounding, type ForecastResponse } from '../../src/panels/skewt/skewt';
import type { AppContext } from '../../src/app';
import { DEFAULT_SETTINGS } from '../../src/state/settings';

describe('thermodynamics', () => {
  it('saturation vapour pressure at 20 °C is about 23.4 hPa', () => {
    expect(Math.abs(saturationVapourPressure(20) - 23.4)).toBeLessThanOrEqual(0.2);
  });

  it('LCL for T = 25 °C, Td = 15 °C at 1000 hPa is about 870 hPa', () => {
    const r = lcl(25, 15, 1000);
    expect(Math.abs(r.pressure - 870)).toBeLessThanOrEqual(10);
    // At the LCL the parcel temperature equals its dew point, a few degrees above 13 °C.
    expect(r.temperature).toBeGreaterThan(12);
    expect(r.temperature).toBeLessThan(15);
  });

  it('LCL matches the MetPy reference (1000 hPa, 30 °C, 20 °C gives 864.2 hPa, 17.66 °C)', () => {
    const r = lcl(30, 20, 1000);
    expect(Math.abs(r.pressure - 864.2)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.temperature - 17.66)).toBeLessThanOrEqual(0.2);
  });

  /*
   * The brief expected about −22 °C at 500 hPa. MetPy's reference test (tests/calc/test_thermo.py,
   * test_moist_lapse) integrates the same pseudo-adiabat from 293 K at 1000 hPa and expects
   * 284.64 K at 800 hPa, 272.80 K at 600 hPa, 264.41 K at 500 hPa (−8.7 °C) and 252.88 K at 400 hPa.
   * −22 °C at 500 hPa is the pseudo-adiabat of a parcel starting near 14 °C, so the reference wins.
   */
  it('moist adiabat from 20 °C at 1000 hPa reaches about −8.7 °C at 500 hPa (MetPy reference)', () => {
    const [t800, t600, t500, t400] = moistAdiabat(19.85, 1000, [800, 600, 500, 400]);
    expect(Math.abs(t800 - (284.64 - 273.15))).toBeLessThanOrEqual(0.3);
    expect(Math.abs(t600 - (272.8 - 273.15))).toBeLessThanOrEqual(0.3);
    expect(Math.abs(t500 - (264.41 - 273.15))).toBeLessThanOrEqual(2);
    expect(Math.abs(t400 - (252.88 - 273.15))).toBeLessThanOrEqual(0.5);
  });

  it('parcel follows the dry adiabat below the LCL and is saturated above', () => {
    const p = parcelProfile(25, 15, 1000, [1000, 950, 900, 850, 700, 500]);
    expect(p.lcl.pressure).toBeGreaterThan(850);
    // Dry adiabat from 25 °C at 1000 hPa to 950 hPa: 298.15 × 0.95^κ − 273.15 ≈ 20.8 °C
    expect(Math.abs(p.temperatures[1] - 20.8)).toBeLessThanOrEqual(0.2);
    // Above the LCL it cools more slowly than the dry adiabat (about 9.8 K/km)
    expect(p.temperatures[4]).toBeGreaterThan(-5);
  });

  const unstable: EnvLevel[] = [
    { p: 1000, t: 30, td: 22 },
    { p: 925, t: 24, td: 18 },
    { p: 850, t: 19, td: 12 },
    { p: 700, t: 7, td: -2 },
    { p: 500, t: -10, td: -25 },
    { p: 400, t: -21, td: -38 },
    { p: 300, t: -36, td: -50 },
    { p: 250, t: -46, td: -60 },
    { p: 200, t: -54, td: -70 },
    { p: 150, t: -60, td: -78 },
    { p: 100, t: -64, td: -85 }
  ];
  const stable: EnvLevel[] = [
    { p: 1000, t: 5, td: -5 },
    { p: 925, t: 9, td: -10 },
    { p: 850, t: 12, td: -15 },
    { p: 700, t: 4, td: -25 },
    { p: 500, t: -12, td: -40 },
    { p: 300, t: -38, td: -60 },
    { p: 200, t: -52, td: -70 },
    { p: 100, t: -58, td: -85 }
  ];

  it('CAPE of a clearly unstable profile is large and positive', () => {
    const r = capeCin(unstable);
    expect(r.cape).toBeGreaterThan(1000);
    expect(r.lfc).not.toBeNull();
    expect(r.el).not.toBeNull();
    expect(r.el!).toBeLessThan(r.lfc!);
  });

  it('CAPE of a stable profile is about zero', () => {
    const r = capeCin(stable);
    expect(r.cape).toBeLessThan(1);
    expect(r.lfc).toBeNull();
  });
});

function fakeContext(data: unknown): AppContext {
  return {
    settings: { get: () => DEFAULT_SETTINGS },
    client: { get: async () => ({ data, stale: false, fetchedAt: Date.now() }) },
    notices: { rateLimited: () => undefined },
    loading: new LoadingTracker(),
    announce: () => undefined
  } as unknown as AppContext;
}

describe('sounding from model data', () => {
  const data = fixture as unknown as ForecastResponse;
  const index = 1;
  const psfc = data.hourly.surface_pressure[index] as number;
  const expectedLevels = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200, 150, 100].filter(
    (p) => p < psfc && data.hourly[`temperature_${p}hPa`]?.[index] != null
  );

  it('fixture really lacks 975/950/900/800 hPa (ECMWF IFS)', () => {
    for (const p of [975, 950, 900, 800]) expect(data.hourly[`temperature_${p}hPa`][index]).toBeNull();
  });

  it('skips null and below-ground levels', () => {
    const s = extractSounding(data, index)!;
    expect(s.levels.map((l) => l.p)).toEqual(expectedLevels);
    expect(s.surface.p).toBe(psfc);
  });

  it('draws one continuous temperature trace through the remaining levels', async () => {
    const host = document.createElement('div');
    await renderSounding(fakeContext(data), host, { lat: 45.76, lon: 4.84, time: new Date(data.hourly.time[index] * 1000) });
    const d = host.querySelector('path[data-trace="temperature"]')?.getAttribute('d') ?? '';
    expect(d.match(/M/g)?.length).toBe(1);
    // Surface point plus every remaining level
    expect(d.match(/L/g)?.length).toBe(expectedLevels.length);
    const dew = host.querySelector('path[data-trace="dewpoint"]')?.getAttribute('d') ?? '';
    expect(dew.match(/M/g)?.length).toBe(1);
  });
});
