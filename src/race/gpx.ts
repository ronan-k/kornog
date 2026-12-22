/** Reading a GPX track from any device or app. The file never leaves the browser. */
import type { TrackPoint } from '../tools/logbook';

export type GpxResult = { ok: true; name: string; points: TrackPoint[] } | { ok: false; error: string };

export const MAX_GPX_BYTES = 30_000_000;

export function parseGpx(text: string): GpxResult {
  if (text.length > MAX_GPX_BYTES) return { ok: false, error: 'Fichier trop volumineux (30 Mo au plus).' };
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length || doc.documentElement?.localName !== 'gpx') return { ok: false, error: 'Ce fichier n’est pas un GPX lisible.' };
  const all = (el: Document | Element, name: string) => Array.from(el.getElementsByTagNameNS('*', name));
  const nodes = all(doc, 'trkpt');
  if (!nodes.length) return { ok: false, error: 'Ce GPX ne contient pas de trace (il n’a peut-être que des points ou une route).' };
  const points: TrackPoint[] = [];
  for (const n of nodes) {
    const lat = Number.parseFloat(n.getAttribute('lat') ?? '');
    const lon = Number.parseFloat(n.getAttribute('lon') ?? '');
    const t = Date.parse(all(n, 'time')[0]?.textContent?.trim() ?? '');
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && Number.isFinite(t)) points.push({ lat, lon, t });
  }
  if (points.length < 2) return { ok: false, error: 'Cette trace n’a pas d’heures : sans elles, ni vitesse ni comparaison.' };
  points.sort((a, b) => a.t - b.t);
  const trk = all(doc, 'trk')[0];
  const name = trk ? Array.from(trk.children).find((c) => c.localName === 'name')?.textContent?.trim() : '';
  return { ok: true, name: name || 'Trace importée', points: points.filter((p, i) => i === 0 || p.t > points[i - 1].t) };
}
