/**
 * Tidal streams in the narrows of Brittany and the Channel Islands, from the Shom's open atlas. The
 * ocean model behind the current layer has cells of several kilometres: it shows a fraction of a
 * knot where these run at several.
 */
import { NARROWS, type Narrows } from './stream-atlas';
import { TIDE_PORTS } from './tide-ports';
import { coefficientAt, portExtremes } from './tides';

const HOUR = 3600;
const RAD = Math.PI / 180;

export interface Stream {
  t: number;
  /** m/s */
  speed: number;
  /** Where it sets to, degrees. */
  to: number;
}

/** The nearest narrows whose reach covers the place. */
export function narrowsNear(lat: number, lon: number): Narrows | null {
  let best: Narrows | null = null;
  let bestKm = Infinity;
  for (const n of NARROWS) {
    const km = Math.hypot((lat - n.lat) * 111.2, (lon - n.lon) * 111.2 * Math.cos(n.lat * RAD));
    if (km <= n.reachKm && km < bestKm) {
      best = n;
      bestKm = km;
    }
  }
  return best;
}

/** East and north components (cm/s) at an hour from −6 to +6 around high water. */
function component(series: [number, number][], hour: number): [number, number] {
  const x = Math.max(0, Math.min(12, hour + 6));
  const i = Math.min(11, Math.floor(x));
  const k = x - i;
  return [0, 1].map((c) => series[i][c] * (1 - k) + series[i + 1][c] * k) as [number, number];
}

interface High {
  t: number;
  coefficient: number | null;
}
/** High waters of a port around a six-hour slot: a chart asks for the same ones a hundred times. */
const highs = new Map<string, High[]>();
function highWaters(name: string, t: number): High[] {
  const slot = Math.floor(t / (6 * HOUR));
  const key = `${name} ${slot}`;
  let list = highs.get(key);
  if (!list) {
    const port = TIDE_PORTS.find((p) => p.name === name)!;
    list = portExtremes(port, (slot - 2) * 6 * HOUR, (slot + 3) * 6 * HOUR)
      .filter((e) => e.kind === 'high')
      .map((e) => ({ t: e.t, coefficient: coefficientAt(port.lat, port.lon, e.t) }));
    if (highs.size > 100) highs.clear();
    highs.set(key, list);
  }
  return list;
}

/** Stream at a time, from the atlas's neap (45) and spring (95) tides; null without figures. */
export function streamAt(n: Narrows, t: number): Stream | null {
  if (!n.atlas) return null;
  const { port, neap, spring } = n.atlas;
  const high = highWaters(port, t).reduce<High | null>((a, b) => (a && Math.abs(a.t - t) <= Math.abs(b.t - t) ? a : b), null);
  if (!high || high.coefficient === null) return null;
  const hour = (t - high.t) / HOUR;
  const k = (high.coefficient - 45) / 50;
  const a = component(neap, hour);
  const b = component(spring, hour);
  const east = (a[0] + (b[0] - a[0]) * k) / 100;
  const north = (a[1] + (b[1] - a[1]) * k) / 100;
  return { t, speed: Math.hypot(east, north), to: ((Math.atan2(east, north) / RAD) % 360 + 360) % 360 };
}

/** When the stream is weakest between two times: about every six hours, as it turns. */
export function weakestStreams(n: Narrows, from: number, to: number): Stream[] {
  const out: Stream[] = [];
  const first = Math.ceil(from / 600) * 600;
  let a = streamAt(n, first - 600);
  let b = streamAt(n, first);
  for (let t = first; t < to; t += 600) {
    const c = streamAt(n, t + 600);
    if (a && b && c && b.speed < a.speed && b.speed <= c.speed) {
      // A dip of the interpolation between two hours is not a turn
      const last = out[out.length - 1];
      if (last && b.t - last.t < 3 * HOUR) {
        if (b.speed < last.speed) out[out.length - 1] = b;
      } else out.push(b);
    }
    a = b;
    b = c;
  }
  return out;
}

/** The strongest stream between two times, to the nearest ten minutes. */
export function strongestStream(n: Narrows, from: number, to: number): Stream | null {
  let best: Stream | null = null;
  for (let t = Math.ceil(from / 600) * 600; t < to; t += 600) {
    const s = streamAt(n, t);
    if (s && (!best || s.speed > best.speed)) best = s;
  }
  return best;
}
