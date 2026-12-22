/**
 * Sea marks and charted dangers of OpenStreetMap, extracted once into files of one degree
 * (scripts/extract-seamarks.mjs) and kept on the device. They stand in for the OpenSeaMap pictures
 * without a network, and tell the route tool what it passes close to. Not a survey: a danger that
 * is not here may still exist.
 */

export type Cardinal = 'north' | 'south' | 'east' | 'west';
export type MarkKind = 'rock' | 'wreck' | 'obstruction' | 'isolated' | Cardinal | 'port' | 'starboard' | 'special' | 'safe' | 'light';

export interface Mark {
  kind: MarkKind;
  lat: number;
  lon: number;
  /** A buoy: it swings around its place, and can be missing. */
  floating: boolean;
  name: string;
  /** Rhythm of the light, or for a danger what the water does over it (`awash`, `covers`…). */
  info: string;
}

/** The same table is in scripts/seamarks-format.mjs. */
const KINDS: Record<string, MarkKind> = { r: 'rock', w: 'wreck', o: 'obstruction', i: 'isolated', N: 'north', S: 'south', E: 'east', W: 'west', p: 'port', s: 'starboard', y: 'special', f: 'safe', l: 'light' };

type Row = [string, number, number, number?, string?, string?];

export function readMarks(file: unknown): Mark[] {
  const rows = (file as { marks?: Row[] } | null)?.marks;
  if (!Array.isArray(rows)) throw new Error('not a file of marks');
  return rows.flatMap(([code, lat, lon, floating = 0, name = '', info = '']) => (KINDS[code] ? [{ kind: KINDS[code], lat: lat / 1e5, lon: lon / 1e5, floating: floating === 1, name, info }] : []));
}
