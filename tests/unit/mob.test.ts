import { describe, expect, it } from 'vitest';
import { destination, type LatLon } from '../../src/tools/geo';
import { distanceText, fallErrorM, formatDm, freshFor, loadMob, markMob, mobReadout, saveMob, sinceText, takeAfter, withFix } from '../../src/tools/mob';
import { distressCall } from '../../src/tools/mob-words';

const T0 = Date.UTC(2026, 11, 23, 22, 59, 0);
const SPOT = { lat: 48.36, lon: -4.6 };
const fix = (p: LatLon, t: number, accuracy = 6) => ({ lat: p.lat, lon: p.lon, t, accuracy, speed: null, heading: null });
const sailing = (cogDeg: number | null) => ({ sogKt: cogDeg === null ? 0.4 : 5, cogDeg, moving: cogDeg !== null, source: 'device' as const });

describe('marking the place', () => {
  it('keeps the position held when the press began', () => {
    const m = markMob(T0, fix(SPOT, T0 - 1000));
    expect(m.fix).toMatchObject({ ...SPOT, t: T0 - 1000, accuracy: 6 });
    expect(m.stale).toBe(false);
  });
  it('marks the last known position with its age when no fresh one is held', () => {
    const m = markMob(T0, fix(SPOT, T0 - 240_000));
    expect(m.stale).toBe(true);
    expect(m.fix!.t).toBe(T0 - 240_000);
  });
  it('takes the first position that comes when there was none at all', () => {
    const none = markMob(T0, null);
    expect(none.fix).toBeNull();
    const got = withFix(none, fix(SPOT, T0 + 9000));
    expect(got.fix).toMatchObject(SPOT);
    expect(got.stale).toBe(true);
    // The place never moves again by itself
    expect(withFix(got, fix(destination(SPOT, 90, 1), T0 + 20_000)).fix).toMatchObject(SPOT);
  });
  it('offers, without taking it, the first position received after an old one', () => {
    const later = destination(SPOT, 90, 0.5);
    const m = withFix(markMob(T0, fix(SPOT, T0 - 240_000)), fix(later, T0 + 20_000));
    expect(m.fix).toMatchObject(SPOT);
    expect(m.after!.t).toBe(T0 + 20_000);
    expect(takeAfter(m).fix!.lon).toBeCloseTo(later.lon, 6);
    expect(takeAfter(m).after).toBeNull();
  });
  it('does not offer a position no closer in time than the one marked', () => {
    const m = withFix(markMob(T0, fix(SPOT, T0 - 30_000)), fix(SPOT, T0 + 60_000));
    expect(m.after).toBeNull();
  });

  const KN8 = 8 / 1.94384;
  const moving = (p: LatLon, t: number, accuracy = 5) => ({ ...fix(p, t, accuracy), speed: KN8 });
  it('a position fourteen seconds old is not that of the press: its error grows with the way made since', () => {
    const m = markMob(T0, moving(SPOT, T0 - 14_000));
    expect(m.stale).toBe(true);
    expect(fallErrorM(m)).toBeCloseTo(5 + 14 * KN8, 0); // 58 m sailed
    expect(markMob(T0, moving(SPOT, T0 - 1000)).stale).toBe(false);
    expect(fallErrorM(markMob(T0, moving(SPOT, T0 - 1000)))).toBeCloseTo(5 + KN8, 0);
  });
  it('counts 8 knots when the speed is not known, or was read too long ago', () => {
    expect(fallErrorM(markMob(T0, fix(SPOT, T0 - 10_000)))).toBeCloseTo(6 + 10 * KN8, 0);
    expect(fallErrorM(markMob(T0, { ...fix(SPOT, T0 - 240_000), speed: 0 }))).toBeCloseTo(6 + 240 * KN8, 0);
    expect(fallErrorM(markMob(T0, { ...fix(SPOT, T0 - 10_000), speed: 0 }))).toBe(16);
  });
  it('takes a better position that comes in the first seconds, before anyone reads it out', () => {
    const later = destination(SPOT, 90, 0.06);
    const m = withFix(markMob(T0, moving(SPOT, T0 - 14_000)), moving(later, T0 + 1000));
    expect(m.fix!.t).toBe(T0 + 1000);
    expect(m).toMatchObject({ stale: false, after: null });
    // The position of the press itself stays: the boat has gone on since
    const good = markMob(T0, moving(SPOT, T0));
    expect(withFix(good, moving(later, T0 + 1000))).toBe(good);
    // The network's position held, then the GPS answers
    expect(withFix(markMob(T0, moving(SPOT, T0, 2000)), moving(later, T0 + 3000)).fix!.accuracy).toBe(5);
  });
  it('later, offers it without moving the mark, whenever it was read', () => {
    const old = markMob(T0, moving(SPOT, T0 - 60_000));
    const m = withFix(old, moving(SPOT, T0 + 2000), KN8, T0 + 30_000);
    expect(m.fix!.t).toBe(T0 - 60_000);
    expect(m.after!.t).toBe(T0 + 2000);
    const coarse = withFix(markMob(T0, moving(SPOT, T0, 2000)), moving(SPOT, T0 + 60_000));
    expect(coarse.after!.accuracy).toBe(5);
  });
});

