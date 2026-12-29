import { beforeEach, describe, expect, it } from 'vitest';
import { haversine, KM_PER_NM, pathLength, samplePolyline, type LatLon } from '../../src/tools/geo';
import { mercX, mercY } from '../../src/tools/routing/land-grid';
import { LandUnavailableError } from '../../src/tools/routing/land-tiles';
import { forgetWorld, isOcean, oceanRoute, type OceanRoute } from '../../src/tools/routing/ocean';
import { canalsOn, OCEAN_PASSAGES } from '../../src/tools/routing/ocean-passages';
import { coastSentences, followedRoute } from '../../src/tools/route-coast';
import { createWaterService, type WaterAnswer } from '../../src/tools/routing/water-router';

const source = { template: 'x/{z}/{x}/{y}', maxZoom: 14 };
interface Land {
  s: number;
  w: number;
  n: number;
  e: number;
  /** Drawn from this zoom on. */
  minZ?: number;
}

/** A sea with rectangles of land in it, as the tiles would draw them. */
function sea(lands: Land[], reads: string[] = [], lost: (z: number, x: number, y: number) => boolean = () => false) {
  return async (z: number, x: number, y: number) => {
    reads.push(`${z}/${x}/${y}`);
    if (lost(z, x, y)) return null;
    const k = 2 ** z;
    const rings = [Float32Array.from([-0.1, -0.1, 1.1, -0.1, 1.1, 1.1, -0.1, 1.1])];
    for (const l of lands) {
      if ((l.minZ ?? 0) > z) continue;
      const [x0, x1] = [mercX(l.w, k) - x, mercX(l.e, k) - x].map((v) => Math.min(1.1, Math.max(-0.1, v)));
      const [y0, y1] = [mercY(l.n, k) - y, mercY(l.s, k) - y].map((v) => Math.min(1.1, Math.max(-0.1, v)));
      if (x1 > x0 && y1 > y0) rings.push(Float32Array.from([x0, y0, x1, y0, x1, y1, x0, y1]));
    }
    return [rings];
  };
}

const at = (lat: number, lon: number): LatLon => ({ lat, lon });
const nm = (path: LatLon[]) => pathLength(path) / KM_PER_NM;
async function solve(points: LatLon[], lands: Land[], reads?: string[], lost?: Parameters<typeof sea>[2]): Promise<OceanRoute> {
  const r = await oceanRoute(points, source, { readTile: sea(lands, reads, lost), marginKm: 0.5 });
  if (!r.ok) throw new Error(`no way: ${r.reason}`);
  return r;
}
const touches = (path: LatLon[], l: Land) => samplePolyline(path, 5).some((p) => p.lat > l.s && p.lat < l.n && p.lon > l.w && p.lon < l.e);

/** America, from the ice to the Horn, as thin as at Panama all along. */
const AMERICA: Land = { s: -55, w: -79.9, n: 89, e: -79.55 };

beforeEach(forgetWorld);

describe('which routes are ocean crossings', () => {
  it('from a thousand miles, whatever the points between', () => {
    expect(isOcean([at(47.4, -3), at(38.5, -28.6)])).toBe(true);
    expect(isOcean([at(47.4, -3), at(43.4, -8.4)])).toBe(false);
    expect(isOcean([at(47.4, -3), at(43.4, -8.4), at(28.1, -15.4)])).toBe(true);
    expect(isOcean([at(47.4, -3)])).toBe(false);
  });
  it('not a long imported track of many points, nor the polar seas', () => {
    expect(isOcean(Array.from({ length: 40 }, (_, i) => at(20, -60 + i)))).toBe(false);
    expect(isOcean([at(47.4, -3), at(78, 15)])).toBe(false);
  });
});

