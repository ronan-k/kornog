// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { bestCrew, crewEfficiency, decodeBoats, groupByBrand, searchBoats } from '../../src/tools/boats';
import { bestVmg, chooseBoat, defaultPrefs, loadPolarPrefs, parsePolar, polarSpeed, profilePolar, resolvePolar, savePolarPrefs, setPolarCell } from '../../src/tools/polars';

const text = readFileSync(resolve(__dirname, '../../public/boats/boats.json'), 'utf8');
const raw = JSON.parse(text) as { boats: unknown[][] };
const boats = decodeBoats(raw);
const find = (label: string) => boats.find((b) => b.label === label)!;
const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('the file of boats', () => {
  it('holds hundreds of models in less than 250 KB sent', () => {
    expect(boats.length).toBeGreaterThan(500);
    expect(gzipSync(text).length).toBeLessThan(250_000);
  });

  it('has each model once, under one spelling', () => {
    expect(new Set(boats.map((b) => b.id)).size).toBe(boats.length);
    for (const l of ['J/109', 'JPK 10.10', 'JPK 960', 'Swan 45', 'Beneteau First 31.7', 'Jeanneau Sun Fast 3300', 'Beneteau Oceanis 40', 'X-35', 'Bavaria Cruiser 46', 'Hanse 400', 'Nitro 80', 'Pogo 12.50', 'Class 40', 'Archambault A35']) expect(find(l), l).toBeTruthy();
  });

  it('says how many boats a model rests on: 3 or more, fewer only for the few asked for by name', () => {
    expect(find('J/109').count).toBeGreaterThan(100);
    expect(find('Nitro 80').count).toBe(2);
    const few = boats.filter((b) => b.count < 3).map((b) => b.brand);
    expect(few.every((b) => ['JPK', 'Nitro', 'RM', 'Django'].includes(b))).toBe(true);
  });

  it('tells no boat from another: only names of models, sizes, years and speeds', () => {
    for (const b of raw.boats) {
      expect(b.length).toBeLessThanOrEqual(12);
      expect(b.filter((v) => typeof v === 'string').length).toBeLessThanOrEqual(3);
    }
    expect(text).not.toMatch(/owner|sailnumber|"name"/i);
  });

  it('gives back the certified VMG upwind and downwind, for every boat and every wind', () => {
    const off: string[] = [];
    raw.boats.forEach((row, n) => {
      const polar = boats[n].polar();
      (row[7] as number[]).forEach((up, j) => {
        const best = bestVmg(polar, polar.tws[j]);
        const down = (row[9] as number[])[j] / 100;
        if (Math.abs(best.upwind.vmg / (up / 100) - 1) > 0.02) off.push(`${boats[n].label} ${polar.tws[j]} kn up ${best.upwind.vmg} for ${up / 100}`);
        if (Math.abs(best.downwind.vmg / down - 1) > 0.02) off.push(`${boats[n].label} ${polar.tws[j]} kn down ${best.downwind.vmg} for ${down}`);
      });
    });
    expect(off).toEqual([]);
  });

  it('keeps the certified speeds between the best angles', () => {
    const p = find('J/109').polar();
    expect(polarSpeed(p, 90, 12)).toBeCloseTo(7.59, 2);
    expect(polarSpeed(p, 60, 6)).toBeCloseTo(5.59, 2);
    expect(p.loa).toBeCloseTo(10.76, 2);
    expect(p.boats).toBe(117);
  });
});

