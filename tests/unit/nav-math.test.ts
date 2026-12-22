import { describe, expect, it } from 'vitest';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { advanceLegs, angleDiff, markTurns, waypointAhead, crossTrack, distanceNm, etaMs, bearingDeg, hasArrived, remainingRouteNm, shouldRefetchWind, smoothAngle, vmgKn, windAlerts, xteSide } from '../../src/tools/nav-math';

const A = { lat: 48, lon: -5 };
// 1 minute of latitude = 1 NM
const north = (from: { lat: number; lon: number }, nm: number) => ({ lat: from.lat + nm / 60, lon: from.lon });

describe('bearing and distance', () => {
  it('one arc-minute of latitude is about one nautical mile, due north', () => {
    expect(distanceNm(A, north(A, 1))).toBeCloseTo(1, 2);
    expect(bearingDeg(A, north(A, 1))).toBeCloseTo(0, 5);
  });
  it('east is 090 and west 270', () => {
    expect(bearingDeg(A, { lat: 48, lon: -4 })).toBeGreaterThan(89);
    expect(bearingDeg(A, { lat: 48, lon: -4 })).toBeLessThan(90.1);
    expect(bearingDeg(A, { lat: 48, lon: -6 })).toBeGreaterThan(269.9);
  });
});

describe('cross-track error on a leg (great circle)', () => {
  const from = A;
  const to = north(A, 10);
  it('is zero on the track and along-track is the distance covered', () => {
    const r = crossTrack(north(A, 4), from, to);
    expect(r.xteNm).toBeCloseTo(0, 3);
    expect(r.alongNm).toBeCloseTo(4, 1);
    expect(r.legNm).toBeCloseTo(10, 1);
    expect(r.remainingNm).toBeCloseTo(6, 1);
  });
  it('is positive to starboard (east of a northbound leg) and negative to port', () => {
    const east = { lat: A.lat + 4 / 60, lon: A.lon + 0.5 / 60 / Math.cos((48 * Math.PI) / 180) };
    const west = { lat: east.lat, lon: A.lon - 0.5 / 60 / Math.cos((48 * Math.PI) / 180) };
    expect(crossTrack(east, from, to).xteNm).toBeCloseTo(0.5, 1);
    expect(crossTrack(west, from, to).xteNm).toBeCloseTo(-0.5, 1);
    expect(xteSide(0.5)).toBe('tribord');
    expect(xteSide(-0.5)).toBe('bâbord');
    expect(xteSide(0.001)).toBe('centre');
  });
  it('along-track is negative before the start of the leg', () => {
    expect(crossTrack(north(A, -2), from, to).alongNm).toBeCloseTo(-2, 1);
  });
});

describe('VMG', () => {
  it('is the speed projected on the bearing to the waypoint', () => {
    expect(vmgKn(6, 90, 90)).toBeCloseTo(6, 6);
    expect(vmgKn(6, 150, 90)).toBeCloseTo(3, 6);
    expect(vmgKn(6, 270, 90)).toBeCloseTo(-6, 6);
    expect(vmgKn(6, 350, 10)).toBeCloseTo(6 * Math.cos((20 * Math.PI) / 180), 6);
  });
  it('is null without a course', () => {
    expect(vmgKn(6, null, 90)).toBeNull();
  });
});

describe('ETA', () => {
  it('adds the time at speed to now', () => {
    expect(etaMs(1000, 6, 6)).toBe(1000 + 3_600_000);
  });
  it('is null when the boat is not moving or speed is unknown', () => {
    expect(etaMs(0, 6, 0)).toBeNull();
    expect(etaMs(0, 6, null)).toBeNull();
    expect(etaMs(0, 6, 0.05)).toBeNull();
  });
});

describe('remaining route', () => {
  it('sums the rest of the legs after the next waypoint', () => {
    const pts = [A, north(A, 10), north(A, 25), north(A, 30)];
    expect(remainingRouteNm(pts, 1, 4)).toBeCloseTo(4 + 15 + 5, 0);
    expect(remainingRouteNm(pts, 3, 2)).toBeCloseTo(2, 5);
  });
});

