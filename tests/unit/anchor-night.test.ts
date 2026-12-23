import { describe, expect, it } from 'vitest';
import { loadCoast, nightSwell, nightWind, nightWindow, OPEN_M, shelter } from '../../src/tools/anchor-night';
import { destination } from '../../src/tools/geo';
import type { ReadTile } from '../../src/tools/routing/land-tiles';
import { syntheticGrid } from './land-helpers';

const KN = 1852 / 3600;
const HOUAT = { lat: 47.383, lon: -2.955 };
const at = (s: string) => Date.parse(s) / 1000;
const ZONE = 'Europe/Paris';

describe('the coming night', () => {
  it('from sunset in the daytime to 9 the next morning', () => {
    const w = nightWindow(at('2026-12-23T14:00:00+01:00'), HOUAT.lat, HOUAT.lon, ZONE);
    expect(w.from).toBeGreaterThan(at('2026-12-23T17:00:00+01:00'));
    expect(w.from).toBeLessThan(at('2026-12-23T18:00:00+01:00'));
    expect(w.to).toBe(at('2026-12-24T09:00:00+01:00'));
  });
  it('from now once it is dark, and in the small hours until this morning', () => {
    const evening = at('2026-12-23T21:30:00+01:00');
    expect(nightWindow(evening, HOUAT.lat, HOUAT.lon, ZONE)).toEqual({ from: evening, to: at('2026-12-24T09:00:00+01:00') });
    const small = at('2026-12-24T02:00:00+01:00');
    expect(nightWindow(small, HOUAT.lat, HOUAT.lon, ZONE)).toEqual({ from: small, to: at('2026-12-24T09:00:00+01:00') });
  });
  it('early in the morning it is tonight that is coming', () => {
    const w = nightWindow(at('2026-12-24T07:30:00+01:00'), HOUAT.lat, HOUAT.lon, ZONE);
    expect(w.from).toBeGreaterThan(at('2026-12-24T17:00:00+01:00'));
    expect(w.to).toBe(at('2026-12-25T09:00:00+01:00'));
  });
});

const T0 = at('2026-12-23T18:00:00+01:00');
/** One entry per hour from T0: [mean kn, direction, gust kn]. */
const series = (rows: ([number, number, number] | null)[]) => ({
  time: rows.map((_, i) => T0 + i * 3600),
  speed: rows.map((r) => (r ? r[0] * KN : null)),
  dir: rows.map((r) => (r ? r[1] : null)),
  gust: rows.map((r) => (r ? r[2] * KN : null))
});

describe('the wind of the night', () => {
  it('strongest mean and gust with their hour, and the shift with its hour', () => {
    const n = nightWind(series([[10, 270, 14], [12, 270, 17], [11, 280, 20], [10, 0, 15], [9, 5, 13]]), T0, T0 + 4 * 3600)!;
    expect(Math.round(n.mean.ms / KN)).toBe(12);
    expect(n.mean.t).toBe(T0 + 3600);
    expect(Math.round(n.gust!.ms / KN)).toBe(20);
    expect(n.gust!.t).toBe(T0 + 2 * 3600);
    expect(n.complete).toBe(true);
    expect(n.phases.map((p) => [p.t, p.dir])).toEqual([[T0, 270], [T0 + 3 * 3600, 0]]);
    expect(n.phases[0].dirs).toEqual([270, 270, 280]);
  });
  it('a light wind has no direction worth a shift', () => {
    const n = nightWind(series([[10, 270, 14], [5, 90, 8], [6, 180, 9]]), T0, T0 + 2 * 3600)!;
    expect(n.phases).toHaveLength(1);
    expect(nightWind(series([[5, 270, 8], [6, 90, 9]]), T0, T0 + 3600)!.phases).toEqual([]);
  });
  it('one hour astray is no shift, but its direction still counts for the shelter', () => {
    const n = nightWind(series([[12, 270, 14], [12, 0, 14], [12, 270, 14]]), T0, T0 + 2 * 3600)!;
    expect(n.phases).toHaveLength(1);
    expect(n.phases[0].dirs).toContain(0);
  });
  it('hours missing are said, and nothing at all is null', () => {
    expect(nightWind(series([[12, 270, 14], null, [12, 270, 14]]), T0, T0 + 2 * 3600)!.complete).toBe(false);
    expect(nightWind(series([[12, 270, 14]]), T0, T0 + 3 * 3600)!.complete).toBe(false);
    expect(nightWind(series([null]), T0, T0)).toBeNull();
    expect(nightWind(null, T0, T0 + 3600)).toBeNull();
  });
});

