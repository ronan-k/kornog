/** A coastal race whose true answer is known: up the wind to a mark, across it, and back. */
import { BUILTIN_POLARS, DEFAULT_SAIL, type SailSettings } from '../../src/tools/polars';
import { isochroneRoute } from '../../src/tools/routing/isochrone';
import type { WindFn } from '../../src/tools/routing/wind';
import { idealRoute, type Conditions, type SearchLeg } from '../../src/tools/ideal/compare';
import { placeAt } from '../../src/tools/ideal/track';
import type { TrackPoint } from '../../src/tools/logbook';
import { HOUR, record, upwindAngle, type Leg } from './lived-helpers';

export const POLAR = BUILTIN_POLARS[1];
export const SAIL: SailSettings = { ...DEFAULT_SAIL, efficiency: 1 };
export const WIND = { kn: 12, from: 270 };
export const T0 = Date.UTC(2026, 11, 20, 9);
export const steady = (kn = WIND.kn, from = WIND.from): WindFn => () => ({ twsKn: kn, twd: from });

const a = upwindAngle(POLAR, WIND.kn);
/** Four boards up, a reach, then down the wind in two gybes. */
export const RACE: Leg[] = [{ twa: a, min: 25 }, { twa: -a, min: 25 }, { twa: a, min: 25 }, { twa: -a, min: 25 }, { twa: 95, min: 40 }, { twa: 160, min: 25 }, { twa: -160, min: 25 }];
export const sail = (legs: Leg[], share = 1, seed = 1): TrackPoint[] => record({ polar: POLAR, share, wind: WIND, t0: T0, legs, seed });

export const search = (wind: WindFn): SearchLeg => async (start, end, departureMs, stepMs, maxMs) => isochroneRoute({ start, end, departureMs, stepMs, maxMs, wind, polar: POLAR, efficiency: 1, settings: SAIL });

export async function conditions(points: TrackPoint[], times: number[], kn = WIND.kn): Promise<Conditions> {
  const wind = steady(kn);
  const ideal = await idealRoute(times.map((t) => placeAt(points, t)), times[0], 24 * HOUR, search(wind));
  if (!ideal.ok) throw new Error(ideal.error.message);
  return { wind, ideal };
}
