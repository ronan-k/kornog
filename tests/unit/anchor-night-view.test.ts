import { describe, expect, it } from 'vitest';
import type { NightWind } from '../../src/tools/anchor-night';
import { nightText, type NightFacts } from '../../src/tools/anchor-night-view';
import { DEFAULT_UNITS } from '../../src/data/units';

const KN = 1852 / 3600;
const M = 1852;
const at = (s: string) => Date.parse(s) / 1000;
const FROM = at('2026-12-23T17:20:00+01:00');
const TO = at('2026-12-24T09:00:00+01:00');
const H22 = at('2026-12-23T22:00:00+01:00');
const H2 = at('2026-12-24T02:00:00+01:00');
const H4 = at('2026-12-24T04:00:00+01:00');
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');

const wind = (over: Partial<NightWind> = {}): NightWind => ({
  mean: { ms: 12 * KN, t: H22, dir: 270 },
  gust: { ms: 20 * KN, t: H2 },
  complete: true,
  phases: [{ t: FROM, dir: 270, dirs: [270] }, { t: H4, dir: 0, dirs: [0] }],
  ...over
});
const facts = (over: Partial<NightFacts> = {}): NightFacts => ({
  now: at('2026-12-23T15:00:00+01:00'),
  from: FROM,
  to: TO,
  zone: 'Europe/Paris',
  units: DEFAULT_UNITS,
  forecast: 'ok',
  wind: wind(),
  coast: 'ok',
  shelters: [{ near: 0.4 * M, far: 0.4 * M }, { near: Infinity, far: Infinity }],
  swell: { m: 0.8, t: H2, period: 11, dir: 247 },
  sea: 'read',
  savedAt: null,
  ...over
});
const read = (f: NightFacts) => {
  const t = nightText(f);
  return { period: plain(t.period), lines: t.lines.map(plain), caveat: plain(t.caveat) };
};