describe('finding a boat', () => {
  const first = (q: string) => searchBoats(boats, q)[0]?.label;
  it.each([
    ['j109', 'J/109'], ['J 109', 'J/109'], ['j/109', 'J/109'],
    ['sunfast 3300', 'Jeanneau Sun Fast 3300'], ['first 31.7', 'Beneteau First 31.7'], ['first 317', 'Beneteau First 31.7'],
    ['jpk 1010', 'JPK 10.10'], ['x35', 'X-35'], ['x 332', 'X-332'], ['pogo 12.5', 'Pogo 12.50'], ['nitro', 'Nitro 80'],
    ['swan 45', 'Swan 45'], ['benetau first 40.7', 'Beneteau First 40.7'], ['jeaneau sun odysey 40', 'Jeanneau Sun Odyssey 40'], ['bénéteau océanis 40', 'Beneteau Oceanis 40'],
    ['class40', 'Class 40'], ['first 24 se', 'Seascape 24'], ['gs 40', 'Grand Soleil 40'], ['m34', 'Archambault M34']
  ])('« %s » finds %s', (q, label) => expect(first(q)).toBe(label));

  it('finds nothing rather than something else', () => {
    expect(searchBoats(boats, 'caparos')).toEqual([]);
    expect(searchBoats(boats, 'zodiac 5')).toEqual([]);
  });

  it('groups the brands, the asked order kept', () => {
    const g = groupByBrand(searchBoats(boats, 'first'));
    expect(g[0].brand).toBe('Beneteau');
    expect(groupByBrand(boats).at(-1)!.brand).toBe('');
  });
});

describe('the crew', () => {
  it('sets the efficiency, and is read back from it', () => {
    expect(crewEfficiency('cruise')).toBeLessThan(crewEfficiency('club'));
    expect(crewEfficiency('club')).toBeLessThan(crewEfficiency('race'));
    expect(bestCrew(crewEfficiency('race'))).toBe('race');
    expect(bestCrew(0.7123)).toBeNull();
    // Nobody's arrival times change because the choice now has a name
    expect(bestCrew(defaultPrefs().efficiency)).toBe('club');
  });
});

describe('my boat', () => {
  it('is stored with its polar, so that it works without the file', () => {
    const s = mem();
    savePolarPrefs(chooseBoat(defaultPrefs(), find('J/109').polar()), s);
    const back = loadPolarPrefs(s);
    expect(profilePolar(back).label).toBe('J/109');
    expect(polarSpeed(resolvePolar(back), 90, 12)).toBeCloseTo(7.59, 2);
  });

  it('keeps the last ones, latest first, and the corrections made to them', () => {
    const s = mem();
    let p = chooseBoat(defaultPrefs(), find('J/109').polar());
    p = setPolarCell(p, resolvePolar(p), 3, 2, 9.9);
    for (const l of ['X-35', 'Swan 45', 'J/109']) p = chooseBoat(p, find(l).polar());
    savePolarPrefs(p, s);
    const back = loadPolarPrefs(s);
    expect(back.boats.map((b) => b.label)).toEqual(['J/109', 'Swan 45', 'X-35']);
    expect(resolvePolar(back).speeds[3][2]).toBe(9.9);
    for (const l of ['X-332', 'Hanse 400', 'JPK 960', 'Nitro 80']) p = chooseBoat(p, find(l).polar());
    expect(p.boats).toHaveLength(5);
  });

  it('goes back to a generic boat when what is stored cannot be read', () => {
    const s = mem();
    s.setItem('kornog.polar.v1', JSON.stringify({ profile: 'orc:x', boats: [{ id: 'orc:x', label: 'X', twa: [1], tws: [], speeds: [] }] }));
    expect(loadPolarPrefs(s).profile).toBe(defaultPrefs().profile);
    expect(loadPolarPrefs(s).boats).toEqual([]);
  });
});

describe('rows that end at different angles', () => {
  it('running deeper than the last angle of a wind gains nothing, even when another wind goes further', () => {
    const r = parsePolar('6\t45\t4\t150\t5\n12\t45\t6\t175\t6.5', 'x');
    if (!r.ok) throw new Error(r.error);
    expect(bestVmg(r.polar, 6).downwind.vmg).toBeCloseTo(5 * Math.cos(Math.PI / 6), 1);
  });
});