describe('the way round the world', () => {
  it('follows the great circle over open sea', async () => {
    const ends = [at(45, -10), at(30, -70)];
    const { path, unknown, passages } = await solve(ends, []);
    expect(pathLength(path)).toBeLessThan(haversine(ends[0], ends[1]) * 1.002);
    expect(passages).toEqual([]);
    expect(unknown).toBe(false);
  }, 60_000);

  it('takes the canal through a continent and says so', async () => {
    const { path, passages } = await solve([at(12, -70), at(5, -95)], [AMERICA]);
    expect(passages).toEqual(['panama']);
    expect(canalsOn(path).map((p) => p.id)).toEqual(['panama']);
    expect(path[0].user).toBe(0);
    expect(path[path.length - 1].user).toBe(1);
  }, 60_000);

  it('never goes over the pole: without a canal it is the Horn, far as it is', async () => {
    const wall = { ...AMERICA, w: -100, e: -60 };
    // Europe and Africa, so that the other way round the world is closed too
    const { path, passages } = await solve([at(45, -40), at(45, -130)], [wall, { s: -80, w: 10, n: 89, e: 40 }]);
    expect(passages).toEqual([]);
    expect(Math.min(...path.map((p) => p.lat))).toBeLessThan(-55);
    expect(Math.max(...path.map((p) => p.lat))).toBeLessThan(60);
    expect(touches(path, wall)).toBe(false);
  }, 60_000);

  it('crosses the 180th meridian the short way', async () => {
    const ends = [at(-20, 165), at(-15, -165)];
    const { path } = await solve(ends, []);
    expect(nm(path)).toBeLessThan((haversine(ends[0], ends[1]) / KM_PER_NM) * 1.002);
    expect(path.every((p) => Math.abs(p.lon) <= 180)).toBe(true);
  }, 60_000);

  it('goes round an island only the finer tiles show', async () => {
    const isle = { s: 37.2, w: -41, n: 38.6, e: -39, minZ: 5 };
    const { path } = await solve([at(38, -20), at(38, -60)], [isle]);
    expect(touches(path, isle)).toBe(false);
    // With the berth of the open sea, not the quarter mile of a coastal route
    expect(samplePolyline(path, 5).every((p) => p.lat > 38.6 + 0.1 || p.lat < 37.2 - 0.1 || p.lon > -38.9 || p.lon < -41.1)).toBe(true);
  }, 60_000);

  it('leaves a port by the water it opens on, not across the land behind it', async () => {
    // A long wall just west of the port, open far to the south only
    const wall = { s: 40, w: -10.4, n: 60, e: -10.1 };
    const { path } = await solve([at(45, -10), at(45, -45)], [wall]);
    expect(touches(path, wall)).toBe(false);
    expect(Math.min(...path.map((p) => p.lat))).toBeLessThan(40);
  }, 60_000);

  it('says when part of the coast along the way could not be read', async () => {
    const { unknown } = await solve([at(45, -10), at(30, -70)], [], [], (z, x) => z === 6 && x === 25);
    expect(unknown).toBe(true);
  }, 60_000);

  it('gives up without the map of the world, rather than guess', async () => {
    await expect(solve([at(45, -10), at(30, -70)], [], [], (z) => z === 1)).rejects.toThrow(LandUnavailableError);
  });

  it('reads few tiles', async () => {
    const reads: string[] = [];
    await solve([at(45, -10), at(-30, -150)], [AMERICA], reads);
    expect(new Set(reads).size).toBeLessThan(280);
  }, 60_000);
});