describe('the shore upwind', () => {
  const box = { south: 47.25, west: -3.15, north: 47.55, east: -2.75 };
  // Land west of a meridian about 750 m from the boat
  const westCoast = destination(HOUAT, 270, 0.75).lon;
  const grid = syntheticGrid(box, (p) => p.lon < westCoast, 2 ** 20);

  it('gives the distance to land in the sector of the wind', () => {
    const s = shelter(grid, HOUAT, [270])!;
    expect(s.near).toBeGreaterThan(700);
    expect(s.near).toBeLessThan(800);
    // 20 degrees aside, the same coast is a little farther
    expect(s.far).toBeGreaterThan(s.near);
    expect(s.far).toBeLessThan(850);
  });
  it('the other way the sea is open', () => {
    expect(shelter(grid, HOUAT, [90])).toEqual({ near: Infinity, far: Infinity });
  });
  it('several directions keep the worst of them', () => {
    const s = shelter(grid, HOUAT, [270, 90])!;
    expect(s.near).toBeLessThan(800);
    expect(s.far).toBe(Infinity);
  });
  it('unread coast says nothing', () => {
    const small = syntheticGrid({ south: 47.37, west: -2.97, north: 47.4, east: -2.94 }, () => false, 2 ** 20);
    expect(shelter(small, HOUAT, [90])).toBeNull();
  });
});

const SEA: ReadTile = async () => [[new Float32Array([0, 0, 1, 0, 1, 1, 0, 1])]];

describe('the coastline at the anchorage', () => {
  it('reads the tiles upwind, and open water is open to the horizon', async () => {
    const asked: number[] = [];
    const c = await loadCoast(HOUAT, [270], (z, x, y) => (asked.push(z), SEA(z, x, y)));
    expect(c.state).toBe('ok');
    if (c.state !== 'ok') return;
    expect(shelter(c.grid, HOUAT, [270])).toEqual({ near: Infinity, far: Infinity });
    expect(asked.length).toBeLessThan(24);
    expect(OPEN_M).toBe(5 * 1852);
  });
  it('unreadable near the boat, or a boat on land by the drawn coast: nothing to say', async () => {
    expect((await loadCoast(HOUAT, [270], async () => null)).state).toBe('unreadable');
    expect((await loadCoast(HOUAT, [270], async () => [])).state).toBe('on-land');
    expect((await loadCoast(HOUAT, [270], (z, x, y) => (z < 14 ? SEA(z, x, y) : Promise.resolve(null)))).state).toBe('unreadable');
  });
});

describe('the swell of the night', () => {
  const sea = { time: [T0, T0 + 3600, T0 + 7200], height: [0.4, 0.9, null], period: [9, 11, null], dir: [240, 250, null] };
  it('gives the highest of the night with its period, direction and hour', () => {
    expect(nightSwell(sea, T0, T0 + 7200)).toEqual({ m: 0.9, t: T0 + 3600, period: 11, dir: 250, gap: true });
    expect(nightSwell(sea, T0, T0 + 3600)!.gap).toBe(false);
    // The series stops before the morning
    expect(nightSwell(sea, T0 + 3600, T0 + 6 * 3600)!.gap).toBe(true);
  });
  it('says nothing without data', () => {
    expect(nightSwell({ time: [T0], height: [null], period: [null], dir: [null] }, T0, T0)).toBeNull();
    expect(nightSwell(null, T0, T0)).toBeNull();
  });
});
