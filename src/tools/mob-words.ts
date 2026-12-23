/**
 * What to say on VHF 16 with someone overboard, in French and in English whatever the language of
 * the interface: the coast guard and the boats around may need either. This file is therefore the
 * one place where both languages stand outside L().
 *
 * Order and words checked on 2026-12-23 against:
 * - ANFR, « Manuel de préparation au certificat restreint de radiotéléphoniste du service mobile
 *   maritime » (2025), parts « Communications de détresse (voie 16) » and « Traitement des alertes
 *   de détresse ASN »: MAYDAY three times, ICI / THIS IS, name three times, call sign spelled; then
 *   MAYDAY and the name once, position, nature of the distress (« homme à la mer » is one of its
 *   cases of MAYDAY), help asked, people on board, anything useful, « À vous » / « Over »; repeated
 *   until someone answers. https://www.anfr.fr/fileadmin/manuel-crr-maritime-25.pdf
 * - UK Maritime and Coastguard Agency, « GMDSS VHF DSC procedures for small boat users »: the DSC
 *   alert first, then the same call on channel 16 after an acknowledgement or about 15 seconds.
 *   https://www.gov.uk/government/publications/gmdss-sea-areas-and-procedures-for-small-boat-users
 * - Phone: 196 reaches the French rescue centres (CROSS) free of charge, 112 is the European
 *   emergency number, and VHF 16 comes before both at sea.
 *   https://www.service-public.gouv.fr/particuliers/actualites/A18361
 */
import type { BoatId } from './boat-id';
import { COARSE_M, degMin, minutesText, type MarkedFix, type MobState } from './mob';

export type CallLang = 'fr' | 'en';

const LETTERS = ['Alfa', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliett', 'Kilo', 'Lima', 'Mike', 'November', 'Oscar', 'Papa', 'Quebec', 'Romeo', 'Sierra', 'Tango', 'Uniform', 'Victor', 'Whiskey', 'X-ray', 'Yankee', 'Zulu'];
const spelled = (s: string) => [...s.toUpperCase()].filter((c) => /[A-Z0-9]/.test(c)).map((c) => LETTERS[c.charCodeAt(0) - 65] ?? c).join(', ');

const WORDS = {
  fr: {
    here: 'ICI',
    name: '[nom du bateau, 3 fois]',
    nameOnce: '[nom du bateau]',
    sign: 'Indicatif',
    noSign: 'Indicatif ou MMSI [à dire s’il existe]',
    at: (t: string) => `Position à ${t}, heure locale : `,
    last: (t: string) => `Dernière position connue, à ${t}, heure locale : `,
    after: (t: string, gap: string) => `Position du bateau à ${t}, heure locale, ${gap} après la chute : `,
    units: [['seconde', 'secondes'], ['minute', 'minutes'], ['heure', 'heures']],
    within: (m: number) => `, à ${m} mètres près`,
    noPosition: 'Position : [lue sur le GPS du bord, ou distance et direction d’un point connu]',
    degrees: 'degrés',
    sides: ['Nord', 'Sud', 'Est', 'Ouest'],
    what: 'Homme à la mer',
    help: 'Demandons assistance immédiate',
    people: (n: string) => `${n} personnes au total, dont une à la mer`,
    alone: 'Une personne au total, à la mer',
    count: '[nombre]',
    over: 'À vous',
    decimal: ','
  },
  en: {
    here: 'THIS IS',
    name: '[name of the boat, 3 times]',
    nameOnce: '[name of the boat]',
    sign: 'Call sign',
    noSign: 'Call sign or MMSI [if there is one]',
    at: (t: string) => `Position at ${t} local time: `,
    last: (t: string) => `Last known position, at ${t} local time: `,
    after: (t: string, gap: string) => `Position of the boat at ${t} local time, ${gap} after the fall: `,
    units: [['second', 'seconds'], ['minute', 'minutes'], ['hour', 'hours']],
    within: (m: number) => `, within ${m} metres`,
    noPosition: 'Position: [from the boat’s GPS, or distance and direction from a known point]',
    degrees: 'degrees',
    sides: ['North', 'South', 'East', 'West'],
    what: 'Man overboard',
    help: 'Require immediate assistance',
    people: (n: string) => `${n} persons in total, one of them in the water`,
    alone: 'One person in total, in the water',
    count: '[number]',
    over: 'Over',
    decimal: '.'
  }
} as const;

/** The call and the message, one line for each breath. Square brackets are blanks to fill in. */
export function distressCall(lang: CallLang, boat: BoatId, m: MobState, tz?: string): string[] {
  const w = WORDS[lang];
  const angle = (v: number, plus: string, minus: string) => {
    const { deg, min } = degMin(v);
    return `${deg} ${w.degrees} ${minutesText(min, w.decimal)} minutes ${v < 0 ? minus : plus}`;
  };
  const clock = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: tz });
  const [north, south, east, west] = w.sides;
  /** « 12 minutes », in full: it is read aloud. */
  const spoken = (ms: number) => {
    const [n, unit] = ms < 60_000 ? [ms / 1000, 0] : ms < 3_570_000 ? [ms / 60_000, 1] : [ms / 3_600_000, 2];
    const whole = Math.round(n);
    return `${whole} ${w.units[unit][whole === 1 ? 0 : 1]}`;
  };
  const when = (f: MarkedFix) => {
    const t = clock.format(f.t);
    return !m.stale ? w.at(t) : f.t > m.atMs ? w.after(t, spoken(f.t - m.atMs)) : w.last(t);
  };
  const position = m.fix ? `${when(m.fix)}${angle(m.fix.lat, north, south)}, ${angle(m.fix.lon, east, west)}${m.fix.accuracy > COARSE_M ? w.within(Math.ceil(m.fix.accuracy / 100) * 100) : ''}` : w.noPosition;
  const signs = [boat.callsign && `${w.sign} ${spelled(boat.callsign)}`, boat.mmsi && `MMSI ${[...boat.mmsi].join(' ')}`].filter(Boolean);
  return [
    'MAYDAY, MAYDAY, MAYDAY',
    `${w.here} ${boat.name ? [boat.name, boat.name, boat.name].join(', ') : w.name}`,
    ...(signs.length ? signs : [w.noSign]),
    `MAYDAY ${boat.name || w.nameOnce}`,
    position,
    w.what,
    w.help,
    boat.persons === 1 ? w.alone : w.people(boat.persons === null ? w.count : String(boat.persons)),
    w.over
  ];
}
