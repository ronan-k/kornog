/**
 * Whether the hour of arrival can be given. The atlas knows one figure per narrows, its strongest
 * cell: added to the time it would invent an hour, ignored it promises one that cannot be kept. A
 * contrary stream therefore takes the hour away (see `held` in routing/passages.ts), and every screen
 * says it with the words of this file.
 */
import { L } from '../i18n';
import { KN_PER_MS, type UnitPrefs } from '../data/units';
import { streamSpeed } from '../panels/tide-view';
import type { PassageLight } from './routing/daylight';
import { inTheDark } from './routing/daylight';
import type { PassageCrossing } from './routing/passages';

export interface ArrivalDoubt {
  /** The stream is stronger than the boat: it does not get through at that hour. */
  blocked: boolean;
  /** « dans le Raz de Sein » */
  where: string;
  names: string[];
  /** Its pass already says so, with its own hours: not said a second time. */
  told?: boolean;
  /** « arrivée non fiable » or « pas d’arrivée » */
  short: string;
  text: string;
  /** From then on, no hour of the plan holds. */
  fromMs: number;
  /** When the last of these passes is behind, by the plan. */
  untilMs: number;
}

/** Null when the arrival stands, as far as the streams known tell. */
export function arrivalDoubt(passages: readonly PassageCrossing[] | undefined, units: UnitPrefs): ArrivalDoubt | null {
  const held = (passages ?? []).filter((p) => p.held);
  if (!held.length) return null;
  const blocked = held.some((p) => p.held === 'stopped');
  const names = [...new Set(held.map((p) => p.name))];
  // Every narrows of the atlas is « le … » in French
  const where = L(names.map((n) => `dans le ${n}`).join(L(' et ', ' and ')), `in ${names.join(' and ')}`);
  const top = Math.max(...held.map((p) => p.stream?.kn ?? 0));
  const kn = streamSpeed(top / KN_PER_MS, units).replace(/\s/g, '\u00a0');
  return {
    blocked,
    where,
    names,
    short: blocked ? L('pas d’arrivée', 'no arrival') : L('arrivée non fiable', 'arrival not reliable'),
    text: blocked
      ? L(`Pas d’heure d’arrivée : ${where}, le courant contraire (${kn} au plus fort) dépasse la vitesse de votre bateau à cette heure.`, `No time of arrival: ${where}, the foul stream (${kn} at its strongest) is faster than your boat at that time.`)
      : L(`Arrivée non fiable : courant contraire ${where} (${kn} au plus fort), non compté dans la durée.`, `Arrival not reliable: foul stream ${where} (${kn} at its strongest), not counted in the duration.`),
    fromMs: Math.min(...held.map((p) => p.heldFromMs ?? p.fromMs)),
    untilMs: Math.max(...held.map((p) => p.toMs))
  };
}

/** « sans le courant », under a duration that leaves it out. */
export const WITHOUT_STREAM = L('sans le courant', 'without the stream');

/** Day or night, when the arrival has no hour; null when what was worked out already says night. */
export const lightInDoubt = (light: PassageLight, doubt: ArrivalDoubt | null | undefined): string | null =>
  doubt && !inTheDark(light) ? L('Départ de jour ; sans heure d’arrivée fiable, elle peut se faire de nuit.', 'Departure in daylight; without a reliable time of arrival, you may arrive at night.') : null;
