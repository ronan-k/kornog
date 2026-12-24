/** What comes next on the route, in plain words: where the boat goes, then what follows. */
import { L } from '../i18n';
import type { WaypointAhead } from './nav-math';

export interface NextWords {
  title: string;
  then: string;
}

/** « l’arrivée », « le point 2 »: for a sentence. */
export const pointWords = (number: number, total: number): string => (number === total ? L('l’arrivée', 'the destination') : L(`le point ${number}`, `waypoint ${number}`));

/** The turns to make before the point; empty when it comes next. */
export function nextTurns(w: WaypointAhead): string {
  if (w.turn === null) return '';
  const others = w.turns - w.turn;
  if (others === 0) return L('D’abord un virage', 'One turn first');
  return others === 1 ? L('D’abord un virage, puis un autre', 'One turn first, then another') : L(`D’abord un virage, puis ${others} autres`, `One turn first, then ${others} more`);
}

/** `name`: the one the sailor gave to the point, null without one. */
export function nextWords(w: WaypointAhead, name: string | null): NextWords {
  const after = w.total - w.number;
  const follows = after === 0 ? (name ? L('C’est l’arrivée', 'This is the destination') : '') : after === 1 ? L('Ensuite, l’arrivée', 'Then the destination') : L(`Ensuite, encore ${after} points`, `Then ${after} more waypoints`);
  const there = pointWords(w.number, w.total);
  return { title: name ?? L(`Vers ${there}`, `To ${there}`), then: nextTurns(w) || follows };
}
