/**
 * Which part of a passage is in the dark (from sunset to sunrise, where the boat is), and how it is
 * said. Pure functions on the sun calculation the timeline and the forecast tabs already use.
 */
import { L } from '../../i18n';
import { sunEvents } from '../../panels/day-summary';
import { solarElevation } from '../../timeline/sun';
import type { LatLon } from '../geo';
import type { TimeFormat } from '../route-time';

const DAY_H = 24;
const STEP_MS = 5 * 60_000;
/** Sun's upper edge on the horizon, with the usual refraction. */
const HORIZON_DEG = -0.833;

export interface LightNode extends LatLon {
  tMs: number;
}

export interface PassageLight {
  departureDark: boolean;
  arrivalDark: boolean;
  darkMs: number;
  durationMs: number;
  /** The sunset and the sunrise that bound the dark part, ms; for a passage by day, the next sunset at the arrival. */
  sunset: number | null;
  sunrise: number | null;
}

export const isDark = (p: LatLon, tMs: number): boolean => solarElevation(new Date(tMs), p.lat, p.lon) < HORIZON_DEG;

const next = (kind: 'rise' | 'set', n: LightNode): number | null => {
  const e = sunEvents(n.tMs / 1000, DAY_H, n.lat, n.lon).find((x) => x.kind === kind);
  return e ? e.t * 1000 : null;
};
const previous = (kind: 'rise' | 'set', n: LightNode): number | null => {
  const e = sunEvents(n.tMs / 1000 - DAY_H * 3600, DAY_H, n.lat, n.lon).filter((x) => x.kind === kind).pop();
  return e ? e.t * 1000 : null;
};

/** The places and times a passage goes through, from its legs. */
export function legNodes(legs: { from: LatLon; to: LatLon; startMs: number; endMs: number }[]): LightNode[] {
  if (!legs.length) return [];
  return [{ lat: legs[0].from.lat, lon: legs[0].from.lon, tMs: legs[0].startMs }, ...legs.map((l) => ({ lat: l.to.lat, lon: l.to.lon, tMs: l.endMs }))];
}

const wholeNight = (l: Pick<PassageLight, 'departureDark' | 'arrivalDark' | 'darkMs' | 'durationMs'>) => l.departureDark && l.arrivalDark && l.darkMs >= l.durationMs - 1;

/** `nodes`: places in order with the time they are passed, at least one. */
export function passageLight(nodes: LightNode[]): PassageLight {
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  let darkMs = 0;
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1];
    const b = nodes[i];
    // The short way round, across the 180th meridian too
    const dLon = ((((b.lon - a.lon + 180) % 360) + 360) % 360) - 180;
    const n = Math.max(1, Math.ceil((b.tMs - a.tMs) / STEP_MS));
    for (let k = 0; k < n; k++) {
      const f = (k + 0.5) / n;
      if (isDark({ lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + dLon * f }, a.tMs + (b.tMs - a.tMs) * f)) darkMs += (b.tMs - a.tMs) / n;
    }
  }
  const seen = { departureDark: isDark(first, first.tMs), arrivalDark: isDark(last, last.tMs), darkMs, durationMs: last.tMs - first.tMs };
  const bounds = (): [number | null, number | null] => {
    if (wholeNight(seen)) return [previous('set', first), next('rise', last)];
    if (seen.departureDark) return [seen.arrivalDark ? previous('set', last) : null, next('rise', first)];
    if (seen.arrivalDark) return [previous('set', last), null];
    return darkMs > 0 ? [next('set', first), previous('rise', last)] : [next('set', last), null];
  };
  const [sunset, sunrise] = bounds();
  return { ...seen, sunset, sunrise };
}

export const inTheDark = (l: PassageLight): boolean => l.departureDark || l.arrivalDark || l.darkMs > 0;

/** « arrivée de nuit, coucher du soleil 17:21 »; null for a passage by day. */
export function nightNote(l: PassageLight, fmt: TimeFormat): string | null {
  if (!inTheDark(l)) return null;
  const what = wholeNight(l) ? L('tout le trajet de nuit', 'at night all the way') : l.departureDark && l.arrivalDark ? L('départ et arrivée de nuit', 'departure and arrival at night') : l.departureDark ? L('départ de nuit', 'departure at night') : l.arrivalDark ? L('arrivée de nuit', 'arrival at night') : L('en partie de nuit', 'partly at night');
  const rise = l.sunrise === null ? null : fmt.format(l.sunrise);
  const sun = l.sunset !== null ? L(`coucher du soleil ${fmt.format(l.sunset)}${rise ? `, lever ${rise}` : ''}`, `sunset ${fmt.format(l.sunset)}${rise ? `, sunrise ${rise}` : ''}`) : rise ? L(`lever du soleil ${rise}`, `sunrise ${rise}`) : L('le soleil ne se lève pas', 'the sun does not rise');
  return `${what}, ${sun}`;
}

/** The same as a full sentence, for the plan: a passage by day says when the sun sets. */
export function lightSentence(l: PassageLight, fmt: TimeFormat): string {
  const night = nightNote(l, fmt);
  if (night) return `${night[0].toUpperCase()}${night.slice(1)}.`;
  return L(`Trajet de jour.${l.sunset !== null ? ` Coucher du soleil à ${fmt.format(l.sunset)} à l’arrivée.` : ''}`, `Passage in daylight.${l.sunset !== null ? ` Sunset at ${fmt.format(l.sunset)} at the destination.` : ''}`);
}
