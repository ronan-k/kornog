/**
 * Distance from the drawn coastline along a path, measured on the land mask, and the stretches
 * where the clearance asked for could not be kept. A cell is land as soon as part of it is, so the
 * true distance to the coastline is this one or more. It says nothing of rocks or shoals.
 */
import { samplePolyline, type LatLon } from '../geo';
import { cellKm, gridXY, LAND, type LandGrid } from './land-grid';

export interface Reduced {
  /** Where the stretch starts and ends, km along the path. */
  fromKm: number;
  toKm: number;
  /** Closest distance to the coast in it, km. */
  minKm: number;
}

/** Stretches closer to one another than this are told as one, km. */
const JOIN_KM = 1;

/** Distance from a point to the nearest land cell, km, at most `maxKm`. */
export function shoreDistance(g: LandGrid, p: LatLon, maxKm: number): number {
  const { x, y } = gridXY(g, p);
  const km = cellKm(g, p.lat);
  const r = Math.ceil(maxKm / km);
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  let best = Infinity;
  for (let j = Math.max(0, cy - r); j <= Math.min(g.h - 1, cy + r); j++) {
    const dy = Math.max(j - y, 0, y - j - 1);
    if (dy >= best || dy * km >= maxKm) continue;
    for (let i = Math.max(0, cx - r); i <= Math.min(g.w - 1, cx + r); i++) {
      if (g.cells[j * g.w + i] !== LAND) continue;
      best = Math.min(best, Math.hypot(Math.max(i - x, 0, x - i - 1), dy));
    }
  }
  return Math.min(maxKm, best * km);
}

/** Where the path comes closer to the coast than `marginKm`, in order. */
export function reducedStretches(g: LandGrid, path: LatLon[], marginKm: number): Reduced[] {
  const out: Reduced[] = [];
  const step = Math.max(0.05, cellKm(g, path[0].lat) / 2);
  for (const p of samplePolyline(path, step)) {
    const d = shoreDistance(g, p, marginKm);
    if (d >= marginKm) continue;
    const last = out[out.length - 1];
    if (last && p.distKm - last.toKm <= JOIN_KM) {
      last.toKm = p.distKm;
      last.minKm = Math.min(last.minKm, d);
    } else out.push({ fromKm: p.distKm, toKm: p.distKm, minKm: d });
  }
  return out;
}
