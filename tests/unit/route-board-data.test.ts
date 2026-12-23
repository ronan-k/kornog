import { describe, expect, it } from 'vitest';
import type { PlanLeg } from '../../src/tools/routing/plan';
import { frenchWaters } from '../../src/tools/french-waters';
import { boardLegs, boardTides, forecastEnd, rescueLine, shoreText, zoneNote } from '../../src/tools/board-data';

const at = (h: number, m = 0, d = 17) => new Date(2026, 11, d, h, m).getTime();
const flat = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');
const p = (lat: number, lon: number) => ({ lat, lon });

describe('the waters where the French number answers', () => {
  it.each([
    ['Dunkerque', 51.06, 2.35], ['Boulogne', 50.74, 1.55], ['Cherbourg', 49.67, -1.62], ['Goury', 49.72, -1.97], ['Chausey', 48.87, -1.82], ['Saint-Malo', 48.65, -2.05],
    ['Ouessant', 48.45, -5.15], ['Raz de Sein', 48.05, -4.78], ['Groix', 47.65, -3.5], ['Arcachon', 44.6, -1.3], ['Hendaye', 43.4, -1.77], ['Port-Vendres', 42.52, 3.12],
    ['Porquerolles', 43.0, 6.2], ['Menton', 43.77, 7.5], ['Ajaccio', 41.9, 8.7], ['Lavezzi', 41.34, 9.25], ['Cap Corse', 43.03, 9.4]
  ])('%s', (_n, lat, lon) => expect(frenchWaters([p(lat, lon)])).toBe('all'));
  it.each([
    ['Guernsey', 49.45, -2.53], ['Jersey', 49.18, -2.12], ['Alderney', 49.73, -2.19], ['Minquiers', 48.97, -2.07], ['Plymouth', 50.35, -4.14], ['Dover', 51.11, 1.33],
    ['Oostende', 51.24, 2.91], ['San Sebastián', 43.33, -2.0], ['Palamós', 41.84, 3.13], ['Sanremo', 43.81, 7.79], ['La Maddalena', 41.21, 9.4], ['Capraia', 43.05, 9.84], ['Fort-de-France', 14.6, -61.07]
  ])('not %s', (_n, lat, lon) => expect(frenchWaters([p(lat, lon)])).toBe('none'));
  it('a route that leaves them, and one that leaves them only between two French points', () => {
    expect(frenchWaters([p(48.72, -3.97), p(50.35, -4.14)])).toBe('part');
    expect(frenchWaters([p(49.65, -1.95), p(48.68, -2.3)])).toBe('part');
    expect(frenchWaters([p(48.38, -4.49), p(48.28, -4.6)])).toBe('all');
  });
});

describe('whom to call', () => {
  it('gives 196 in French waters only', () => {
    expect(flat(rescueLine('all'))).toBe('VHF 16 · CROSS 196');
    expect(flat(rescueLine('part'))).toBe('VHF 16 · en eaux françaises, CROSS 196');
    expect(rescueLine('none')).toBe('VHF\u00a016');
  });
});

describe('the end of the forecast', () => {
  it('six hours after it was fetched, whatever the departure', () => {
    expect(forecastEnd(at(20), at(8, 0, 18), at(20))).toEqual({ ms: at(26), why: 'before' });
    expect(forecastEnd(at(8), at(9), at(8))).toEqual({ ms: at(14), why: null });
  });
  it('an old copy is already past it', () => {
    expect(forecastEnd(at(1), at(9), at(8))).toEqual({ ms: at(7), why: 'past' });
  });
});

describe('the tides at an end of the route', () => {
  it('high and low waters around the hour, from the port close by', () => {
    const t = boardTides(p(48.38, -4.49), at(12))!;
    expect(t.port).toBe('Brest');
    expect(t.minutes).toBeGreaterThan(0);
    expect(t.list).toHaveLength(3);
    expect(t.list[1].t * 1000).toBeGreaterThan(at(12));
    expect(t.list[0].t * 1000).toBeLessThan(at(12));
    expect(t.list.some((e) => e.kind === 'high') && t.list.some((e) => e.kind === 'low')).toBe(true);
  });
  it('none far from a port, none where the port says nothing', () => {
    expect(boardTides(p(47, -6), at(12))).toBeNull();
    expect(boardTides(p(47.6, -2.8), at(12))).toBeNull();
  });
});

