/**
 * Common boats by brand and model, with a polar for each: medians of public ORC certificates, made by
 * scripts/build-boats.py into public/boats/boats.json. The file is read when a boat is looked for and
 * never before; the boat chosen is then kept whole with the preferences.
 */
import { rad } from './geo';
import { gridOf, MODEL_PREFIX, type Pair, type Polar } from './polars';

/** Dated: a newer file is another address. */
export const BOATS_URL = 'boats/boats.json?v=2026-12-23';

export interface BoatModel {
  id: string;
  /** « » for a model whose builder is not listed. */
  brand: string;
  model: string;
  /** What the boat is called on its own: « Beneteau First 31.7 », « J/109 ». */
  label: string;
  /** Length overall, metres. */
  loa: number;
  /** First and last year of the series on the certificates. */
  years: [number, number] | null;
  /** Boats behind the median. */
  count: number;
  /** Other name it is looked for under. */
  also: string;
  polar(): Polar;
}

type Row = [brand: string, model: string, loa: number, from: number | null, to: number | null, count: number, upAngle: number[], upVmg: number[], downAngle: number[], downVmg: number[], rows: number[][], also?: string];

/** Brands whose models are never called by the brand first. */
const BARE = new Set(['J/Boats', 'X-Yachts', 'Tartan']);

const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const squash = (s: string) => plain(s).replace(/[^a-z0-9]/g, '');

function labelOf(brand: string, model: string): string {
  return !brand || BARE.has(brand) || model.includes(brand) ? model : `${brand} ${model}`;
}

/** Angles added between the last row of the certificates (150°) and a deeper best angle. */
const DEEP = [155, 160, 165, 170, 175];

/**
 * One wind's curve: the best angles, whose speeds give the certified VMG back exactly, and the rows
 * between, none of which makes good more than they do. A row within a degree of a best angle gives
 * way to it.
 */
function curveOf(row: Row, twa: number[], j: number): Pair[] {
  const up = { twa: row[6][j], vmg: row[7][j] / 100 };
  const down = { twa: row[8][j], vmg: row[9][j] / 100 };
  /** Speed whose VMG is the certified one at this angle. */
  const most = (a: number) => (a < 90 ? up.vmg : down.vmg) / Math.abs(Math.cos(rad(a)));
  const rows = twa.map((a, i) => ({ twa: a, kn: row[10][i][j] / 100 }));
  const last = rows[rows.length - 1];
  const deep = DEEP.filter((a) => a < down.twa).map((a) => ({ twa: a, kn: last.kn + ((most(down.twa) - last.kn) * (a - last.twa)) / (down.twa - last.twa) }));
  const between = [...rows, ...deep].filter((p) => Math.abs(p.twa - up.twa) > 1 && Math.abs(p.twa - down.twa) > 1);
  return [{ twa: up.twa, kn: most(up.twa) }, ...between.map((p) => ({ twa: p.twa, kn: p.twa === 90 ? p.kn : Math.min(p.kn, most(p.twa)) })), { twa: down.twa, kn: most(down.twa) }]
    .sort((a, b) => a.twa - b.twa)
    .map((p) => ({ twa: p.twa, kn: Math.round(p.kn * 1000) / 1000 }));
}

export function decodeBoats(file: unknown): BoatModel[] {
  const { twa, tws, boats } = file as { twa: number[]; tws: number[]; boats: Row[] };
  return boats.map((row) => {
    const [brand, model, loa, from, to, count] = row;
    // The dot stays: X4.0 is not X-40
    const id = `${MODEL_PREFIX}${plain(`${brand}${model}`).replace(/[^a-z0-9.]/g, '')}`;
    const label = labelOf(brand, model);
    return {
      id, brand, model, label, loa, count,
      years: from && to ? [from, to] : null,
      also: row[11] ?? '',
      polar: () => {
        const winds = row[7].length;
        return { id, label, tws: tws.slice(0, winds), ...gridOf(Array.from({ length: winds }, (_, j) => curveOf(row, twa, j))), loa, boats: count };
      }
    };
  });
}

