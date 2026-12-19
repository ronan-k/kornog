/**
 * Thermodynamics for the sounding diagram. Pure functions, no DOM.
 *
 * Units: pressure in hPa, temperature and dew point in °C at the API surface (kelvin inside),
 * mixing ratio in kg/kg, energy in J/kg.
 *
 * Constants and the moist lapse rate follow MetPy (Unidata), so its published test values
 * can serve as references: Rd = 287.047 J/(kg·K), cp = 1004.666 J/(kg·K),
 * ε = Mw/Md = 0.62196, Lv = 2.50084 × 10⁶ J/kg (latent heat of vaporisation, no ice phase).
 */

export const RD = 287.04749097718457;
export const CP_D = 1004.6662184201462;
export const KAPPA = RD / CP_D;
export const EPSILON = 0.6219569100577033;
export const LV = 2.50084e6;
export const ZERO_C = 273.15;

const K = (c: number) => c + ZERO_C;
const C = (k: number) => k - ZERO_C;

/**
 * Saturation vapour pressure over liquid water (hPa), Bolton (1980) eq. 10:
 * es = 6.112 · exp(17.67 T / (T + 243.5)), T in °C. Accurate to 0.1 % between −35 and 35 °C.
 */
export function saturationVapourPressure(tC: number): number {
  return 6.112 * Math.exp((17.67 * tC) / (tC + 243.5));
}

/** Dew point (°C) for a vapour pressure e (hPa): Bolton's formula solved for T. */
export function dewPointFromVapourPressure(e: number): number {
  const x = Math.log(e / 6.112);
  return (243.5 * x) / (17.67 - x);
}

/** Mixing ratio (kg/kg) of a vapour pressure e at total pressure p: w = ε e / (p − e). */
export function mixingRatio(e: number, p: number): number {
  return (EPSILON * e) / (p - e);
}

/** Saturation mixing ratio (kg/kg) at temperature tC (°C) and pressure p (hPa). */
export function saturationMixingRatio(tC: number, p: number): number {
  return mixingRatio(saturationVapourPressure(tC), p);
}

/** Vapour pressure (hPa) of air with mixing ratio w at pressure p: e = p w / (ε + w). */
export function vapourPressure(w: number, p: number): number {
  return (p * w) / (EPSILON + w);
}

/** Temperature (°C) at which air at pressure p is saturated with mixing ratio w (mixing-ratio lines). */
export function temperatureAtMixingRatio(w: number, p: number): number {
  return dewPointFromVapourPressure(vapourPressure(w, p));
}

/** Potential temperature (K): θ = T (1000 / p)^κ, Poisson's equation. */
export function potentialTemperature(tC: number, p: number): number {
  return K(tC) * Math.pow(1000 / p, KAPPA);
}

/** Temperature (°C) on the dry adiabat of potential temperature θ (K) at pressure p: T = θ (p / 1000)^κ. */
export function dryAdiabatTemperature(thetaK: number, p: number): number {
  return C(thetaK * Math.pow(p / 1000, KAPPA));
}

/** Virtual temperature (K) of air at tK with mixing ratio w: Tv = T (w + ε) / (ε (1 + w)). */
export function virtualTemperature(tK: number, w: number): number {
  return (tK * (w + EPSILON)) / (EPSILON * (1 + w));
}

export interface Lcl {
  pressure: number;
  temperature: number;
}

/**
 * Lifting condensation level of a parcel (T, Td) at pressure p, found iteratively as in MetPy:
 * the parcel keeps its mixing ratio w while rising dry-adiabatically; the LCL is where its
 * temperature meets the dew point of w, i.e. the fixed point of p = p0 · (Td(p, w) / T0)^(1/κ).
 */
export function lcl(tC: number, tdC: number, p0: number): Lcl {
  const w = saturationMixingRatio(tdC, p0);
  const t0 = K(tC);
  let p = p0;
  for (let i = 0; i < 50; i++) {
    const td = K(dewPointFromVapourPressure(vapourPressure(w, p)));
    const next = p0 * Math.pow(Math.min(td / t0, 1), 1 / KAPPA);
    if (Math.abs(next - p) < 1e-6) {
      p = next;
      break;
    }
    p = next;
  }
  return { pressure: p, temperature: C(t0 * Math.pow(p / p0, KAPPA)) };
}

