import { describe, expect, it } from 'vitest';
import { legNodes, lightSentence, nightNote, passageLight } from '../../src/tools/routing/daylight';

// Lorient on 22 December 2026: sunrise about 08:00 UTC, sunset about 16:24 UTC
const A = { lat: 47.7, lon: -3.4 };
const B = { lat: 47.6, lon: -3.3 };
const at = (h: number, m = 0, day = 22) => Date.UTC(2026, 11, day, h, m);
const trip = (from: number, to: number) => passageLight([{ ...A, tMs: from }, { ...B, tMs: to }]);
const utc = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });

describe('passageLight', () => {
  it('a passage at midday is by day', () => {
    const l = trip(at(10), at(13));
    expect([l.departureDark, l.arrivalDark, l.darkMs]).toEqual([false, false, 0]);
    expect(nightNote(l, utc)).toBeNull();
    expect(lightSentence(l, utc)).toMatch(/^Trajet de jour\. Coucher du soleil à 16:\d\d à l’arrivée\.$/);
  });
  it('an arrival a few minutes after sunset is told, with the time of sunset', () => {
    const l = trip(at(13), at(16, 33));
    expect(l.arrivalDark).toBe(true);
    expect(l.departureDark).toBe(false);
    expect(nightNote(l, utc)).toMatch(/^arrivée de nuit, coucher du soleil 16:[12]\d$/);
  });
  it('a departure before dawn is told, with the time of sunrise', () => {
    expect(nightNote(trip(at(5), at(10)), utc)).toMatch(/^départ de nuit, lever du soleil 0[78]:\d\d$/);
  });
  it('a whole passage in the dark gives both', () => {
    const l = trip(at(20), at(23));
    expect(l.darkMs).toBe(3 * 3_600_000);
    expect(nightNote(l, utc)).toMatch(/^tout le trajet de nuit, coucher du soleil 16:[12]\d, lever 07:[45]\d$/);
  });
  it('a night in the middle of a long passage is not missed', () => {
    const l = trip(at(12), at(12, 0, 23));
    expect([l.departureDark, l.arrivalDark]).toEqual([false, false]);
    expect(l.darkMs).toBeGreaterThan(15 * 3_600_000);
    expect(nightNote(l, utc)).toMatch(/^en partie de nuit, coucher du soleil 16:[12]\d, lever 07:[45]\d$/);
  });
  it('a passage across the 180th meridian is lit by the sun of that place', () => {
    // Fiji: noon is at 0:00 UTC, midnight at 12:00 UTC
    const cross = (from: number, to: number) => passageLight([{ lat: -17, lon: 179.5, tMs: from }, { lat: -17, lon: -179.5, tMs: to }]);
    expect(cross(at(0), at(4)).darkMs).toBe(0);
    expect(cross(at(11), at(13)).darkMs).toBe(2 * 3_600_000);
  });
  it('polar night: says that the sun does not rise', () => {
    const p = { lat: 78, lon: 15 };
    expect(nightNote(passageLight([{ ...p, tMs: at(10) }, { ...p, tMs: at(13) }]), utc)).toBe('tout le trajet de nuit, le soleil ne se lève pas');
  });
  it('reads the nodes of a passage from its legs', () => {
    expect(legNodes([{ from: A, to: B, startMs: 1, endMs: 2 }])).toEqual([{ ...A, tMs: 1 }, { ...B, tMs: 2 }]);
    expect(legNodes([])).toEqual([]);
  });
});