let held: Promise<BoatModel[]> | null = null;
/** The list, read once; a failed reading is tried again next time. */
export function loadBoats(get: (url: string) => Promise<Response> = (u) => fetch(u)): Promise<BoatModel[]> {
  held ??= get(BOATS_URL)
    .then((r) => {
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    })
    .then(decodeBoats)
    .catch((e: unknown) => {
      held = null;
      throw e;
    });
  return held;
}

/* ------------------------------------------------------------------ search */

const SHORT: Record<string, string> = { gs: 'grandsoleil', so: 'sunodyssey', sf: 'sunfast', hr: 'hallbergrassy' };

/** One letter added, missing, changed or two swapped. */
function nearly(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [ra, rb] = [a.slice(i), b.slice(i)];
  return ra.slice(1) === rb || ra === rb.slice(1) || ra.slice(1) === rb.slice(1) || (ra[0] === rb[1] && ra[1] === rb[0] && ra.slice(2) === rb.slice(2));
}

/**
 * Models for what was typed, best first: case, accents, spaces, dots and slashes do not count, and a
 * word of five letters or more may have one letter wrong.
 */
export function searchBoats(boats: BoatModel[], query: string): BoatModel[] {
  // « sunfast3300 » and « sun fast 3300 » are cut alike; « 31.7 » stays one word
  const words = plain(query).replace(/[’']/g, '').replace(/(\d)[.,](?=\d)/g, '$1').match(/[a-z]+|\d+/g)?.map((w) => SHORT[w] ?? w) ?? [];
  if (!words.length) return boats;
  const whole = words.join('');
  const scored: { b: BoatModel; s: number }[] = [];
  for (const b of boats) {
    const model = squash(b.model);
    const also = squash(b.also);
    const text = `${squash(b.brand)}${model}`;
    let s = 0;
    if (model === whole || text === whole) s = 5;
    else if (model.startsWith(whole) || text.startsWith(whole)) s = 4;
    else if (also && (also === whole || whole.startsWith(also) || also.startsWith(whole))) s = 3;
    else {
      const parts = plain(`${b.brand} ${b.model}`).replace(/(\d)[.,](?=\d)/g, '$1').match(/[a-z]+|\d+/g) ?? [];
      const exact = words.every((w) => (/\d/.test(w) ? parts.some((p) => p === w) : text.includes(w)));
      if (exact) s = 2.5;
      else if (words.every((w) => (/\d/.test(w) ? parts.some((p) => p.startsWith(w)) : text.includes(w) || (w.length >= 5 && parts.some((p) => nearly(w, p)))))) s = parts.some((p) => words.includes(p) && /\d/.test(p)) ? 2 : 1;
    }
    if (s) scored.push({ b, s });
  }
  // As good a match: the shorter name, then the more common boat
  return scored.sort((a, z) => z.s - a.s || (z.s < 4 ? 0 : squash(a.b.model).length - squash(z.b.model).length) || z.b.count - a.b.count).map((x) => x.b);
}

/** Brands in the order their first model comes. */
export function groupByBrand(boats: BoatModel[]): { brand: string; boats: BoatModel[] }[] {
  const groups = new Map<string, BoatModel[]>();
  for (const b of boats) {
    const g = groups.get(b.brand);
    if (g) g.push(b);
    else groups.set(b.brand, [b]);
  }
  return [...groups].map(([brand, list]) => ({ brand, boats: list }));
}

/* ------------------------------------------------------------------ crew */

/** The predictions are those of a well-sailed boat with racing sails: the crew says how much of it is reached. */
export type Crew = 'cruise' | 'club' | 'race';
const CREWS: Record<Crew, number> = { cruise: 0.75, club: 0.85, race: 0.95 };

export const crewEfficiency = (crew: Crew): number => CREWS[crew];

/** The crew an efficiency stands for; null for one set by hand. */
export function bestCrew(efficiency: number): Crew | null {
  return (Object.keys(CREWS) as Crew[]).find((c) => Math.abs(CREWS[c] - efficiency) < 0.005) ?? null;
}
