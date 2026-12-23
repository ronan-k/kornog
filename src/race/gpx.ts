/** Reading a GPX track from any device or app. The file never leaves the browser. */
import { L } from '../i18n';
import type { TrackPoint } from '../tools/logbook';

/** `named`: false when the file gives no name. */
export type GpxResult = { ok: true; name: string; named: boolean; points: TrackPoint[] } | { ok: false; error: string };

export const MAX_GPX_BYTES = 30_000_000;

export const TOO_LARGE: { ok: false; error: string } = { ok: false, error: L('Fichier trop volumineux (30 Mo au plus).', 'File too large (30 MB at most).') };

export function parseGpx(text: string): GpxResult {
  if (text.length > MAX_GPX_BYTES) return TOO_LARGE;
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length || doc.documentElement?.localName !== 'gpx') return { ok: false, error: L('Ce fichier n’est pas un GPX lisible.', 'This file is not a readable GPX.') };
  const all = (el: Document | Element, name: string) => Array.from(el.getElementsByTagNameNS('*', name));
  const nodes = all(doc, 'trkpt');
  if (!nodes.length) return { ok: false, error: L('Ce GPX ne contient pas de trace (il n’a peut-être que des points ou une route).', 'This GPX holds no track (perhaps only waypoints or a route).') };
  const points: TrackPoint[] = [];
  for (const n of nodes) {
    const lat = Number.parseFloat(n.getAttribute('lat') ?? '');
    const lon = Number.parseFloat(n.getAttribute('lon') ?? '');
    const t = Date.parse(all(n, 'time')[0]?.textContent?.trim() ?? '');
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && Number.isFinite(t)) points.push({ lat, lon, t });
  }
  if (points.length < 2) return { ok: false, error: L('Cette trace n’a pas d’heures : sans elles, ni vitesse ni comparaison.', 'This track has no times: without them, neither speed nor comparison.') };
  points.sort((a, b) => a.t - b.t);
  const trk = all(doc, 'trk')[0];
  const name = trk ? Array.from(trk.children).find((c) => c.localName === 'name')?.textContent?.trim() : '';
  return { ok: true, named: Boolean(name), name: name || L('Trace importée', 'Imported track'), points: points.filter((p, i) => i === 0 || p.t > points[i - 1].t) };
}
