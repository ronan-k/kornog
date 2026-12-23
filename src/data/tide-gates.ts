/**
 * Passes ruled by the tidal stream, and when that stream turns there according to independent
 * sources. A pass is here only when a source other than the Shom atlas (or, without atlas, two
 * sources) gives both turns within TOLERANCE_MIN of it. Every figure read is kept, also those that
 * disagree: they can only make the window narrower (see routing/gates.ts), never wider.
 *
 * Left out for want of a second source with times, or because the sources disagree: Goulet de Brest,
 * Passage du Fromveur, Teignouse, Raz de Barfleur, Île de Batz, Bréhat, Saint-Malo, Maumusson,
 * Arcachon. Kornog says nothing of the right hour there.
 */
import { L } from '../i18n';
import type { LatLon } from '../tools/geo';

/** Widest difference accepted between two sources for the same turn, minutes. */
export const TOLERANCE_MIN = 45;

export interface GateSource {
  name: string;
  url: string;
}

/** One source's figure: the stream begins to set this way so many minutes after a high or low water. */
export interface TurnMark {
  source: number;
  /** `lowBefore` and `lowAfter`: the low waters on each side of the high water counted. */
  of: 'high' | 'lowBefore' | 'lowAfter';
  min: number;
  /** Another port than the gate's own; its high water nearest to the gate's. */
  port?: string;
}

export interface GateWay {
  /** Course through the pass, degrees; the stream sets the same way. */
  heading: number;
  turns: TurnMark[];
}

export interface TideGate {
  id: string;
  /** Same name as in NARROWS, whose stream is shown beside it. */
  name: string;
  /** A name of TIDE_PORTS. */
  port: string;
  /** Minutes added to the port's own error, where the sources count from another place close by. */
  extraMin?: number;
  /** The pass is crossed when the route cuts this line, from shore to shore. */
  line: [LatLon, LatLon];
  /** To be taken near slack: the window stops when the fair stream gets strong. */
  nearSlack: boolean;
  ways: [GateWay, GateWay];
  sources: GateSource[];
}

const SHOM: GateSource = { name: L('Shom, atlas de courants de marée 2D', 'Shom, 2D tidal stream atlas'), url: 'https://dx.doi.org/10.17183/ATLASCOURANTS2D_NETCDF' };
const YM: GateSource = { name: 'Yachting Monthly, Raz de Sein pilotage', url: 'https://www.yachtingmonthly.com/cruising-guides/raz-de-sein-pilotage-advice-for-cruising-sailors-91674' };
const DIGIMAP: GateSource = { name: 'Digimap Marinas, Chenal du Four and Raz de Sein', url: 'https://digimapmarinas.com/home/marinas/west-southern-brittany/chenal-du-four/' };

/** Atlas figures: when the stream of the cell of NARROWS changes side, at coefficients 45 and 95. */
const atlas = (neap: number, spring: number): TurnMark[] => [neap, spring].map((min) => ({ source: 0, of: 'high', min }));