describe('the text for someone ashore', () => {
  const base = { who: 'Ronan et Léa', boat: 'Gwalarn', model: 'First 31.7', from: 'Brest', to: 'Camaret', stops: 0, departureMs: at(14), etaMs: at(17, 20), alarmMs: at(20, 20), waters: 'all' as const, url: 'https://kornog.test/?r=1', zone: null };
  it('says who, where, when, and what to do', () => {
    expect(flat(shoreText(base))).toBe(
      ['Sortie en mer', 'À bord : Ronan et Léa', 'Bateau : Gwalarn (First 31.7)', 'Trajet : Brest → Camaret', 'Départ : jeudi 17 décembre à 14:00', 'Arrivée prévue : jeudi 17 décembre vers 17:20', 'Si pas de nouvelles jeudi 17 décembre à 20:20, appelle le CROSS au 196.', 'Ce message ne couvre que ce trajet : un retour éventuel n’est pas compris.', 'La route : https://kornog.test/?r=1'].join('\n')
    );
  });
  it('leaves out what is not known', () => {
    const t = shoreText({ ...base, who: ' ', boat: '', url: null });
    expect(t).not.toMatch(/À bord|La route|undefined|null|\(/);
    expect(flat(t)).toContain('Bateau : First 31.7');
  });
  it('no French number outside French waters', () => {
    const none = flat(shoreText({ ...base, waters: 'none', zone: 'UTC+1' }));
    expect(none).not.toMatch(/196|CROSS/);
    expect(none).toContain('préviens les secours en mer du pays (en mer : VHF 16).');
    expect(none).toContain('Heures données en UTC+1');
    expect(flat(shoreText({ ...base, waters: 'part' }))).toContain('appelle le CROSS au 196 (eaux françaises) ou les secours en mer du pays.');
  });
  it('one line per item, whatever is typed', () => {
    expect(shoreText({ ...base, who: 'Ronan\nBateau : autre' }).split('\n')).toHaveLength(9);
  });
});

it('the hours name their zone when it may not be the reader’s', () => {
  expect(zoneNote(at(12), 'all', 'Europe/Paris')).toBeNull();
  expect(zoneNote(Date.UTC(2026, 11, 17), 'none', 'Europe/London')).toBe('UTC+0');
  expect(zoneNote(Date.UTC(2026, 6, 17), 'part', 'Europe/Paris')).toBe('UTC+2');
  expect(zoneNote(Date.UTC(2026, 11, 17), 'all', 'Asia/Kolkata')).toBe('UTC+5:30');
});

describe('the legs worth a line on paper', () => {
  const leg = (i: number, from: [number, number], to: [number, number], toName: string, patch: Partial<PlanLeg> = {}): PlanLeg => ({ index: i, toName, from: p(...from), to: p(...to), distKm: 1, cumKm: i + 1, startMs: at(8, i * 10), endMs: at(8, i * 10 + 10), durationH: 1 / 6, headingDeg: 0, twsKn: 10, maxTwsKn: 10, gustKn: null, twa: 90, side: 'babord', pointOfSail: 'travers', boatKn: 5, alongKn: 5, mode: 'direct', motor: false, motorH: 0, maneuvers: { tacks: 0, gybes: 0 }, lostS: 0, ...patch });
  it('joins the turns added along the coast when the straight line stays within 0.05 NM of the path', () => {
    const [l, ...rest] = boardLegs([leg(0, [48, -5], [48.02, -5.0005], '1a', { gustKn: 15 }), leg(1, [48.02, -5.0005], [48.04, -5], '1b', { twsKn: 20, durationH: 1 / 2, pointOfSail: 'pres' }), leg(2, [48.04, -5], [48.06, -5], '2')]);
    expect(rest).toEqual([]);
    expect(l).toMatchObject({ toName: '2', distKm: 3, startMs: at(8), endMs: at(8, 30), gustKn: 15, pointOfSail: 'pres' });
    expect(Math.round(l.headingDeg) % 360).toBe(0);
    expect(l.twsKn).toBeCloseTo(16, 5);
  });
  it('keeps the sailor’s own points and the real turns', () => {
    const own = [leg(0, [48, -5], [48.02, -5], '2'), leg(1, [48.02, -5], [48.04, -5], '3')];
    expect(boardLegs(own)).toEqual(own);
    const turn = [leg(0, [48, -5], [48.02, -5.01], '1a'), leg(1, [48.02, -5.01], [48.04, -5], '2')];
    expect(boardLegs(turn)).toEqual(turn);
  });
});
