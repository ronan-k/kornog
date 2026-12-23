import { describe, expect, it } from 'vitest';
import { destination, KM_PER_NM, pathLength } from '../../src/tools/geo';
import { DEFAULT_SAIL, type Polar } from '../../src/tools/polars';
import { lineBack, nextWallTime, turnBack, type TurnBackInput } from '../../src/tools/turn-back';

const MIN = 60_000;
const H = 60 * MIN;
const NOW = Date.parse('2026-12-23T10:00:00Z');
const HOME = { lat: 47.5, lon: -3.5 };
const nm = (p: { lat: number; lon: number }, dir: number, d: number) => destination(p, dir, d * KM_PER_NM);
/** 6 knots at every angle and in every wind. */
const SIX: Polar = { id: 't', label: 't', twa: [0, 60, 90, 180], tws: [4, 30], speeds: [[6, 6], [6, 6], [6, 6], [6, 6]] };
const steady = () => ({ twsKn: 12, twd: 270 });

const input = (o: Partial<TurnBackInput> = {}): TurnBackInput => {
  const here = nm(HOME, 0, 6);
  return { now: NOW, out: [here, nm(here, 0, 60)], home: [here, HOME], speedKn: 6, deadlineMs: NOW + 5 * H, marginMs: 30 * MIN, polar: SIX, sail: { ...DEFAULT_SAIL, efficiency: 1, tackLossS: 0, gybeLossS: 0 }, wind: steady, ...o };
};

