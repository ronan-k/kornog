/**
 * Too little wind for the sailor, on a passage: the smallest wind of the weather window, read along
 * the way. A light wind forbids nothing, so it is no breach of the limits; it is told beside them.
 */
import type { PassageWind, RouteNode } from './passages';

const STEP_MS = 30 * 60_000;
/** « Trop calme » from this share of the passage. */
const MOST = 0.5;

/** The wind met every half-hour from the departure to the arrival, knots; the unknown ones left out. */
export function windsAlong(nodes: RouteNode[], wind: PassageWind): number[] {
  const out: number[] = [];
  if (nodes.length < 2) return out;
  const [t0, t1] = [nodes[0].tMs, nodes[nodes.length - 1].tMs];
  const n = Math.max(2, Math.ceil((t1 - t0) / STEP_MS));
  let i = 1;
  for (let k = 0; k <= n; k++) {
    const t = t0 + ((t1 - t0) * k) / n;
    while (i < nodes.length - 1 && nodes[i].tMs < t) i++;
    const [a, b] = [nodes[i - 1], nodes[i]];
    const f = b.tMs > a.tMs ? Math.min(1, Math.max(0, (t - a.tMs) / (b.tMs - a.tMs))) : 0;
    const w = wind({ lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f }, t, (a.distKm ?? 0) + ((b.distKm ?? 0) - (a.distKm ?? 0)) * f);
    if (w && Number.isFinite(w.twsKn)) out.push(w.twsKn);
  }
  return out;
}

export function mostlyCalm(windsKn: number[] | undefined, minKn: number | undefined): boolean {
  if (!windsKn?.length || !minKn) return false;
  return windsKn.filter((w) => w < minKn - 1e-6).length / windsKn.length > MOST;
}