describe('« cette nuit au mouillage »', () => {
  it('wind, shore, shift and swell in four lines, with the caveat', () => {
    const t = read(facts());
    expect(t.period).toBe('De 17 h 20 à demain 9 h');
    expect(t.lines).toEqual([
      'Vent d’O jusqu’à 12 nd vers 22 h, rafales 20 nd vers 2 h.',
      'Par vent d’O : côte à 0,4 NM au vent.',
      'Il passe au N vers 4 h : de ce côté, ouvert sur plus de 5 NM.',
      'Houle au large : 0,8 m, 11 s, d’OSO, vers 2 h.'
    ]);
    expect(t.caveat).toMatch(/Côte approximative.*fond.*houle qui contourne une pointe.*rafales locales.*prévision peut se tromper/);
    expect(t.lines.join(' ')).not.toMatch(/bon mouillage|sûr|abrité/);
  });
  it('a range of distances, and a shore that covers only part of the sector', () => {
    expect(read(facts({ shelters: [{ near: 0.4 * M, far: 1.2 * M }, { near: 0.4 * M, far: Infinity }] })).lines.slice(1, 3)).toEqual([
      'Par vent d’O : côte à 0,4 à 1,2 NM au vent.',
      'Il passe au N vers 4 h : de ce côté, côte à 0,4 NM au vent mais ouvert sur plus de 5 NM tout à côté.'
    ]);
    expect(read(facts({ shelters: [{ near: 30, far: 60 }, { near: 30, far: 60 }] })).lines[1]).toBe('Par vent d’O : côte à moins de 0,1 NM au vent.');
  });
  it('several shifts: the first and the most open, and that it turns again', () => {
    const w = wind({ phases: [270, 315, 0, 45].map((dir, i) => ({ t: H22 + i * 7200, dir, dirs: [dir] })) });
    const close = { near: M, far: M };
    expect(read(facts({ wind: w, shelters: [close, close, close, { near: Infinity, far: Infinity }] })).lines[2]).toBe('Il passe au NO vers 0 h (côte à 1,0 NM au vent), puis au NE vers 4 h (ouvert sur plus de 5 NM). Il tourne aussi entre-temps ou après.');
  });
  it('no shift is said only when the night is whole', () => {
    const one = [{ t: FROM, dir: 270, dirs: [270] }];
    expect(read(facts({ wind: wind({ phases: one }) })).lines[2]).toBe('Pas de bascule de 45° ou plus prévue.');
    expect(read(facts({ wind: wind({ phases: one, complete: false }) })).lines[2]).toBe('Prévision incomplète pour la nuit.');
  });
  it('light wind: no direction, no shore', () => {
    const t = read(facts({ wind: wind({ mean: { ms: 6 * KN, t: H22, dir: 270 }, phases: [] }), shelters: [] }));
    expect(t.lines[0]).toBe('Vent faible : 6 nd au plus, rafales 20 nd vers 2 h.');
    expect(t.lines[1]).toBe('Sous 8 nd de vent moyen, sa direction est trop incertaine pour parler d’abri.');
    expect(t.lines).toHaveLength(3);
  });
  it('a coastline that could not be read is said: the shelter is unknown', () => {
    const said = { unreadable: 'Côte non lue : abri inconnu.', 'on-land': 'Point sur la terre : abri inconnu.' };
    for (const coast of ['unreadable', 'on-land'] as const) {
      const t = read(facts({ coast, shelters: [] }));
      expect(t.lines).toEqual(['Vent d’O jusqu’à 12 nd vers 22 h, rafales 20 nd vers 2 h.', said[coast], 'Il passe au N vers 4 h.', 'Houle au large : 0,8 m, 11 s, d’OSO, vers 2 h.']);
      expect(t.caveat).not.toMatch(/Côte/);
    }
    expect(read(facts({ coast: 'pending', shelters: [] })).lines[1]).toBe('Lecture de la côte…');
  });
  it('and so is the side of the coast that could not be read', () => {
    const known = { near: 0.4 * M, far: 0.4 * M };
    expect(read(facts({ shelters: [null, known] })).lines[1]).toBe('Par vent d’O : côte non lue, abri inconnu.');
    expect(read(facts({ shelters: [known, null] })).lines[2]).toBe('Il passe au N vers 4 h : de ce côté, abri inconnu.');
    const w = wind({ phases: [270, 315, 0, 45].map((dir, i) => ({ t: H22 + i * 7200, dir, dirs: [dir] })) });
    // The unknown side comes before one known to be closed
    expect(read(facts({ wind: w, shelters: [known, known, known, null] })).lines[2]).toMatch(/puis au NE vers 4 h \(abri inconnu\)/);
  });
  it('a swell that could not be read is said, whole or in part', () => {
    expect(read(facts({ swell: null })).lines.at(-1)).toBe('Houle inconnue : pas de prévision de mer.');
    expect(read(facts({ swell: null, sea: 'pending' })).lines.at(-1)).toBe('Lecture de la houle…');
    expect(read(facts({ swell: null, sea: 'enclosed' })).lines.join(' ')).not.toMatch(/[Hh]oule/);
    expect(read(facts({ swell: { m: 0.8, t: H2, period: 11, dir: 247, gap: true } })).lines.at(-1)).toBe('Houle au large : 0,8 m, 11 s, d’OSO, vers 2 h, inconnue une partie de la nuit.');
  });
  it('no forecast is said, and an old copy is called old', () => {
    expect(read(facts({ forecast: 'failed', wind: null, swell: null })).lines).toEqual(['Pas de prévision (réseau ?) : rien à dire sur la nuit.']);
    expect(read(facts({ forecast: 'pending', wind: null })).lines).toEqual(['Lecture du vent prévu…']);
    expect(read(facts({ wind: null, swell: null })).lines).toEqual(['La prévision ne donne pas le vent de cette nuit ici.', 'Houle inconnue : pas de prévision de mer.']);
    expect(read(facts({ savedAt: at('2026-12-23T08:00:00+01:00') })).period).toBe('De 17 h 20 à demain 9 h · prévision enregistrée à 8 h, pas à jour');
  });
  it('a figure never parts from its unit', () => {
    expect(nightText(facts()).lines.join(' ')).not.toMatch(/\d (h|nd|M|m|s)\b| :/);
  });
  it('by night: from now until this morning', () => {
    const now = at('2026-12-24T02:00:00+01:00');
    expect(read(facts({ now, from: now })).period).toBe('De maintenant à 9 h');
  });
});
