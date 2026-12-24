import { describe, expect, it } from 'vitest';
import { outingWords, type OutingWords } from '../../src/panels/outing';
import { DEFAULT_WINDOW_LIMITS, type HourSample, type WindowLimits } from '../../src/panels/window';

const HOUR = 3600;
const kt = (v: number) => v / 1.943844;
// Wednesday 23 December 2026, 00:00 in Paris (UTC+1); daylight from 9 h to 17 h
const T0 = Date.parse('2026-12-22T23:00:00Z') / 1000;
const at = (h: number) => T0 + h * HOUR;
type Change = (h: number) => Partial<HourSample>;
const format = { speed: (v: number) => `${Math.round(v * 1.943844)} nd`, wave: (v: number) => `${v} m`, rain: (v: number) => `${v} mm/h` };
const say = (nowH: number, change: Change = () => ({}), o: { limits?: Partial<WindowLimits>; mine?: boolean; day?: number; name?: string; tz?: string; hours?: number; outside?: boolean } = {}): OutingWords | null => {
  const samples = Array.from({ length: o.hours ?? 96 }, (_, h): HourSample => ({ t: at(h), wind: kt(12), gust: kt(16), wave: 0.8, rain: 0, day: h % 24 >= 9 && h % 24 < 17, ...change(h) }));
  return outingWords(samples, { ...DEFAULT_WINDOW_LIMITS, ...o.limits }, { now: at(nowH), day: o.day === undefined ? null : { start: o.day, name: o.name! }, tz: o.tz ?? 'Europe/Paris', mine: o.mine ?? false, format: { ...format, outside: o.outside } });
};
const line = (w: OutingWords | null) => (w ? `${w.verdict}${w.text}`.replace(/\u00a0/g, ' ') : null);
/** Gusts of 30 knots over the hours given. */
const gusty = (from: number, to = Infinity): Change => (h) => (h >= from && h < to ? { gust: kt(30) } : {});
const NIGHT_TOO = { daylightOnly: false };