describe('the way back', () => {
  const m = markMob(T0, fix(SPOT, T0));
  const boat = destination(SPOT, 0, 0.5); // half a kilometre north: the person is due south
  it('gives the bearing, the distance and the side to turn to', () => {
    const r = mobReadout(m, { fix: fix(boat, T0 + 60_000), motion: sailing(90) }, T0 + 61_000);
    expect(r.bearing).toBeCloseTo(180, 0);
    expect(r.distM).toBeCloseTo(500, -1);
    expect(r.relative).toBeCloseTo(90, 0);
    expect(r.fixAgeMs).toBe(1000);
  });
  it('points from the north when the course is not known (slow or stopped)', () => {
    const r = mobReadout(m, { fix: fix(boat, T0 + 60_000), motion: sailing(null) }, T0 + 61_000);
    expect(r.bearing).toBeCloseTo(180, 0);
    expect(r.relative).toBeNull();
  });
  it('works across the 180th meridian', () => {
    const east = { lat: -17, lon: 179.999 };
    const r = mobReadout(markMob(T0, fix(east, T0)), { fix: fix({ lat: -17, lon: -179.999 }, T0 + 1000), motion: sailing(0) }, T0 + 1000);
    expect(r.distM!).toBeLessThan(250);
    expect(r.bearing!).toBeCloseTo(270, 0);
    expect(r.relative!).toBeCloseTo(-90, 0);
  });
  it('a silent GPS gives neither direction nor distance: the last ones are told apart, then forgotten', () => {
    const held = { fix: fix(boat, T0), motion: sailing(90) };
    const old = mobReadout(m, held, T0 + 40_000);
    expect(old).toMatchObject({ silent: true, bearing: null, distM: null, relative: null, near: false });
    expect(old.last!.bearing).toBeCloseTo(180, 0);
    expect(old.last!.distM).toBeCloseTo(500, -1);
    expect(mobReadout(m, held, T0 + 130_000).last).toBeNull();
  });
  it('never says very close once the GPS is silent after the press', () => {
    const at8kn = { fix: fix(SPOT, T0), motion: { ...sailing(90), sogKt: 8 } };
    expect(mobReadout(m, at8kn, T0 + 2000).near).toBe(true);
    for (const s of [11, 30, 119]) expect(mobReadout(m, at8kn, T0 + s * 1000), `${s} s`).toMatchObject({ silent: true, near: false, distM: null, last: null });
  });
  it('gives up sooner the faster the boat goes', () => {
    expect(freshFor(null)).toBeCloseTo(freshFor(8 / 1.94384), -1);
    expect(freshFor(8 / 1.94384) / 1000).toBeCloseTo(9.7, 1);
    expect(freshFor(20 / 1.94384)).toBe(5000);
    expect(freshFor(0)).toBe(15_000);
  });
  it('gives no bearing within the error of the GPS', () => {
    const r = mobReadout(m, { fix: fix(destination(SPOT, 0, 0.01), T0 + 1000, 25), motion: sailing(90) }, T0 + 1000);
    expect(r.near).toBe(true);
    expect(r.bearing).toBeNull();
  });
  it('a coarse position gives no direction, and is never told as very close', () => {
    const away = (km: number, accuracy: number) => mobReadout(m, { fix: fix(destination(SPOT, 90, km), T0 + 60_000, accuracy), motion: sailing(90) }, T0 + 60_000);
    // 1,5 km and 3 km away, known within 2 km
    for (const km of [0.01, 1.5, 3]) expect(away(km, 2000), `${km}`).toMatchObject({ coarse: true, near: false, bearing: null, distM: null, relative: null });
    // Far enough for the error to turn the arrow by less than 30 degrees
    expect(away(5, 2000)).toMatchObject({ coarse: false, near: false });
    expect(away(5, 2000).bearing).toBeCloseTo(270, 0);
    // The error of the mark counts as much as that of the boat
    expect(mobReadout(markMob(T0, fix(SPOT, T0, 2000)), { fix: fix(SPOT, T0 + 1000), motion: sailing(90) }, T0 + 1000)).toMatchObject({ coarse: true, near: false });
  });
  it('gives no way back to a position read long after the fall', () => {
    const late = withFix(markMob(T0, null), fix(SPOT, T0 + 720_000));
    const now = T0 + 730_000;
    for (const km of [0, 0.5]) expect(mobReadout(late, { fix: fix(destination(SPOT, 0, km), now), motion: sailing(90) }, now), `${km}`).toMatchObject({ unplaced: true, near: false, bearing: null, distM: null, relative: null });
    const soon = withFix(markMob(T0, null), fix(SPOT, T0 + 9000));
    expect(mobReadout(soon, { fix: fix(boat, now), motion: sailing(90) }, now)).toMatchObject({ unplaced: false });
    expect(mobReadout(soon, { fix: fix(boat, now), motion: sailing(90) }, now).bearing).toBeCloseTo(180, 0);
  });
  it('says nothing about a way back without a marked place', () => {
    const r = mobReadout(markMob(T0, null), { fix: null, motion: null }, T0 + 5000);
    expect(r).toMatchObject({ bearing: null, distM: null, near: false, fixAgeMs: null });
  });
});

