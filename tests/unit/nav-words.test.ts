import { describe, expect, it } from 'vitest';
import { nextTurns, nextWords } from '../../src/tools/nav-words';

const at = (number: number, total: number, turn: number | null = null, turns = 0) => ({ index: 1, number, total, turn, turns });

describe('what comes next, in plain words', () => {
  it('says where the boat goes: the name, the arrival, or the point', () => {
    expect(nextWords(at(2, 4), 'Audierne').title).toBe('Audierne');
    expect(nextWords(at(2, 2), null).title).toBe('Vers l’arrivée');
    expect(nextWords(at(2, 4), null).title).toBe('Vers le point 2');
  });
  it('says what follows: the arrival, or how many points are left', () => {
    expect(nextWords(at(3, 4), null).then).toBe('Ensuite, l’arrivée');
    expect(nextWords(at(2, 4), null).then).toBe('Ensuite, encore 2 points');
    expect(nextWords(at(4, 4), 'Audierne').then).toBe('C’est l’arrivée');
    expect(nextWords(at(4, 4), null).then).toBe('');
  });
  it('says the turns to make first, by how many are left and not by their rank', () => {
    expect(nextWords(at(2, 2, 1, 14), null)).toEqual({ title: 'Vers l’arrivée', then: 'D’abord un virage, puis 13 autres' });
    expect(nextTurns(at(2, 2, 13, 14))).toBe('D’abord un virage, puis un autre');
    expect(nextTurns(at(2, 2, 14, 14))).toBe('D’abord un virage');
    expect(nextTurns(at(2, 2))).toBe('');
  });
});
