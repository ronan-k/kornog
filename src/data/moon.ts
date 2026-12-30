/** The moon of a place, computed on the device by Almanac (https://openwaters.io/sky/), MIT. */
import { moonEvents, moonIllumination } from '@openwaters/almanac';
import { L } from '../i18n';

export interface Moon {
  name: string;
  /** Lit share of the disc, percent. */
  lit: number;
  /** Next rise and set within 24 hours, unix seconds; null when there is none. */
  rise: number | null;
  set: number | null;
}

/** Phase from 0 (new) through 0.5 (full), in eight names; the four exact ones hold about a day each. */
export function moonName(phase: number): string {
  const near = (p: number) => Math.min(Math.abs(phase - p), 1 - Math.abs(phase - p)) < 0.02;
  if (near(0)) return L('nouvelle lune', 'new moon');
  if (near(0.25)) return L('premier quartier', 'first quarter');
  if (near(0.5)) return L('pleine lune', 'full moon');
  if (near(0.75)) return L('dernier quartier', 'last quarter');
  if (phase < 0.25) return L('premier croissant', 'waxing crescent');
  if (phase < 0.5) return L('gibbeuse croissante', 'waxing gibbous');
  if (phase < 0.75) return L('gibbeuse décroissante', 'waning gibbous');
  return L('dernier croissant', 'waning crescent');
}

export function moonAt(lat: number, lon: number, now: number): Moon {
  const from = new Date(now * 1000);
  const events = moonEvents(from, new Date((now + 86_400) * 1000), { latitudeDeg: lat, longitudeDeg: lon });
  const next = (kind: 'rise' | 'set') => {
    const e = events.find((x) => x.kind === kind);
    return e ? Math.round(e.time.getTime() / 1000) : null;
  };
  const { phase, fraction } = moonIllumination(from);
  return { name: moonName(phase), lit: Math.round(fraction * 100), rise: next('rise'), set: next('set') };
}