describe('figures', () => {
  it('writes degrees and decimal minutes, carried to the next degree', () => {
    expect(formatDm(48.36, -4.6)).toEqual({ lat: '48° 21,60′ N', lon: '004° 36,00′ O' });
    expect(formatDm(-16.99999, 179.99999)).toEqual({ lat: '17° 00,00′ S', lon: '180° 00,00′ E' });
  });
  it('counts the time across midnight', () => {
    expect(sinceText(9000)).toBe('00:09');
    expect(sinceText(3_600_000 + 65_000)).toBe('1:01:05');
    expect(sinceText(-500)).toBe('00:00');
  });
  it('gives metres close by and miles farther away', () => {
    expect(distanceText(183)).toBe('180 m');
    expect(distanceText(42)).toBe('42 m');
    expect(distanceText(1852 * 1.5)).toBe('1,50 NM');
  });
});

describe('what survives a reload', () => {
  const store = (raw: string | null = null) => {
    let v = raw;
    return { getItem: () => v, setItem: (_k: string, x: string) => void (v = x) };
  };
  it('gives back the same mark', () => {
    const s = store();
    const m = markMob(T0, fix(SPOT, T0 - 1000));
    expect(saveMob(m, s)).toBe(true);
    expect(loadMob(s)).toEqual(m);
    saveMob(null, s);
    expect(loadMob(s)).toBeNull();
  });
  it('tells when it could not be kept, and ignores what it cannot read', () => {
    expect(saveMob(markMob(T0, null), { getItem: () => null, setItem: () => { throw new Error('full'); } })).toBe(false);
    expect(loadMob(store('{"atMs":"x"}'))).toBeNull();
    expect(loadMob(store('nonsense'))).toBeNull();
  });
});

