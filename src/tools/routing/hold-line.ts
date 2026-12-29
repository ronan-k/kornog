/**
 * A boat held on a line over the ground, in a stream: she heads up into the cross set, and it is that
 * heading, not the line, that makes her angle to the wind. Shared by the direct route and the optimised one.
 */
import { trueWindAngle } from '../../panels/sailing';
import { deg, rad } from '../geo';
import { sailSpeed, type LegSpeed, type Polar, type SailSettings } from '../polars';
import { groundAlongKn, type CurrentAt } from './current';
import type { WindAt } from './wind';

export interface HeldLine {
  /** Heading steered, or the mean one of the boards, degrees true. */
  heading: number;
  /** True wind angle on that heading. */
  twa: number;
  ls: LegSpeed;
  /** Speed made good over the ground along the line, knots; 0 when the stream does not let her hold it. */
  sogKn: number;
}

/** Heading and speed depend on each other: a few passes agree. */
const PASSES = 4;

export function holdLine(polar: Polar, sail: SailSettings, course: number, w: WindAt, cur: CurrentAt | null): HeldLine {
  const on = (heading: number) => {
    const twa = trueWindAngle(heading, w.twd);
    return { heading, twa, ls: sailSpeed(polar, twa, w.twsKn, sail) };
  };
  let held = on(course);
  if (cur && cur.kn > 0) {
    const crossKn = cur.kn * Math.sin(rad(cur.to - course));
    for (let k = 0; k < PASSES; k++) {
      if (Math.abs(crossKn) >= held.ls.alongKn) return { ...held, sogKn: 0 };
      held = on((course - deg(Math.asin(crossKn / held.ls.alongKn)) + 360) % 360);
    }
  }
  return { ...held, sogKn: groundAlongKn(held.ls.alongKn, course, cur) };
}
