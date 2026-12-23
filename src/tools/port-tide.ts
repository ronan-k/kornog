/**
 * The tide at both ends of a route, and what it means for getting in or out. Kornog does not know
 * which ports have a sill, a gate or dry out: near low water it asks the sailor to check, and speaks
 * of a passage only with the sill they typed themself.
 *
 * « Near low water » is the lowest eighth of a tide of two metres or more: a little over an hour on
 * each side of low water, about one hour in five. Wider, half of all passages would carry the line and
 * nobody would read it; the height of the tide is given beside the hour in every case. Under two metres
 * of range, low water takes away less than a cruiser's draught.
 */
import { L, LOCALE } from '../i18n';
import { enclosedWater, nearestPort, portExtremes, tidalLevel } from '../data/tides';
import type { TideExtreme } from '../data/turning-points';
import { formatValue, type UnitPrefs } from '../data/units';
import { haversine, type LatLon } from './geo';
import { sillAt, sillNear } from './sill';

const HOUR = 3600;
const LOW_SHARE = 1 / 8;
const SMALL_RANGE_M = 2;
/** Farther than this from where it was typed, a sill may be that of another basin of the port. */
const SAME_BASIN_KM = 0.2;

const hm = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
const dayHm = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const tied = (s: string) => s.replace(/\s/g, '\u00a0');
const metres = (m: number, units: UnitPrefs) => tied(formatValue(m, 'waveHeight', units));

export interface PortTide {
  atMs: number;
  /** Above chart datum, metres. */
  heightM: number;
  /** The high or low water nearest to that hour. */
  near: TideExtreme;
  /** In the lowest eighth of a tide large enough to matter. */
  low: boolean;
}

/** The predicted tide of the port close by; null where none is known. */
export function portTide(p: LatLon, atMs: number): PortTide | null {
  const found = enclosedWater(p.lat, p.lon) ? null : nearestPort(p.lat, p.lon);
  if (!found) return null;
  const t = atMs / 1000;
  const list = portExtremes(found.port, t - 14 * HOUR, t + 14 * HOUR);
  const next = list.findIndex((e) => e.t > t);
  if (next < 1) return null;
  const pair = [list[next - 1], list[next]];
  const [low, high] = [...pair].sort((a, b) => a.h - b.h);
  const heightM = tidalLevel(found.port, t) + found.port.meanLevel;
  return { atMs, heightM, near: t - pair[0].t <= pair[1].t - t ? pair[0] : pair[1], low: high.h - low.h >= SMALL_RANGE_M && heightM <= low.h + LOW_SHARE * (high.h - low.h) };
}

/** Day given only when it is not that of the hour spoken of. */
const clock = (t: number, atMs: number) => tied((new Date(t * 1000).toDateString() === new Date(atMs).toDateString() ? hm : dayHm).format(t * 1000));

/** « marée 1,0 m, basse mer 12:14 (0,8 m) » */
export function tideWords(tide: PortTide, units: UnitPrefs): string {
  const { near } = tide;
  const name = near.kind === 'high' ? L('pleine mer', 'high water') : L('basse mer', 'low water');
  return L(`marée ${metres(tide.heightM, units)}, ${name} ${clock(near.t, tide.atMs)} (${metres(near.h, units)})`, `tide ${metres(tide.heightM, units)}, ${name} ${clock(near.t, tide.atMs)} (${metres(near.h, units)})`);
}

export interface PortAccess {
  /** low: to be checked by the sailor; shut and open: judged on the sill they typed; check: enough water, on a sill typed elsewhere in the port. */
  kind: 'low' | 'shut' | 'open' | 'check';
  text: string;
  /** In a few words, for the cards. */
  short: string;
}

/** What to say of getting in or out at that hour; null when there is nothing to say, or nothing known. */
export function portAccess(p: LatLon, atMs: number, end: 'arrival' | 'departure', units: UnitPrefs): PortAccess | null {
  const tide = portTide(p, atMs);
  if (!tide) return null;
  const arriving = end === 'arrival';
  const sill = sillNear(p.lat, p.lon);
  if (sill) {
    const t = atMs / 1000;
    // From one tide before to two after: the window under way, or the next one
    const r = sillAt(sill.lat, sill.lon, sill, t - 13 * HOUR, t + 26 * HOUR);
    if (r.status !== 'refused') {
      const at = clock(t, atMs);
      const start = arriving ? L(`Arrivée à ${at}`, `Arrival at ${at}`) : L(`Départ à ${at}`, `Departure at ${at}`);
      const km = haversine(p, sill);
      const away = km > SAME_BASIN_KM ? tied(`${Math.round(km * 10) * 100} m`) : null;
      const which = away ? L(`sur le seuil saisi à ${away} d’ici`, `over the sill entered ${away} from here`) : L('sur le seuil que vous avez saisi', 'over the sill you entered');
      const doubt = away ? L(' Vérifiez que c’est celui de votre bassin.', ' Check that it is the one of your basin.') : '';
      const now = r.windows.find((w) => w.open.safe <= t && w.close.safe >= t);
      const hours = (w: (typeof r.windows)[number]) => L(`de ${clock(w.open.safe, atMs)} à ${clock(w.close.safe, atMs)}`, `from ${clock(w.open.safe, atMs)} to ${clock(w.close.safe, atMs)}`);
      if (now) return { kind: away ? 'check' : 'open', text: L(`${start} : assez d’eau ${which}${r.status === 'always' ? '' : `, ${hours(now)}`}.`, `${start}: enough water ${which}${r.status === 'always' ? '' : `, ${hours(now)}`}.`) + doubt, short: away ? L(`seuil saisi à ${away} : à vérifier`, `sill entered ${away} away: to be checked`) : '' };
      const next = r.windows.find((w) => w.open.safe > t);
      return {
        kind: 'shut',
        text: L(`${start} : pas assez d’eau ${which}. ${next ? `Vous passez ${hours(next)}.` : 'Aucun passage sûr dans les 24 h.'}`, `${start}: not enough water ${which}. ${next ? `You can pass ${hours(next)}.` : 'No safe passage within 24 h.'}`) + doubt,
        short: arriving ? L('seuil : pas assez d’eau à l’arrivée', 'sill: not enough water on arrival') : L('seuil : pas assez d’eau au départ', 'sill: not enough water on departure')
      };
    }
  }
  if (!tide.low) return null;
  const low = tide.near.kind === 'low' ? `${clock(tide.near.t, atMs)}, ${metres(tide.near.h, units)}` : metres(tide.heightM, units);
  return arriving
    ? { kind: 'low', text: L(`Arrivée près de la basse mer (${low}) : vérifiez l’accès au port.`, `Arrival near low water (${low}): check the way into the port.`), short: L('arrivée près de la basse mer', 'arrival near low water') }
    : { kind: 'low', text: L(`Départ près de la basse mer (${low}) : vérifiez la sortie du port.`, `Departure near low water (${low}): check the way out of the port.`), short: L('départ près de la basse mer', 'departure near low water') };
}
