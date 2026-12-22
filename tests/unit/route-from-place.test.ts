import { beforeEach, describe, expect, it } from 'vitest';
import { holdRouteStart, lastRouteStart, placeRoutePoints, rememberRouteStart } from '../../src/tools/waypoint-ops';

const place = { lat: 48.38, lon: -4.49 };
const gps = { lat: 47.6, lon: -3.1 };

describe('route from a place', () => {
  beforeEach(() => localStorage.clear());

  it('"to": start is the GPS fix when there is one', () => {
    expect(placeRoutePoints('to', place, { gps, last: { lat: 1, lon: 1 } })).toEqual({ points: [gps, place], startFirst: false });
  });
  it('"to": else the last route start', () => {
    const last = { lat: 47.2, lon: -2.3 };
    expect(placeRoutePoints('to', place, { gps: null, last })).toEqual({ points: [last, place], startFirst: false });
  });
  it('"to": with no start at all, only the destination, and the first tap becomes the start', () => {
    expect(placeRoutePoints('to', place, { gps: null, last: null })).toEqual({ points: [place], startFirst: true });
  });
  it('"from": the place is the start, whatever else is known', () => {
    expect(placeRoutePoints('from', place, { gps, last: gps })).toEqual({ points: [place], startFirst: false });
  });
  it('"to" after "from": the start just placed is kept, even with a GPS fix', () => {
    const start = { lat: 46.15, lon: -1.17 };
    holdRouteStart([start]);
    expect(placeRoutePoints('to', place, { gps, last: null })).toEqual({ points: [start, place], startFirst: false });
    // A route already complete holds nothing back
    holdRouteStart([start, place]);
    expect(placeRoutePoints('to', place, { gps, last: null })).toEqual({ points: [gps, place], startFirst: false });
  });
  it('never makes a route from a place to itself', () => {
    holdRouteStart([place]);
    expect(placeRoutePoints('to', place, { gps: null, last: place })).toEqual({ points: [place], startFirst: true });
    holdRouteStart([]);
  });
  it('remembers the last start between sessions', () => {
    expect(lastRouteStart()).toBeNull();
    rememberRouteStart({ lat: 47.1, lon: -2.2 });
    expect(lastRouteStart()).toEqual({ lat: 47.1, lon: -2.2 });
    localStorage.setItem('kornog.route.start', 'not json');
    expect(lastRouteStart()).toBeNull();
  });
});