describe('arrival and automatic advance', () => {
  const pts = [A, north(A, 10), { lat: A.lat + 10 / 60, lon: A.lon + 10 / 60 / Math.cos((48 * Math.PI) / 180) }];
  it('arrives inside the default 0.05 NM circle', () => {
    expect(hasArrived(north(A, 9.97), A, pts[1])).toBe(true);
    expect(hasArrived(north(A, 9.8), A, pts[1])).toBe(false);
  });
  it('arrives when passing the perpendicular of the leg end while reasonably close', () => {
    const past = { lat: A.lat + 10.3 / 60, lon: A.lon + 0.2 / 60 / Math.cos((48 * Math.PI) / 180) };
    expect(hasArrived(past, A, pts[1])).toBe(true);
  });
  it('does not count a boat far off the track as arrived by the perpendicular', () => {
    const far = { lat: A.lat + 10.3 / 60, lon: A.lon + 3 / 60 };
    expect(hasArrived(far, A, pts[1])).toBe(false);
  });
  it('advances to the next leg and reports the waypoint reached', () => {
    const r = advanceLegs(pts, 1, north(A, 10));
    expect(r.next).toBe(2);
    expect(r.reached).toEqual([1]);
    expect(r.finished).toBe(false);
  });
  it('finishes after the last waypoint', () => {
    const r = advanceLegs(pts, 2, pts[2]);
    expect(r.finished).toBe(true);
    expect(r.reached).toEqual([2]);
    expect(r.next).toBe(2);
  });
  it('does not advance far from the waypoint', () => {
    const r = advanceLegs(pts, 1, north(A, 3));
    expect(r.next).toBe(1);
    expect(r.reached).toEqual([]);
  });
});

describe('angles', () => {
  it('angleDiff is signed along the shortest arc', () => {
    expect(angleDiff(350, 10)).toBe(20);
    expect(angleDiff(10, 350)).toBe(-20);
  });
  it('smoothAngle crosses north the short way', () => {
    expect(smoothAngle(350, 10, 0.5)).toBeCloseTo(0, 6);
    expect(smoothAngle(null, 123, 0.5)).toBe(123);
  });
});

describe('wind refetch throttle', () => {
  const t0 = 1_000_000;
  it('fetches the first time', () => {
    expect(shouldRefetchWind(null, { ...A, t: t0 })).toBe(true);
  });
  it('waits unless moved more than 2 NM or 30 minutes passed', () => {
    const last = { ...A, t: t0 };
    expect(shouldRefetchWind(last, { ...north(A, 1.5), t: t0 + 60_000 })).toBe(false);
    expect(shouldRefetchWind(last, { ...north(A, 2.5), t: t0 + 60_000 })).toBe(true);
    expect(shouldRefetchWind(last, { ...A, t: t0 + 31 * 60_000 })).toBe(true);
  });
});

describe('alerts', () => {
  it('wind alert on forecast above the threshold in knots or force', () => {
    expect(windAlerts({ twsKn: 25, gustKn: null }, { windKn: 22 })).toBe(true);
    expect(windAlerts({ twsKn: 15, gustKn: 24 }, { windKn: 22 })).toBe(true);
    expect(windAlerts({ twsKn: 15, gustKn: 18 }, { windKn: 22 })).toBe(false);
    expect(windAlerts(null, { windKn: 22 })).toBe(false);
  });
});

describe('turns added to round the coast', () => {
  const A = { lat: 47, lon: -3 };
  const at = (p: { lat: number; lon: number }, brg: number, nm: number) => destination(p, brg, nm * KM_PER_NM);
  // North 2 NM, then east 2 NM to the user's second point, then east 1 NM to the third
  const T = { ...at(A, 0, 2), turn: true };
  const B = at(T, 90, 2);
  const C = at(B, 90, 1);
  const route = [A, T, B, C];

  it('are told apart from the user’s own points by their name', () => {
    expect(markTurns([A, T, B], ['1', '1a', '2']).map((p) => Boolean(p.turn))).toEqual([false, true, false]);
  });

  it('are not counted as waypoints', () => {
    expect(waypointAhead(route, 1)).toEqual({ index: 2, number: 2, total: 3, turn: 1, turns: 1 });
    expect(waypointAhead(route, 2)).toEqual({ index: 2, number: 2, total: 3, turn: null, turns: 1 });
    expect(waypointAhead(route, 3)).toEqual({ index: 3, number: 3, total: 3, turn: null, turns: 0 });
  });

  it('is passed when the corner is cut inside, which never crosses the end of the leg', () => {
    // 0.2 NM short of the turn, already 0.3 NM along the next leg
    const cut = at(at(T, 180, 0.2), 90, 0.3);
    expect(advanceLegs(route, 1, cut).next).toBe(2);
    // The same place before a waypoint of the user is not an arrival
    expect(advanceLegs([A, { lat: T.lat, lon: T.lon }, B, C], 1, cut).next).toBe(1);
  });

  it('is not passed before the corner, nor far from it', () => {
    expect(advanceLegs(route, 1, at(T, 180, 0.3)).next).toBe(1);
    expect(advanceLegs(route, 1, at(T, 90, 1)).next).toBe(1);
  });
});
