import { describe, expect, it } from 'vitest';
import { asksForMark, marksNamed } from '../../src/data/mark-search';
import names from '../../src/layers/marks/names.json';
import { markNames } from '../../scripts/build-mark-names.mjs';

const CROUESTY = { lat: 47.54, lon: -2.9 };

describe('marks by name', () => {
  it('has the names of the files of marks (run scripts/build-mark-names.mjs otherwise)', () => {
    expect(names).toEqual(markNames(new URL('../../public/seamarks/', `file://${__filename}`)));
  });

  it('finds a mark, says what it is and where', async () => {
    const [first] = await marksNamed('petit trého', CROUESTY);
    expect(first.name).toBe('Petit Trého');
    expect(first.exact).toBe(true);
    expect(first.detail).toMatch(/bâbord, près de/);
  });

  it('leaves out the words a sailor puts before the name, and accents', async () => {
    expect(asksForMark('bouée cardinale sud er gazeg')).toBe(true);
    expect(asksForMark('Concarneau')).toBe(false);
    const found = await marksNamed('balise petit treho', CROUESTY);
    expect(found[0].name).toBe('Petit Trého');
  });

  it('asks for three letters at least', async () => {
    expect(await marksNamed('er', CROUESTY)).toEqual([]);
  });
});