describe('canals', () => {
  it('has each passage once, from open water to open water', () => {
    expect(new Set(OCEAN_PASSAGES.map((p) => p.id)).size).toBe(OCEAN_PASSAGES.length);
    for (const p of OCEAN_PASSAGES.filter((x) => x.canal)) expect(canalsOn(p.track).map((x) => x.id)).toEqual([p.id]);
  });
  it('leads into Istanbul though the sea of Marmara is cut west of where its straits meet', async () => {
    const cut = { s: 30, w: 27.45, n: 50, e: 27.6 };
    // No way back from the Black Sea either
    const north = { s: 41.15, w: 25, n: 50, e: 40 };
    const { path, passages } = await solve([at(38, 24), at(40.9, 28.9)], [cut, north]);
    expect(passages).toContain('dardanelles');
    expect(nm(path)).toBeLessThan(500);
  }, 60_000);
  it('are told on a short route too, and not by who only calls at the entrance', () => {
    expect(canalsOn([at(53.89, 9.13), at(54.29, 9.68), at(54.37, 10.14)]).map((p) => p.id)).toEqual(['kiel']);
    expect(canalsOn([at(9.7, -79.95), at(9.4, -79.92)])).toEqual([]);
  });
});

describe('the water service', () => {
  it('answers an ocean crossing like any other route, with its passages and its stages', async () => {
    const stages: string[] = [];
    const service = createWaterService(sea([AMERICA]), (s) => stages.push(s));
    const a = (await service.handle({ op: 'solve', points: [at(12, -70), at(5, -95)], source })) as WaterAnswer;
    if (!a.ok) throw new Error('no way');
    expect(a.passages).toEqual(['panama']);
    expect(a.crossed).toEqual([0]);
    expect(stages).toEqual(['way', 'ports']);
    expect(await service.handle({ op: 'mask' })).toBeNull();
  }, 60_000);
});

describe('two places a land apart', () => {
  // A long wall from the north down to 30: 325 NM across it, more than a thousand round its end
  const wall = { s: 30, w: -10.4, n: 70, e: -9.6 };
  const ends = [at(46, -14), at(46, -6)];
  const ask = async (points: LatLon[], read: ReturnType<typeof sea>) => (await createWaterService(read).handle({ op: 'solve', points, source })) as WaterAnswer;

  it('far by water, are an ocean crossing though the straight line is short', async () => {
    expect(isOcean(ends)).toBe(false);
    const a = await ask(ends, sea([wall]));
    if (!a.ok) throw new Error('no way');
    expect(a.passages).toEqual([]);
    expect(nm(a.path)).toBeGreaterThan(1900);
    expect(touches(a.path, wall)).toBe(false);
  }, 60_000);

  it('joined by a short way stay an ordinary route', async () => {
    const a = await ask(ends, sea([{ ...wall, s: 44 }]));
    if (!a.ok) throw new Error('no way');
    expect(a.passages).toBeUndefined();
  }, 60_000);

  it('keep their ordinary way when the map of the world cannot be read, as offline in a saved area', async () => {
    // Ends farther apart and a shorter wall, so that the widest area of the ordinary search holds its end
    const a = await ask([at(46, -16), at(46, -4)], sea([{ ...wall, s: 37 }], [], (z) => z === 1));
    if (!a.ok) throw new Error('no way');
    expect(a.passages).toBeUndefined();
    expect(nm(a.path)).toBeGreaterThan(1000);
  }, 60_000);
});

describe('what is told of a canal on an ordinary route', () => {
  const kiel = [at(53.89, 9.13), at(54.29, 9.68), at(54.37, 10.14)];
  const answer = (over: Partial<Extract<WaterAnswer, { ok: true }>> = {}): WaterAnswer => ({ ok: true, path: kiel.map((p, user) => ({ ...p, user })), snaps: [], unknown: false, crossed: [], straightUnknown: false, marginKm: 0.5, zoneLegs: [], reduced: [], direct: [], cellKm: 0.1, fineZoom: 12, ...over });
  it('names it, with what it asks', () => {
    expect(coastSentences(followedRoute(kiel, answer(), true)).join(' ')).toContain('canal de Kiel : transit à préparer');
  });
  it('says nothing twice: an ocean plan names it with its date', () => {
    expect(coastSentences(followedRoute(kiel, answer({ passages: ['kiel'] }), true)).join(' ')).not.toContain('Kiel');
  });
});
