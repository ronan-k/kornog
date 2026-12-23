import { beforeEach, describe, expect, it } from 'vitest';
import { boatChosen, BUILTIN_POLARS, chooseBoat, defaultPrefs, loadPolarPrefs, savePolarPrefs } from '../../src/tools/polars';
import { shoreText, type ShoreInput } from '../../src/tools/board-data';

const at = (h: number, d = 17) => new Date(2026, 11, d, h).getTime();
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');
const base: ShoreInput = { who: '', boat: '', model: null, from: 'Brest', to: 'Camaret', stops: 0, departureMs: at(9), etaMs: at(12), alarmMs: at(21), waters: 'all', url: null, zone: null };

beforeEach(() => localStorage.clear());

describe('a boat nobody chose', () => {
  it('is known as such, until one is chosen, even the default one', () => {
    expect(boatChosen(loadPolarPrefs())).toBe(false);
    // Another setting saved: still no boat
    savePolarPrefs({ ...defaultPrefs(), calc: 'isochrone' });
    expect(boatChosen(loadPolarPrefs())).toBe(false);
    savePolarPrefs(chooseBoat(loadPolarPrefs(), BUILTIN_POLARS[1]));
    expect(boatChosen(loadPolarPrefs())).toBe(true);
  });
  it('a choice made before this was kept counts when it is not the default', () => {
    const { chosen: _none, ...old } = { ...defaultPrefs(), profile: BUILTIN_POLARS[0].id };
    localStorage.clear();
    savePolarPrefs(old);
    expect(boatChosen(loadPolarPrefs())).toBe(true);
  });
  it('is not named ashore, the name the sailor typed is', () => {
    expect(shoreText(base)).not.toContain('Bateau');
    expect(plain(shoreText({ ...base, boat: 'Gwalarn' }))).toContain('Bateau : Gwalarn\n');
  });
});

describe('what the text ashore covers', () => {
  it('one leg only: said', () => {
    expect(plain(shoreText(base))).toContain('Ce message ne couvre que ce trajet : un retour éventuel n’est pas compris.');
  });
  it('out and back: both legs, one hour of alert', () => {
    const t = plain(shoreText({ ...base, from: 'Camaret', to: 'Brest', departureMs: at(15), etaMs: at(18), url: 'https://k.test/?back', outward: { departureMs: at(9), etaMs: at(12), doubt: null, url: 'https://k.test/?out' } }));
    expect(t).toBe(['Sortie en mer, aller et retour', 'Aller : Brest → Camaret', 'Départ : jeudi 17 décembre à 09:00', 'Arrivée prévue : jeudi 17 décembre vers 12:00', 'Retour : Camaret → Brest', 'Départ : jeudi 17 décembre à 15:00', 'Arrivée prévue : jeudi 17 décembre vers 18:00', 'Si pas de nouvelles jeudi 17 décembre à 21:00, appelle le CROSS au 196.', 'La route aller : https://k.test/?out', 'La route retour : https://k.test/?back'].join('\n'));
  });
});