/**
 * Pseudo-adiabatic lapse rate dT/dp (K/hPa) of saturated air at p (hPa), tK (K):
 * dT/dp = (1/p) · (Rd T + Lv rs) / (cp + Lv² rs ε / (Rd T²))   (Bakhshaii & Stull 2013; MetPy moist_lapse).
 */
export function moistLapseRate(p: number, tK: number): number {
  const rs = saturationMixingRatio(C(tK), p);
  return ((RD * tK + LV * rs) / (CP_D + (LV * LV * rs * EPSILON) / (RD * tK * tK))) / p;
}

/** One classic fourth-order Runge–Kutta integration of dT/dp from (p, t) over h hPa. */
function rk4(p: number, tK: number, h: number): number {
  const k1 = moistLapseRate(p, tK);
  const k2 = moistLapseRate(p + h / 2, tK + (h / 2) * k1);
  const k3 = moistLapseRate(p + h / 2, tK + (h / 2) * k2);
  const k4 = moistLapseRate(p + h, tK + h * k3);
  return tK + (h / 6) * (k1 + 2 * k2 + 2 * k3 + k4);
}

/** Integrate the pseudo-adiabat from (from, tK) to `to` in steps of at most 2 hPa. */
function integrate(from: number, tK: number, to: number): number {
  const n = Math.max(1, Math.ceil(Math.abs(to - from) / 2));
  const h = (to - from) / n;
  let p = from;
  let t = tK;
  for (let i = 0; i < n; i++) {
    t = rk4(p, t, h);
    p += h;
  }
  return t;
}

/**
 * Temperatures (°C) along the pseudo-adiabat through (tC, p0), at each of `pressures` (any order),
 * integrated with RK4. Results follow the order of `pressures`.
 */
export function moistAdiabat(tC: number, p0: number, pressures: readonly number[]): number[] {
  const out = new Array<number>(pressures.length);
  const idx = pressures.map((_, i) => i);
  const up = idx.filter((i) => pressures[i] <= p0).sort((a, b) => pressures[b] - pressures[a]);
  const down = idx.filter((i) => pressures[i] > p0).sort((a, b) => pressures[a] - pressures[b]);
  for (const side of [up, down]) {
    let p = p0;
    let t = K(tC);
    for (const i of side) {
      t = integrate(p, t, pressures[i]);
      p = pressures[i];
      out[i] = C(t);
    }
  }
  return out;
}

export interface Parcel {
  lcl: Lcl;
  /** Parcel temperature (°C) at each requested pressure. */
  temperatures: number[];
  /** Parcel mixing ratio (kg/kg) at each requested pressure: constant below the LCL, saturated above. */
  mixingRatios: number[];
}

/**
 * Path of a parcel lifted from (tC, tdC, p0): dry adiabat up to the LCL, then pseudo-adiabat.
 */
export function parcelProfile(tC: number, tdC: number, p0: number, pressures: readonly number[]): Parcel {
  const base = lcl(tC, tdC, p0);
  const theta = potentialTemperature(tC, p0);
  const w0 = saturationMixingRatio(tdC, p0);
  const moistIdx = pressures.map((p, i) => (p < base.pressure ? i : -1)).filter((i) => i >= 0);
  const moist = moistAdiabat(base.temperature, base.pressure, moistIdx.map((i) => pressures[i]));
  const temperatures = pressures.map((p) => dryAdiabatTemperature(theta, p));
  moistIdx.forEach((i, j) => (temperatures[i] = moist[j]));
  const mixingRatios = pressures.map((p, i) => (p < base.pressure ? saturationMixingRatio(temperatures[i], p) : w0));
  return { lcl: base, temperatures, mixingRatios };
}

export interface EnvLevel {
  p: number;
  t: number;
  td: number;
}

export interface BuoyancySample {
  p: number;
  /** Environment temperature (°C). */
  env: number;
  /** Parcel temperature (°C). */
  parcel: number;
  /** Virtual temperature excess of the parcel (K). */
  b: number;
}

