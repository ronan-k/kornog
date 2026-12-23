import { describe, expect, it } from 'vitest';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { arrival, arrivalSource, arrivalWords, markDoubt, Progress } from '../../src/tools/nav-eta';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-23T14:00:00Z');
const nm = (p: { lat: number; lon: number }, bearing: number, d: number) => destination(p, bearing, d * KM_PER_NM);
// 10 NM north in 2 h (close-hauled), then 20 NM east in 3 h
const A = { lat: 47, lon: -5 };
const B = nm(A, 0, 10);
const C = nm(B, 90, 20);
const POINTS = [A, B, C];
const ETAS = [T0, T0 + 2 * HOUR, T0 + 5 * HOUR];
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');
const base = { points: POINTS, etasMs: ETAS as number[] | null, next: 1, waypoint: 1, progress: new Progress() };

describe('one arrival hour, from the plan', () => {
  it('halfway up the first leg an hour and a half after leaving: 30 min late, all along', () => {
    const now = T0 + 90 * MIN;
    const a = arrival({ ...base, boat: nm(A, 0, 5), now });
    expect(a.basis).toBe('plan');
    expect(a.endMs! / MIN).toBeCloseTo((T0 + 5.5 * HOUR) / MIN, 0);
    expect(a.pointMs! / MIN).toBeCloseTo((T0 + 2.5 * HOUR) / MIN, 0);
    expect(plain(arrivalWords(a, now, 'UTC'))).toBe('D’après le plan (19:00), avec 30 min de retard.');
  });
  it('ahead of the plan, and on time within 5 minutes', () => {
    const early = T0 + 40 * MIN;
    expect(plain(arrivalWords(arrival({ ...base, boat: nm(A, 0, 5), now: early }), early, 'UTC'))).toBe('D’après le plan (19:00), avec 20 min d’avance.');
    const good = T0 + 62 * MIN;
    expect(plain(arrivalWords(arrival({ ...base, boat: nm(A, 0, 5), now: good }), good, 'UTC'))).toBe('D’après le plan (19:00), à l’heure.');
  });
  it('waiting before the start: late from the departure on, never early', () => {
    const now = T0 + 20 * MIN;
    const a = arrival({ ...base, boat: nm(A, 180, 0.3), now });
    expect(a.basis === 'plan' && a.delayMs / MIN).toBeCloseTo(20, 0);
  });
});

describe('without a plan that holds', () => {
  /** An hour at 4 kn towards the arrival. */
  const sailed = () => {
    const p = new Progress();
    for (let m = 0; m <= 60; m++) p.add(T0 + m * MIN, 30 - (4 * m) / 60);
    return p;
  };
  const now = T0 + HOUR;
  it('no plan: the progress of the last half hour, and it says so', () => {
    const a = arrival({ ...base, etasMs: null, boat: nm(A, 0, 4), now, progress: sailed() });
    expect(a.basis).toBe('progress');
    // 6 + 20 NM left at 4 kn
    expect((a.endMs! - now) / HOUR).toBeCloseTo(6.5, 1);
    expect(plain(arrivalWords(a, now, 'UTC'))).toBe('Sans plan : d’après votre progression, 4,0 nd vers l’arrivée depuis 30 min.');
  });
  it('far from the route of the plan', () => {
    const a = arrival({ ...base, boat: nm(nm(A, 0, 4), 270, 3), now, progress: sailed() });
    expect(a.basis).toBe('progress');
    expect(plain(arrivalWords(a, now, 'UTC'))).toMatch(/^Loin de la route du plan : d’après votre progression/);
  });
  it('hours away from the plan: its wind is not that of now', () => {
    const late = T0 + 9 * HOUR;
    const a = arrival({ ...base, boat: nm(A, 0, 1), now: late });
    expect(a).toMatchObject({ basis: null, endMs: null, pointMs: null });
    expect(plain(arrivalWords(a, late, 'UTC'))).toBe('Plus de 3 h d’écart avec le plan : heure connue après 10 min de route.');
  });
  it('too little sailed, or no progress: no hour is made up', () => {
    const p = new Progress();
    p.add(T0, 30);
    p.add(T0 + 5 * MIN, 29.6);
    const few = arrival({ ...base, etasMs: null, boat: A, now: T0 + 5 * MIN, progress: p });
    expect(few.endMs).toBeNull();
    expect(plain(arrivalWords(few, now, 'UTC'))).toBe('Sans plan : heure connue après 10 min de route.');
    const back = new Progress();
    for (let m = 0; m <= 30; m++) back.add(T0 + m * MIN, 30 + m / 20);
    const away = arrival({ ...base, etasMs: null, boat: A, now: T0 + 30 * MIN, progress: back });
    expect(away.endMs).toBeNull();
    expect(plain(arrivalWords(away, now, 'UTC'))).toBe('Sans plan : vous n’approchez pas de l’arrivée.');
  });
  it('another waypoint chosen by hand begins the measure again', () => {
    const p = sailed();
    p.reset();
    expect(arrival({ ...base, etasMs: null, boat: A, now, progress: p }).endMs).toBeNull();
  });
  it('hours that are not those of these points are no plan', () => {
    expect(arrival({ ...base, etasMs: [T0, T0 + HOUR], boat: A, now: T0 }).basis).toBeNull();
  });
});

