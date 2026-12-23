/** A name for a place opened by its coordinates: the favourite, home port or tide port close by. */
import { L } from '../i18n';
import { TIDE_PORTS } from './tide-ports';

interface Named {
  name: string;
  lat: number;
  lon: number;
}

const NEAR_KM = 2;
const KM_PER_DEG = 111.2;

/** « d’Audierne », « du Palais », « des Sables », « de Brest ». */
function de(name: string): string {
  if (/^Le /.test(name)) return `du ${name.slice(3)}`;
  if (/^Les /.test(name)) return `des ${name.slice(4)}`;
  return /^[aeiouyhàâäéèêëîïôöùûü]/i.test(name) ? `d’${name}` : `de ${name}`;
}

/** Names that would say nothing: coordinates, « Ma position ». */
const EMPTY = /^[\d−-].*°|^(Ma position|My position)$/;
const ALREADY = /^(Près d|Near )/;

/** `mine`: the sailor's own places, preferred to a port as close. Null when nothing is within 2 km. */
export function nearName(lat: number, lon: number, mine: readonly Named[]): string | null {
  let best: Named | null = null;
  let bestKm = NEAR_KM;
  for (const p of [...mine.filter((m) => !EMPTY.test(m.name)), ...TIDE_PORTS]) {
    const km = Math.hypot((p.lat - lat) * KM_PER_DEG, (p.lon - lon) * KM_PER_DEG * Math.cos((lat * Math.PI) / 180));
    if (km < bestKm) [best, bestKm] = [p, km];
  }
  if (!best) return null;
  if (ALREADY.test(best.name)) return best.name;
  return L(`Près ${de(best.name)}`, `Near ${best.name}`);
}