describe('the last moment to turn back', () => {
  it('leaves time for the way out and the way back, margin included', () => {
    // 1 h from home, going away at the speed of the return: 5 h − 30 min = 1 h + 2 x
    const r = turnBack(input());
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(Math.abs(r.leaveMs - (NOW + 1.75 * H))).toBeLessThan(2 * MIN);
    expect(Math.abs(r.limitMs - (NOW + 2 * H))).toBeLessThan(2 * MIN);
    expect(r.etaMs).toBeLessThanOrEqual(NOW + 4.5 * H);
  });

  it('gives all the time but the way back to a boat that stays where it is', () => {
    const here = nm(HOME, 0, 6);
    const r = turnBack(input({ out: [here], speedKn: 0 }));
    if (!r.ok) throw new Error('no');
    expect(Math.abs(r.leaveMs - (NOW + 3.5 * H))).toBeLessThan(2 * MIN);
  });

  it('stops at the end of the route rather than sailing past it', () => {
    const here = nm(HOME, 0, 6);
    // 3 NM to go, then the boat waits there: home is 1 h 30 away
    const r = turnBack(input({ out: [here, nm(here, 0, 3)] }));
    if (!r.ok) throw new Error('no');
    expect(Math.abs(r.leaveMs - (NOW + 3 * H))).toBeLessThan(2 * MIN);
  });

  it('counts a head stream on the way back', () => {
    const r = turnBack(input({ current: () => ({ kn: 2, to: 0 }) }));
    if (!r.ok) throw new Error('no');
    // Back at 4 kn: 4.5 h = x + (6 + 6 x) / 4
    expect(Math.abs(r.leaveMs - (NOW + 1.2 * H))).toBeLessThan(3 * MIN);
  });

  it('gives the strongest wind and gust of the way back, read along it', () => {
    // It blows harder past 8 km on the way home, and more and more
    const wind = (_p: unknown, t: number, km = 0) => ({ twsKn: 12 + (t - NOW) / H + (km > 8 ? 20 : 0), twd: 270 });
    const gust = (km: number, t: number) => wind(null, t, km).twsKn * 1.5;
    const r = turnBack(input({ out: [nm(HOME, 0, 6)], speedKn: 0, wind, gust }));
    if (!r.ok) throw new Error('no');
    const top = 32 + (r.etaMs - NOW) / H;
    expect(r.blow!.windKn).toBeCloseTo(top, 0);
    expect(r.blow!.gustKn!).toBeCloseTo(top * 1.5, 0);
    expect(r.blow!.gustGap).toBe(false);
    const gap = turnBack(input({ gust: (_km, t) => (t > NOW + 3.75 * H ? null : 30) }));
    if (!gap.ok) throw new Error('no');
    expect(gap.blow).toMatchObject({ windKn: 12, gustKn: 30, gustGap: true });
    expect(turnBack(input({ deadlineMs: NOW + 0.5 * H, gust: () => 40 }))).toMatchObject({ kind: 'late', blow: { windKn: 12, gustKn: 40 } });
    expect(turnBack(input())).toMatchObject({ blow: { windKn: 12, gustKn: null, gustGap: true } });
  });

  it('says the margin is eaten, then that it is too late, with the hour of arrival', () => {
    const eaten = turnBack(input({ deadlineMs: NOW + 1.25 * H }));
    expect(eaten).toMatchObject({ ok: false, kind: 'margin' });
    const late = turnBack(input({ deadlineMs: NOW + 0.5 * H }));
    expect(late).toMatchObject({ ok: false, kind: 'late' });
    if (!('etaMs' in late)) throw new Error('no');
    expect(Math.abs(late.etaMs - (NOW + H))).toBeLessThan(2 * MIN);
  });

  it('never takes a missing wind or a calm for a way back', () => {
    expect(turnBack(input({ wind: () => null }))).toMatchObject({ ok: false, kind: 'no-wind' });
    const still: Polar = { ...SIX, speeds: SIX.speeds.map((row) => row.map(() => 0)) };
    expect(turnBack(input({ polar: still }))).toMatchObject({ ok: false, kind: 'calm' });
  });

  it('a foul stream that stops the boat is not called a calm', () => {
    const foul = { kn: 12, to: 0 };
    const r = turnBack(input({ current: (_p, t) => (t > NOW + 2 * H ? foul : null) }));
    if (!r.ok) throw new Error('no');
    expect(r.because).toBe('current');
    expect(turnBack(input({ current: () => foul }))).toMatchObject({ ok: false, kind: 'current', message: expect.stringContaining('courant') });
  });

  it('tells the part of the way back whose stream is not known', () => {
    const gap = (current?: TurnBackInput['current']) => {
      const r = turnBack(input({ current }));
      return r.ok && r.streamGap;
    };
    expect(gap(() => ({ kn: 1, to: 90 }))).toBe('none');
    expect(gap(() => null)).toBe('all');
    expect(turnBack(input({ deadlineMs: NOW + 0.5 * H, current: () => null }))).toMatchObject({ kind: 'late', streamGap: 'all' });
    // Known near home only
    expect(gap((p) => (p.lat < HOME.lat + 0.05 ? { kn: 1, to: 90 } : null))).toBe('part');
  });

  it('turns back before the wind drops, even if it would come back later', () => {
    // No wind data between 12:00 and 13:00: leaving after 11:00 minus the way back meets it
    const r = turnBack(input({ wind: (_p, t) => (t > NOW + 2 * H && t < NOW + 3 * H ? null : { twsKn: 12, twd: 270 }) }));
    if (!r.ok) throw new Error('no');
    // The engine reads the wind at the start of each ten-minute step
    expect(r.etaMs).toBeLessThanOrEqual(NOW + 2 * H + 10 * MIN);
    expect(r.because).toBe('no-wind');
  });

  it('reads the wind along the line, from the far end to home', () => {
    const seen: number[] = [];
    turnBack(input({ out: [nm(HOME, 0, 6)], speedKn: 0, wind: (_p, _t, km) => (seen.push(km!), steady()) }));
    expect(Math.min(...seen)).toBeCloseTo(0, 3);
    expect(Math.max(...seen)).toBeCloseTo(6 * KM_PER_NM, 1);
    const full = lineBack([nm(HOME, 0, 6), nm(HOME, 0, 12)], [nm(HOME, 0, 6), HOME]);
    expect(pathLength(full)).toBeCloseTo(12 * KM_PER_NM, 1);
    expect(full[0].lat).toBeGreaterThan(full[1].lat);
  });

  it('works across the 180th meridian', () => {
    const home = { lat: -17, lon: 179.95 };
    const here = nm(home, 90, 6);
    expect(here.lon < -179 || here.lon > 180).toBe(true);
    const r = turnBack(input({ out: [here, nm(here, 90, 60)], home: [here, home] }));
    if (!r.ok) throw new Error('no');
    expect(Math.abs(r.leaveMs - (NOW + 1.75 * H))).toBeLessThan(3 * MIN);
  });
});

describe('an hour by the clock of a place', () => {
  const at = (hhmm: string, now: string, tz: string) => new Date(nextWallTime(hhmm, Date.parse(now), tz)!).toISOString();
  it('is the next one, tomorrow when it is past', () => {
    expect(at('17:30', '2026-12-23T10:00:00Z', 'Europe/Paris')).toBe('2026-12-23T16:30:00.000Z');
    expect(at('01:00', '2026-12-23T22:00:00Z', 'Europe/Paris')).toBe('2026-12-24T00:00:00.000Z');
    expect(at('10:00', '2026-12-31T23:30:00Z', 'Europe/Paris')).toBe('2027-01-01T09:00:00.000Z');
  });
  it('follows the zone of the place and its change of hour', () => {
    expect(at('17:30', '2026-12-23T10:00:00Z', 'America/New_York')).toBe('2026-12-23T22:30:00.000Z');
    expect(at('06:00', '2027-03-27T22:00:00Z', 'Europe/Paris')).toBe('2027-03-28T04:00:00.000Z');
    expect(at('18:00', '2026-12-23T10:00:00Z', 'Pacific/Fiji')).toBe('2026-12-24T06:00:00.000Z');
  });
  it('refuses what is not an hour', () => {
    expect(nextWallTime('', NOW, 'UTC')).toBeNull();
    expect(nextWallTime('25:00', NOW, 'UTC')).toBeNull();
  });
});