export const TIDE_GATES: TideGate[] = [
  {
    id: 'raz-de-sein',
    name: 'Raz de Sein',
    port: 'Brest',
    line: [{ lat: 48.04, lon: -4.737 }, { lat: 48.037, lon: -4.846 }],
    nearSlack: true,
    sources: [
      SHOM,
      { name: 'Bateaux.com, Le Raz de Sein', url: 'https://www.bateaux.com/article/32097/le-raz-de-sein-les-bons-conseils-pour-ce-passage-delicat' },
      { name: 'Plaisance Pratique, Le Raz de Sein', url: 'https://upload.plaisance-pratique.com/IMG/pdf/le_raz_de_sein.pdf' },
      YM,
      DIGIMAP
    ],
    ways: [
      // Digimap counts the turns 1 h 15 earlier than every other source: it closes the opposite window sooner
      { heading: 180, turns: [...atlas(-43, -48), { source: 1, of: 'high', min: -45 }, { source: 2, of: 'high', min: -60 }, { source: 3, of: 'high', min: -30 }, { source: 4, of: 'high', min: -120 }] },
      { heading: 0, turns: [...atlas(314, 302), { source: 1, of: 'lowAfter', min: -20 }, { source: 2, of: 'high', min: 330 }, { source: 4, of: 'high', min: 240 }] }
    ]
  },
  {
    id: 'chenal-du-four',
    name: 'Chenal du Four',
    port: 'Brest',
    line: [{ lat: 48.362, lon: -4.785 }, { lat: 48.356, lon: -4.862 }],
    nearSlack: false,
    sources: [SHOM, { name: 'Bateaux.com, Le chenal du Four', url: 'https://www.bateaux.com/article/31865/conseils-pour-passer-le-chenal-du-four' }, YM, DIGIMAP],
    ways: [
      { heading: 0, turns: [...atlas(-347, -348), { source: 1, of: 'lowBefore', min: 0 }, { source: 3, of: 'lowBefore', min: -83 }] },
      { heading: 180, turns: [...atlas(38, 30), { source: 1, of: 'high', min: 0 }, { source: 2, of: 'high', min: -30 }, { source: 3, of: 'high', min: -60 }] }
    ]
  },
  {
    id: 'raz-blanchard',
    name: L('Raz Blanchard', 'Alderney Race (Raz Blanchard)'),
    port: 'Saint-Malo',
    line: [{ lat: 49.727, lon: -1.94 }, { lat: 49.727, lon: -2.165 }],
    nearSlack: true,
    sources: [
      SHOM,
      // Counted from high water Dover, 4 h 45 to 5 h 20 after Saint-Malo: Calais, 20 to 48 min after Dover, is 5 h 32 after Saint-Malo. Both ends are kept
      { name: 'Motor Boat & Yachting, Crossing the Channel', url: 'https://www.mby.com/cruising/crossing-channel-boat-105895/2' },
      { name: 'Bateaux.com, Le passage du Raz Blanchard', url: 'https://www.bateaux.com/article/31517/le-passage-du-raz-blanchard' },
      { name: 'RCC Pilot, Channel Pilot (ybw.com)', url: 'https://forums.ybw.com/threads/alderney-slack.619645/' }
    ],
    ways: [
      { heading: 18, turns: [...atlas(-117, -128), { source: 1, of: 'high', min: -158 }, { source: 1, of: 'high', min: -122 }, { source: 2, of: 'high', port: 'Cherbourg', min: -180 }] },
      { heading: 198, turns: [...atlas(257, 244), { source: 1, of: 'high', min: 234 }, { source: 1, of: 'high', min: 270 }, { source: 2, of: 'high', port: 'Cherbourg', min: 120 }, { source: 3, of: 'high', min: 240 }, { source: 3, of: 'high', min: 290 }] }
    ]
  },
  {
    id: 'golfe-du-morbihan',
    name: L('Entrée du golfe du Morbihan', 'Gulf of Morbihan entrance'),
    // The sources count from Port-Navalo, one mile from Port du Crouesty
    port: 'Port du Crouesty',
    extraMin: 5,
    line: [{ lat: 47.548, lon: -2.917 }, { lat: 47.557, lon: -2.939 }],
    nearSlack: false,
    sources: [
      { name: L('Bloc Marine, cité sur hisse-et-oh.com', 'Bloc Marine, quoted on hisse-et-oh.com'), url: 'https://www.hisse-et-oh.com/sailing/maree-qui-tarde' },
      { name: L('Voile-Aviron, livret du golfe du Morbihan', 'Voile-Aviron, Gulf of Morbihan booklet'), url: 'https://voileaviron.org/wp/wp-content/uploads/2019/02/LIVRET_FVA49-Morbihan.pdf' },
      { name: L('AMCRE, La baie de Quiberon', 'AMCRE, Quiberon Bay'), url: 'https://amcre.bzh/storage/posts/attachments/La-Baie-de-Quiberon.pdf' },
      // Up to 2 h 30 at springs, by a local sailor
      { name: 'hisse-et-oh.com', url: 'https://www.hisse-et-oh.com/sailing/maree-qui-tarde' }
    ],
    ways: [
      { heading: 335, turns: [{ source: 0, of: 'lowBefore', min: 75 }, { source: 1, of: 'lowBefore', min: 60 }, { source: 2, of: 'lowBefore', min: 90 }, { source: 3, of: 'lowBefore', min: 150 }] },
      { heading: 155, turns: [{ source: 0, of: 'high', min: 75 }, { source: 1, of: 'high', min: 60 }, { source: 2, of: 'high', min: 90 }, { source: 3, of: 'high', min: 150 }] }
    ]
  }
];
