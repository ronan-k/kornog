/**
 * Solar elevation (NOAA simplified algorithm, accurate to ~0.1°), used to shade night on the
 * timeline for the place at the centre of the map.
 */
const RAD = Math.PI / 180;

export function solarElevation(date: Date, lat: number, lon: number): number {
  const jd = date.getTime() / 86_400_000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const epsilon = (23.439 - 0.0000004 * n) * RAD;
  const decl = Math.asin(Math.sin(epsilon) * Math.sin(lambda));
  const ra = Math.atan2(Math.cos(epsilon) * Math.sin(lambda), Math.cos(lambda));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
  const lst = gmst * 15 + lon;
  const ha = (lst * RAD - ra) % (2 * Math.PI);
  const el = Math.asin(Math.sin(lat * RAD) * Math.sin(decl) + Math.cos(lat * RAD) * Math.cos(decl) * Math.cos(ha));
  return el / RAD;
}

/** Night intervals [start, end] (ms) within [from, to], sampled every 10 minutes. */
export function nightIntervals(from: number, to: number, lat: number, lon: number): [number, number][] {
  const out: [number, number][] = [];
  const step = 10 * 60_000;
  let start: number | null = null;
  for (let t = from; t <= to + step; t += step) {
    const night = solarElevation(new Date(t), lat, lon) < -0.833;
    if (night && start === null) start = t;
    if (!night && start !== null) {
      out.push([start, Math.min(t, to)]);
      start = null;
    }
  }
  if (start !== null) out.push([start, to]);
  return out;
}