describe('a plan whose arrival a foul stream makes unreliable', () => {
  // The stream is foul from 13 NM to 16 NM of the way: on the second leg, an hour after the turn at the latest
  const doubt = { blocked: false, where: 'dans le Raz de Sein', fromMs: T0 + 2.45 * HOUR, untilMs: T0 + 2.9 * HOUR };
  const marked = markDoubt(POINTS, ETAS, doubt);
  const at = (d: number) => nm(B, 90, d);
  const sail = (boat: { lat: number; lon: number }, next: number, now: number, points: typeof marked = marked) => arrival({ ...base, points, boat, next, waypoint: next, now });

  it('gives no hour and never says on time, even exactly on the plan', () => {
    const now = T0 + 2 * HOUR;
    const a = sail(at(0.05), 2, now);
    expect(a).toMatchObject({ basis: null, endMs: null, pointMs: null });
    expect(plain(arrivalWords(a, now, 'UTC'))).toBe('Arrivée non fiable : courant contraire dans le Raz de Sein.');
  });
  it('nor from the progress made, when the plan has no hours', () => {
    const p = new Progress();
    for (let m = 0; m <= 60; m++) p.add(T0 + m * MIN, 30 - (4 * m) / 60);
    const now = T0 + HOUR;
    expect(arrival({ ...base, points: marked, etasMs: null, waypoint: 2, boat: nm(A, 0, 4), now, progress: p })).toMatchObject({ basis: null, endMs: null, pointMs: null });
  });
  it('the waypoint before the pass keeps its hour', () => {
    const now = T0 + HOUR;
    const a = sail(nm(A, 0, 5), 1, now);
    expect(a.endMs).toBeNull();
    expect(a.pointMs! / MIN).toBeCloseTo((T0 + 2 * HOUR) / MIN, 0);
    expect(plain(arrivalSource(a, now, 'UTC'))).toBe('d’après le plan ; ensuite, arrivée non fiable : courant contraire dans le Raz de Sein');
  });
  it('once the pass is behind, the hour is back with the delay really taken', () => {
    const now = T0 + 4 * HOUR;
    const a = sail(at(10), 2, now);
    expect(a.basis).toBe('plan');
    expect(plain(arrivalWords(a, now, 'UTC'))).toBe('D’après le plan (19:00), avec 30 min de retard.');
  });
  it('a stream stronger than the boat is told as such', () => {
    const a = sail(A, 1, T0, markDoubt(POINTS, ETAS, { ...doubt, blocked: true }));
    expect(plain(arrivalWords(a, T0, 'UTC'))).toBe('Arrivée non fiable : à l’heure du plan, le courant dans le Raz de Sein est plus fort que votre bateau.');
  });
  it('is kept with the points on the device, and costs nothing to a route without doubt', () => {
    const again = JSON.parse(JSON.stringify(marked)) as typeof marked;
    expect(sail(at(0.05), 2, T0 + 2 * HOUR, again).endMs).toBeNull();
    expect(markDoubt(POINTS, ETAS, null)).toEqual(POINTS);
  });
});
