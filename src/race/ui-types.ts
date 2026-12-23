/** What each race screen receives and gives back. */
import type { AppContext } from '../app';
import type { LatLon } from '../tools/geo';
import type { LivePosition } from '../tools/position';
import type { RaceSession, Snapshot } from './session';
import type { RaceMap } from './ui-map';
import type { SignalSound } from './ui-sound';

export type ViewId = 'start' | 'course' | 'leg' | 'wind' | 'review';

/** « off »: numbers only. « half »: map and panel. « full »: map with one strip of numbers. */
export type MapMode = 'off' | 'half' | 'full';

export interface RaceUi {
  ctx: AppContext;
  live: LivePosition;
  session: RaceSession;
  map: RaceMap;
  hasMap: boolean;
  sound: SignalSound;
  /** Ask for places on the map: `done` gets each touch and says whether to go on (true) or stop. */
  pick: (prompt: string, done: (p: LatLon) => boolean) => void;
  stopPick: () => void;
  /** Where the race is held: the line, else a mark, the boat or the middle of the map. */
  place: () => LatLon | null;
  /** Frame the course, the line and the boat. */
  fit: (points?: LatLon[]) => void;
  say: (text: string) => void;
  /** Go to a screen. */
  show: (id: ViewId) => void;
  /** The hour of the start, as announced; null forgets it. */
  plan: (ms: number | null) => void;
  /** The boat the targets are for. */
  boatName: () => string;
}

export interface RaceView {
  el: HTMLElement;
  /** Fast readings, several times a second. */
  update: (s: Snapshot) => void;
  /** Lists and settings, when the race data changed. */
  rebuild: () => void;
  shown?: () => void;
  hidden?: () => void;
}