describe('the line of the limits', () => {
  it('speaks of today while hours are left, and never blames it for tomorrow', () => {
    expect(line(say(10.2, gusty(24)))).toBe('Aujourd’hui, dans les limites : maintenant à 17 h.');
    expect(say(10.2, gusty(24))!.ok).toBe(true);
  });

  it('in sheltered waters, says that the sea over the limit is the one outside', () => {
    const rough: Change = () => ({ wave: 3 });
    expect(line(say(10.2, rough, { outside: true }))).toBe('Aujourd’hui, hors limites : mer du large de plus de 2 m.');
    expect(line(say(10.2, rough))).toBe('Aujourd’hui, hors limites : mer de plus de 2 m.');
  });

  it('names tomorrow once the daylight is over, even under a fine evening', () => {
    expect(line(say(22.2, gusty(24, 48)))).toBe('Demain, hors limites : rafales de plus de 25 nd.');
    expect(line(say(22.2))).toBe('Demain, dans les limites : 9 h à 17 h.');
  });

  it('says until when the present is within the limits, when that is too short for an outing', () => {
    const w = say(14.2, gusty(24));
    expect(line(w)).toBe('Aujourd’hui, dans les limites jusqu’à 17 h, puis nuit.');
    expect(w!.ok).toBe(false);
    expect(line(say(10.2, gusty(12)))).toBe('Aujourd’hui, dans les limites jusqu’à 12 h, puis rafales de plus de 25 nd.');
  });

  it('tells the gale that follows an outing', () => {
    expect(line(say(9.2, gusty(14)))).toBe('Aujourd’hui, dans les limites : maintenant à 14 h, puis rafales de plus de 25 nd.');
  });

  it('never hides behind the rain, or behind a lull, the gale that comes later in the day', () => {
    const front: Change = (h) => (h === 12 ? { rain: 3 } : h >= 13 && h < 24 ? { gust: kt(30) } : {});
    expect(line(say(10.2, front))).toBe('Aujourd’hui, dans les limites jusqu’à 12 h, puis pluie, et rafales de plus de 25 nd dès 13 h.');
    // One limit is enough there: three lines of a phone, not five
    expect(line(say(10.2, (h) => ({ ...front(h), ...(h >= 13 ? { wind: kt(24) } : {}) })))).toMatch(/puis pluie, et rafales de plus de 25 nd dès 13 h\.$/);
    const lull: Change = (h) => (h === 14 ? { wind: kt(5), gust: kt(7) } : h >= 15 && h < 24 ? { gust: kt(30) } : {});
    expect(line(say(9.2, lull))).toBe('Aujourd’hui, dans les limites : maintenant à 14 h, puis rafales de plus de 25 nd dès 15 h.');
    // After dark, who sails by day is back
    expect(line(say(10.2, gusty(20, 24)))).toBe('Aujourd’hui, dans les limites : maintenant à 17 h.');
  });

  it('says from when the day goes bad while the present, by night, is fine', () => {
    expect(line(say(6.2, gusty(9)))).toBe('Aujourd’hui, hors limites dès 9 h : rafales de plus de 25 nd.');
    expect(line(say(6.2, gusty(0)))).toBe('Aujourd’hui, hors limites : rafales de plus de 25 nd.');
  });

  it('is about tomorrow in the last minutes of the daylight', () => {
    expect(line(say(15.9))).toBe('Aujourd’hui, dans les limites jusqu’à 17 h, puis nuit.');
    expect(line(say(16.5))).toBe('Demain, dans les limites : 9 h à 17 h.');
  });

  it('is about the day that begins, just after midnight', () => {
    expect(line(say(24.1, gusty(0, 24)))).toBe('Aujourd’hui, dans les limites : 9 h à 17 h.');
  });

  it('follows an outing over midnight for who sails by night', () => {
    expect(line(say(23.8, gusty(30), { limits: NIGHT_TOO }))).toBe('Ce soir, dans les limites : maintenant à demain 6 h, puis rafales de plus de 25 nd.');
    expect(line(say(23.8, gusty(26), { limits: NIGHT_TOO }))).toBe('Ce soir, dans les limites jusqu’à demain 2 h, puis rafales de plus de 25 nd.');
    // Bad until midnight, minutes away: the answer is tomorrow's
    expect(line(say(23.8, gusty(0, 24), { limits: NIGHT_TOO }))).toBe('Demain, dans les limites : 0 h à 24 h.');
  });

  it('stops at the end of tomorrow and never calls the day after « demain »', () => {
    expect(line(say(22.2, () => ({}), { limits: NIGHT_TOO }))).toBe('Ce soir, dans les limites : maintenant à demain 24 h.');
  });

  it('goes by the clock of the place, not by the one of the device', () => {
    // 23:48 in Paris is 18:48 in Martinique, where the day has five hours left
    expect(line(say(23.8, (h) => ({ day: false, ...gusty(29)(h) }), { limits: NIGHT_TOO, tz: 'America/Martinique' }))).toBe('Ce soir, dans les limites : maintenant à minuit, puis rafales de plus de 25 nd.');
  });

  it('follows the day picked on the timeline', () => {
    expect(line(say(10.2, gusty(48, 72), { day: at(48), name: 'Ven. 25' }))).toBe('Ven. 25, hors limites : rafales de plus de 25 nd.');
    expect(line(say(10.2, () => ({}), { day: at(24), name: 'Demain' }))).toBe('Demain, dans les limites : 9 h à 17 h.');
  });

  it('gives every limit crossed by too much, and too light is no danger', () => {
    expect(line(say(10.2, () => ({ wind: kt(24), gust: kt(33), wave: 2.6 })))).toBe('Aujourd’hui, hors limites : vent de plus de 20 nd, rafales de plus de 25 nd, mer de plus de 2 m.');
    expect(line(say(10.2, () => ({ wind: kt(4), gust: kt(6) })))).toBe('Aujourd’hui, trop calme : vent sous 8 nd.');
    // Mostly light, some hours of strong gusts: the danger is told
    expect(line(say(10.2, (h) => ({ wind: kt(4), ...(h % 4 === 0 ? { gust: kt(30) } : {}) })))).toBe('Aujourd’hui, hors limites : rafales de plus de 25 nd.');
    expect(line(say(10.2, () => ({ rain: 3 })))).toBe('Aujourd’hui, trop de pluie : plus de 1 mm/h.');
  });

  it('never takes an unknown for a yes or for a no', () => {
    expect(line(say(10.2, () => ({ wave: null })))).toBe('Aujourd’hui, inconnu : données manquantes.');
    expect(line(say(10.2, () => ({ day: null })))).toBe('Aujourd’hui, inconnu : données manquantes.');
    expect(line(say(10.2, (h) => (h >= 12 ? { wave: null } : {})))).toBe('Aujourd’hui, dans les limites jusqu’à 12 h, puis données manquantes.');
  });

  it('says the day is too short when nothing else is wrong, and dark when there is no day', () => {
    expect(line(say(6.2, (h) => ({ day: h % 24 >= 11 && h % 24 < 13 })))).toBe('Aujourd’hui, trop court : 2 h de suite au plus, pour une sortie de 4 h.');
    expect(line(say(12.2, () => ({ day: false })))).toBe('Demain, nuit toute la journée.');
  });

  it('calls « yours » only the limits that were chosen', () => {
    expect(line(say(10.2, gusty(24), { mine: true }))).toBe('Aujourd’hui, dans vos limites : maintenant à 17 h.');
    expect(line(say(22.2, gusty(24, 48), { mine: true }))).toBe('Demain, hors de vos limites : rafales de plus de 25 nd.');
    expect(line(say(10.2, () => ({ wind: kt(4), gust: kt(6) }), { mine: true }))).toBe('Aujourd’hui, trop calme pour vous : vent sous 8 nd.');
  });

  it('says nothing without a forecast for the day it would speak of', () => {
    expect(say(200)).toBeNull();
    expect(say(22.2, () => ({}), { hours: 24 })).toBeNull();
  });
});