describe('the distress call', () => {
  const boat = { name: 'Cormoran', callsign: 'FXFA', mmsi: '227159280', persons: 4 };
  const m = markMob(T0, fix(SPOT, T0));
  it('follows the French order: call, identification, position, nature, help asked, people, over', () => {
    expect(distressCall('fr', boat, m, 'Europe/Paris')).toEqual([
      'MAYDAY, MAYDAY, MAYDAY',
      'ICI Cormoran, Cormoran, Cormoran',
      'Indicatif Foxtrot, X-ray, Foxtrot, Alfa',
      'MMSI 2 2 7 1 5 9 2 8 0',
      'MAYDAY Cormoran',
      'Position à 23:59, heure locale : 48 degrés 21,60 minutes Nord, 4 degrés 36,00 minutes Ouest',
      'Homme à la mer',
      'Demandons assistance immédiate',
      '4 personnes au total, dont une à la mer',
      'À vous'
    ]);
  });
  it('is the same call in English', () => {
    const e = distressCall('en', boat, m, 'Europe/Paris');
    expect(e[1]).toBe('THIS IS Cormoran, Cormoran, Cormoran');
    expect(e[5]).toBe('Position at 23:59 local time: 48 degrees 21.60 minutes North, 4 degrees 36.00 minutes West');
    expect(e.slice(-4)).toEqual(['Man overboard', 'Require immediate assistance', '4 persons in total, one of them in the water', 'Over']);
  });
  it('leaves blanks to fill in, never an invented figure', () => {
    const l = distressCall('fr', { name: '', callsign: '', mmsi: '', persons: null }, markMob(T0, null), 'Europe/Paris');
    expect(l[1]).toBe('ICI [nom du bateau, 3 fois]');
    expect(l).toContain('Indicatif ou MMSI [à dire s’il existe]');
    expect(l).toContain('Position : [lue sur le GPS du bord, ou distance et direction d’un point connu]');
    expect(l).toContain('[nombre] personnes au total, dont une à la mer');
  });
  it('says that a position read after the fall is that of the boat, and how long after', () => {
    const late = withFix(markMob(T0, null), fix(SPOT, T0 + 720_000));
    expect(distressCall('fr', boat, late, 'Europe/Paris')[5]).toBe('Position du bateau à 00:11, heure locale, 12 minutes après la chute : 48 degrés 21,60 minutes Nord, 4 degrés 36,00 minutes Ouest');
    expect(distressCall('en', boat, late, 'Europe/Paris')[5]).toMatch(/^Position of the boat at 00:11 local time, 12 minutes after the fall: 48 degrees/);
    const soon = withFix(markMob(T0, null), fix(SPOT, T0 + 9000));
    expect(distressCall('fr', boat, soon, 'Europe/Paris')[5]).toMatch(/^Position du bateau à 23:59, heure locale, 9 secondes après la chute : /);
    const hours = withFix(markMob(T0, null), fix(SPOT, T0 + 2 * 3_600_000));
    expect(distressCall('fr', boat, hours, 'Europe/Paris')[5]).toContain(', 2 heures après la chute : ');
  });
  it('says how far off a coarse position may be, instead of reading out its hundredths alone', () => {
    const coarse = markMob(T0, fix(SPOT, T0, 1960));
    expect(distressCall('fr', boat, coarse, 'Europe/Paris')[5]).toMatch(/ 36,00 minutes Ouest, à 2000 mètres près$/);
    expect(distressCall('en', boat, coarse, 'Europe/Paris')[5]).toMatch(/ 36\.00 minutes West, within 2000 metres$/);
    expect(distressCall('fr', boat, markMob(T0, fix(SPOT, T0, 50)), 'Europe/Paris')[5]).not.toContain('près');
  });
  it('says that an old position is only the last known one', () => {
    const l = distressCall('fr', boat, markMob(T0, fix(SPOT, T0 - 240_000)), 'Europe/Paris');
    expect(l[5]).toMatch(/^Dernière position connue, à 23:55, heure locale : 48 degrés/);
  });
});