export interface CapeCin {
  /** Convective available potential energy (J/kg, ≥ 0). */
  cape: number;
  /** Convective inhibition (J/kg, ≤ 0). */
  cin: number;
  lcl: Lcl;
  /** Level of free convection (hPa), null when the parcel never becomes buoyant. */
  lfc: number | null;
  /** Equilibrium level (hPa), the top of the profile when the parcel is still buoyant there. */
  el: number | null;
  /** Fine-grained samples from the surface to the top, for shading. */
  samples: BuoyancySample[];
}

/** Linear interpolation in ln p of a profile sorted by decreasing pressure. */
export function interpolateLogP(levels: readonly { p: number }[], values: readonly number[], p: number): number {
  const n = levels.length;
  if (p >= levels[0].p) return values[0];
  if (p <= levels[n - 1].p) return values[n - 1];
  let i = 0;
  while (i < n - 2 && levels[i + 1].p > p) i++;
  const a = Math.log(levels[i].p);
  const b = Math.log(levels[i + 1].p);
  const f = (Math.log(p) - a) / (b - a);
  return values[i] + f * (values[i + 1] - values[i]);
}

/**
 * Surface-based CAPE and CIN. The parcel starts at the first level (the surface).
 * Buoyancy uses virtual temperatures; energy = Rd ∫ (Tv,parcel − Tv,env) d ln p, integrated with
 * the trapezoid rule on a grid of about 2 hPa. CAPE is the positive area between the LFC and the
 * equilibrium level; CIN the negative area between the surface and the LFC. With no LFC both are 0.
 * `levels` must be sorted by decreasing pressure, without missing values.
 */
export function capeCin(levels: readonly EnvLevel[]): CapeCin {
  const sfc = levels[0];
  const top = levels[levels.length - 1].p;
  const grid: number[] = [];
  for (let p = sfc.p; p > top; p -= 2) grid.push(p);
  for (const l of levels) if (!grid.includes(l.p)) grid.push(l.p);
  grid.sort((a, b) => b - a);

  const ts = levels.map((l) => l.t);
  const tds = levels.map((l) => l.td);
  const parcel = parcelProfile(sfc.t, sfc.td, sfc.p, grid);
  const samples: BuoyancySample[] = grid.map((p, i) => {
    const env = interpolateLogP(levels, ts, p);
    const envTd = interpolateLogP(levels, tds, p);
    const tvEnv = virtualTemperature(K(env), saturationMixingRatio(envTd, p));
    const tvParcel = virtualTemperature(K(parcel.temperatures[i]), parcel.mixingRatios[i]);
    return { p, env, parcel: parcel.temperatures[i], b: tvParcel - tvEnv };
  });

  // Crossing pressure between two samples, interpolated in ln p
  const cross = (a: BuoyancySample, c: BuoyancySample) => {
    const f = a.b / (a.b - c.b);
    return Math.exp(Math.log(a.p) + f * (Math.log(c.p) - Math.log(a.p)));
  };

  let lfc: number | null = null;
  let lfcIndex = -1;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.p > parcel.lcl.pressure || s.b <= 0) continue;
    const prev = samples[i - 1];
    lfc = prev && prev.b <= 0 && prev.p <= parcel.lcl.pressure ? cross(prev, s) : Math.min(s.p, parcel.lcl.pressure);
    lfcIndex = i;
    break;
  }
  if (lfc === null) return { cape: 0, cin: 0, lcl: parcel.lcl, lfc: null, el: null, samples };

  let el: number = top;
  for (let i = samples.length - 1; i > lfcIndex; i--) {
    if (samples[i - 1].b > 0 && samples[i].b <= 0) {
      el = cross(samples[i - 1], samples[i]);
      break;
    }
  }

  let cape = 0;
  let cin = 0;
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const c = samples[i + 1];
    const area = (RD * (a.b + c.b) * Math.log(a.p / c.p)) / 2;
    const mid = (a.p + c.p) / 2;
    if (mid >= lfc) {
      if (area < 0) cin += area;
    } else if (mid >= el && area > 0) {
      cape += area;
    }
  }
  return { cape, cin, lcl: parcel.lcl, lfc, el, samples };
}
