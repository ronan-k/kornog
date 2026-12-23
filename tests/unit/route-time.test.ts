import { afterEach, describe, expect, it, vi } from 'vitest';

// The device is in Martinique, four hours behind UTC all year
vi.hoisted(() => {
  process.env.TZ = 'America/Martinique';
});

import { arrivalLocal, dayHm, hm, inputValue, inRouteZone, readInput, recallZone, rememberZone, routeZone, sameDay, setRouteZone, zoneSentence, zoneShort } from '../../src/tools/route-time';
import { suggestedArrival } from '../../src/tools/arrive-before';
import { zonesOf } from '../../src/tools/route';

const utc = (m: number, d: number, h: number, min = 0) => Date.UTC(2027, m - 1, d, h, min);
afterEach(() => setRouteZone(null));

describe('the clock of a route', () => {
  it('is that of the device until the forecast has named the zone', () => {
    expect(routeZone()).toBe('America/Martinique');
    expect(hm.format(utc(1, 10, 12))).toBe('08:00');
  });
  it('is that of the start afterwards, winter and summer, for the formatters already made', () => {
    expect(setRouteZone('Europe/Paris')).toBe(true);
    expect(setRouteZone('Europe/Paris')).toBe(false);
    expect(hm.format(utc(1, 10, 12))).toBe('13:00');
    expect(hm.format(utc(7, 10, 12))).toBe('14:00');
    expect(dayHm.format(utc(1, 10, 23, 30))).toBe('lun. 11 00:30');
  });
  it('decides the day: 23:30 UTC is tomorrow in Paris, today in Martinique', () => {
    expect(sameDay(utc(1, 10, 12), utc(1, 10, 23, 30))).toBe(true);
    setRouteZone('Europe/Paris');
    expect(sameDay(utc(1, 10, 12), utc(1, 10, 23, 30))).toBe(false);
  });
  it('a zone the browser does not know changes nothing', () => {
    expect(setRouteZone('Mars/Olympus')).toBe(false);
    expect(routeZone()).toBe('America/Martinique');
  });
  it('six in the evening is six over there', () => {
    setRouteZone('Europe/Paris');
    expect(suggestedArrival(utc(1, 10, 12))).toBe(utc(1, 10, 17));
    // The evening before the clocks change: the next 18:00 is an hour less away
    expect(suggestedArrival(utc(3, 27, 17))).toBe(utc(3, 28, 16));
  });
});

describe('a date and time field', () => {
  it('is written and read by the clock of the route', () => {
    setRouteZone('Europe/Paris');
    expect(inputValue(utc(1, 10, 12, 5))).toBe('2027-01-10T13:05');
    expect(readInput('2027-01-10T13:05')).toBe(utc(1, 10, 12, 5));
    expect(readInput('2027-07-10T13:05')).toBe(utc(7, 10, 11, 5));
    expect(inRouteZone('Europe/London', () => inputValue(utc(1, 10, 12)))).toBe('2027-01-10T12:00');
    expect(routeZone()).toBe('Europe/Paris');
  });
  it('on both sides of the change of March, the missing hour going to the one after', () => {
    setRouteZone('Europe/Paris');
    expect(readInput('2027-03-28T01:59')).toBe(utc(3, 28, 0, 59));
    expect(readInput('2027-03-28T03:00')).toBe(utc(3, 28, 1));
    expect(inputValue(readInput('2027-03-28T02:30'))).toBe('2027-03-28T03:30');
  });
  it('on both sides of the change of October, the hour met twice being the first', () => {
    setRouteZone('Europe/Paris');
    expect(readInput('2027-10-31T01:59')).toBe(utc(10, 30, 23, 59));
    expect(readInput('2027-10-31T02:30')).toBe(utc(10, 31, 0, 30));
    expect(readInput('2027-10-31T03:00')).toBe(utc(10, 31, 2));
  });
  it('empty or cut short, it is no hour', () => {
    expect(readInput('')).toBeNaN();
    expect(readInput('2027-01-10')).toBeNaN();
  });
});

describe('what is said of it', () => {
  it('nothing while both clocks agree', () => {
    expect(zoneSentence(utc(1, 10, 12))).toBeNull();
    setRouteZone('America/Puerto_Rico');
    expect(zoneSentence(utc(1, 10, 12))).toBeNull();
    expect(zoneShort(utc(1, 10, 12))).toBeNull();
  });
  it('the zone and the difference, of the season', () => {
    setRouteZone('Europe/Paris');
    expect(zoneSentence(utc(1, 10, 12))).toBe('Heures de la route : heure d’Europe centrale, 5\u00a0h de plus que sur cet appareil. La frise de la carte garde l’heure de l’appareil.');
    expect(zoneSentence(utc(7, 10, 12))).toContain('6\u00a0h de plus');
    expect(zoneShort(utc(1, 10, 12))).toBe('heure d’Europe centrale (UTC+1)');
    setRouteZone('America/Los_Angeles');
    expect(zoneSentence(utc(1, 10, 12))).toContain('4\u00a0h de moins');
    setRouteZone('Asia/Kolkata');
    expect(zoneSentence(utc(1, 10, 12))).toContain('9\u00a0h\u00a030 de plus');
    setRouteZone('Etc/GMT+1');
    expect(zoneSentence(utc(1, 10, 12))).toContain('Heures de la route : UTC−1, 3\u00a0h de plus');
  });
  it('the hour of the port of arrival, only when it is another one', () => {
    setRouteZone('Europe/Paris', 'Europe/London');
    expect(arrivalLocal(utc(1, 10, 12))).toBe('12:00 heure locale');
    expect(arrivalLocal(utc(1, 10, 23, 30))).toBe('dim. 10 23:30 heure locale');
    setRouteZone('Europe/Paris', 'Europe/Madrid');
    expect(arrivalLocal(utc(1, 10, 12))).toBeNull();
    setRouteZone('Europe/Paris');
    expect(arrivalLocal(utc(1, 10, 12))).toBeNull();
  });
});

describe('the zone of a place', () => {
  it('is kept once known, to open the route again without a jump', () => {
    const p = { lat: 48.7262, lon: -3.9654 };
    expect(recallZone(p)).toBeNull();
    rememberZone(p, 'Europe/Paris');
    expect(recallZone({ lat: 48.7263, lon: -3.9655 })).toBe('Europe/Paris');
    expect(recallZone({ lat: 50.36, lon: -4.14 })).toBeNull();
  });
  it('comes from the answer, both ends; a kept copy that says GMT was asked without a zone', () => {
    expect(zonesOf([{ timezone: 'Europe/Paris' }, {}, { timezone: 'Europe/London' }], false)).toEqual({ start: 'Europe/Paris', end: 'Europe/London' });
    expect(zonesOf([{ timezone: 'GMT' }], false)).toEqual({ start: 'GMT', end: 'GMT' });
    expect(zonesOf([{ timezone: 'GMT' }], true)).toEqual({ start: null, end: null });
    expect(zonesOf([{}], false)).toEqual({ start: null, end: null });
  });
});
