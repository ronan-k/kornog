/** How the measured speeds are cut up: three points of sail by three bands of wind, no finer than a forecast allows. */
export type LivedPoint = 'upwind' | 'reach' | 'downwind';
export interface Band {
  /** Knots. */
  from: number;
  to: number;
}

export const LIVED_POINTS: LivedPoint[] = ['upwind', 'reach', 'downwind'];
/**
 * Under 8 knots a forecast wrong by 2 moves the polar by a fifth to a third, against a tenth above,
 * and that is when the engine helps; past 30 the certificates have nothing to compare with.
 */
export const BANDS: Band[] = [{ from: 8, to: 14 }, { from: 14, to: 20 }, { from: 20, to: 30 }];
/** Borders of the points of sail, degrees. */
export const UPWIND_TO = 70;
export const DOWNWIND_FROM = 120;
