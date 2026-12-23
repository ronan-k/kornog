import { describe, expect, it, vi } from 'vitest';
import { coastParts, coastSentences, followedRoute, type CoastStatus } from '../../src/tools/route-coast';
import { routingCaution } from '../../src/tools/route';
import { DEFAULT_SAIL } from '../../src/tools/polars';
import { assumptions, buildGpx, legsFromIsochrone, type AssumptionInput } from '../../src/tools/routing/plan';
import { mercX, mercY } from '../../src/tools/routing/land-grid';
import { WaterRouter, type WaterAnswer } from '../../src/tools/routing/water-router';
import type { WaterShapes } from '../../src/tools/routing/land-tiles';

const A = { lat: 46.5, lon: -4.6 };
const B = { lat: 46.5, lon: -4.2 };
const answer = (over: Partial<Extract<WaterAnswer, { ok: true }>> = {}): WaterAnswer => ({
  ok: true, path: [{ ...A, user: 0 }, { lat: 46.4, lon: -4.5 }, { lat: 46.4, lon: -4.3 }, { ...B, user: 1 }], snaps: [], unknown: false, crossed: [0], straightUnknown: false, zoneLegs: [], marginKm: 0.463, reduced: [], direct: [], cellKm: 0.05, fineZoom: 13, ...over
});

describe('followedRoute', () => {
  it('follows the way round and names the added waypoints after the user’s', () => {
    const f = followedRoute([A, B], answer(), true);
    expect(f.points).toHaveLength(4);
    expect(f.names).toEqual(['1', '1a', '1b', '2']);
    expect(f.status).toBe('avoided');
    expect(f.added).toBe(2);
  });
  it('keeps the straight legs when the way round is switched off, and knows they cross land', () => {
    const f = followedRoute([A, B], answer(), false);
    expect(f.points).toEqual([A, B]);
    expect(f.status).toBe('crossing');
    expect(followedRoute([A, B], answer({ crossed: [], path: [{ ...A, user: 0 }, { ...B, user: 1 }] }), false).status).toBe('avoided');
  });
  it('is partial when a tile was missing', () => {
    expect(followedRoute([A, B], answer({ unknown: true }), true).status).toBe('partial');
  });
  it('without an answer, the straight legs are unchecked, never clear', () => {
    expect(followedRoute([A, B], null, true)).toMatchObject({ points: [A, B], names: ['1', '2'], status: 'unchecked' });
  });
  it('a failure keeps the straight legs and says why', () => {
    const f = followedRoute([A, B], { ok: false, reason: 'inland', index: 1 }, true);
    expect(f.status).toBe('no-way');
    expect(coastSentences(f).join(' ')).toMatch(/point 2/);
  });
});

describe('honest wording', () => {
  const all: CoastStatus[] = ['avoided', 'partial', 'crossing', 'unchecked', 'no-way'];
  it('never claims more than the drawn coastline', () => {
    for (const s of all) {
      expect(routingCaution(false, false, s)).toMatch(/Ne remplace pas la préparation/);
      expect(routingCaution(false, false, s)).not.toMatch(/côtes non prises en compte/);
    }
    expect(routingCaution(false, false, 'avoided')).toMatch(/fonds.*roches.*balisage/);
    expect(routingCaution(false, false, 'unchecked')).toMatch(/côte non vérifiée/i);
    expect(routingCaution(false)).toMatch(/côte non vérifiée/i);
    expect(routingCaution(false, false, 'crossing')).toMatch(/traverse la terre/);
  });
  it('says which point was moved off the land, and how far', () => {
    const f = followedRoute([A, B], answer({ snaps: [{ index: 0, to: A, km: 0.35 }] }), true);
    expect(coastSentences(f).join(' ')).toMatch(/Départ.*350 m/);
    // A harbour is where routes start: said as a fact
    expect(coastSentences(f).join(' ')).toMatch(/Départ : la route commence à l’eau navigable la plus proche/);
  });
  it('only what describes the track may be folded: a missing check, a crossing or a coast shaved on the way may not', () => {
    const kept = (over: Parameters<typeof answer>[0], round = true) => coastParts(followedRoute([A, B], answer(over), round)).filter((x) => !x.note).map((x) => x.text).join(' ');
    const near = { fromKm: 0, toKm: 1, minKm: 0.01 };
    expect(kept({ snaps: [{ index: 0, to: A, km: 0.16 }], reduced: [near] })).toBe('');
    expect(kept({ reduced: [near, { fromKm: 12, toKm: 13, minKm: 0.1 }] })).toMatch(/Distance à la côte réduite/);
    expect(kept({ snaps: [{ index: 0, to: A, km: 1.4 }] })).toMatch(/Départ/);
    expect(kept({}, false)).toMatch(/traverse la terre/);
    expect(kept({ unknown: true })).toMatch(/n’a pas pu être lue/);
    expect(coastParts(followedRoute([A, B], null, true)).every((x) => !x.note)).toBe(true);
  });
  it('names charted dangers only when a leg was bent for them, and never as avoided', () => {
    const plain = coastSentences(followedRoute([A, B], answer(), true)).join(' ');
    expect(plain).toMatch(/Tracé dévié pour contourner la côte ou s’en écarter de 0,25 NM : 2 points/);
    expect(plain).not.toMatch(/danger/i);
    const bent = coastSentences(followedRoute([A, B], answer({ zoneLegs: [0] }), true)).join(' ');
    expect(bent).toMatch(/tenir compte des dangers connus d’OpenStreetMap/);
    expect(bent).not.toMatch(/évit|sûr/);
  });
  it('says when the marks could not all be read', () => {
    expect(coastSentences(followedRoute([A, B], answer({ marksUnread: true }), true)).join(' ')).toMatch(/dangers et des balises n’a pas pu être lue/);
    expect(coastSentences(followedRoute([A, B], answer(), true)).join(' ')).not.toMatch(/pas pu être lue/);
  });
  it('lists the coast in the assumptions', () => {
    const base: AssumptionInput = { calc: 'polar', profileLabel: 'x', imported: false, edited: false, settings: DEFAULT_SAIL, marginPct: 0, stepMin: 60, fetchedAt: 0, stale: false };
    const get = (a: AssumptionInput, l: string) => assumptions(a).find((r) => r.label === l)?.value ?? '';
    expect(get({ ...base, coast: { status: 'avoided', cellKm: 0.1 } }, 'Côte')).toMatch(/fond de carte.*100 m/);
    expect(get({ ...base, coast: { status: 'unchecked' } }, 'Côte')).toMatch(/non vérifié/);
    expect(get(base, 'Côte')).toMatch(/non vérifié/);
    expect(get({ ...base, coast: { status: 'avoided', cellKm: 0.1 } }, 'Non modélisé')).toMatch(/profondeurs.*roches.*balisage.*trafic.*marée.*réglementées/);
  });
});

describe('plan', () => {
  it('marks a passage made good by tacking', () => {
    const legs = legsFromIsochrone([{ ...A, tMs: 0 }, { ...B, tMs: 3_600_000, twa: 20, mode: 'tack' }], DEFAULT_SAIL);
    expect(legs[0].mode).toBe('tack');
  });
  it('names the GPX points as on the plan', () => {
    const gpx = buildGpx({ name: 'x', points: [A, B, A], names: ['1', '1a', '2'] });
    expect(gpx).toContain('<name>Départ</name>');
    expect(gpx).toContain('<name>Point 1a</name>');
    expect(gpx).toContain('<name>Point 2</name>');
  });
});

describe('WaterRouter (no Worker here: runs inline)', () => {
  const FULL = Float32Array.from([-0.1, -0.1, 1.1, -0.1, 1.1, 1.1, -0.1, 1.1]);
  const readTile = async (): Promise<WaterShapes> => [[FULL]];
  it('answers with plain data and hands over the mask', async () => {
    const r = new WaterRouter({ readTile });
    const a = await r.solve([A, B], { template: '', maxZoom: 14 });
    expect(a).toMatchObject({ ok: true, crossed: [], unknown: false });
    const land = await r.mask();
    expect(land!.passable.length).toBe(land!.grid.w * land!.grid.h);
    expect(structuredClone(land)!.grid.w).toBe(land!.grid.w);
    expect(await r.check([A, B])).toMatchObject({ changed: false, checked: true });
  });
  /** A channel 330 m wide between two lands, with an islet in it that only the fine tiles show. */
  const channel = (missing: boolean) => async (z: number, x: number, y: number): Promise<WaterShapes | null> => {
    const n = 2 ** z;
    const hole = (s: number, w: number, no: number, e: number) => Float32Array.from([[s, w], [no, w], [no, e], [s, e]].flatMap(([la, lo]) => [mercX(lo, n) - x, mercY(la, n) - y]));
    const islet = hole(46.9992, -3.81, 47.0008, -3.8);
    const inTile = islet.some((v, i) => i % 2 === 0 && v >= 0 && v <= 1 && islet[i + 1] >= 0 && islet[i + 1] <= 1);
    if (missing && z >= 13 && inTile) return null;
    return [[FULL, hole(47.0015, -3.95, 47.03, -3.65), hole(46.95, -3.95, 46.9985, -3.65), ...(z >= 13 && !missing ? [islet] : [])]];
  };
  const ENDS = [{ lat: 47, lon: -4 }, { lat: 47, lon: -3.6 }];
  it('reads the fine tiles along the straight legs too: an islet there is a crossing', async () => {
    const a = await new WaterRouter({ readTile: channel(false) }).solve(ENDS, { template: '', maxZoom: 14 }, 1.852);
    if (!a.ok) throw new Error(a.reason);
    expect(a.path.length).toBeGreaterThan(2);
    expect(a.crossed).toEqual([0]);
    expect(followedRoute(ENDS, a, false).status).toBe('crossing');
  });
  it('a tile missing along a straight leg leaves it partly checked, even when the way round is known', async () => {
    const a = await new WaterRouter({ readTile: channel(true) }).solve(ENDS, { template: '', maxZoom: 14 }, 1.852);
    if (!a.ok) throw new Error(a.reason);
    expect(a.unknown).toBe(false);
    expect(followedRoute(ENDS, a, false).status).toBe('partial');
    expect(followedRoute(ENDS, a, true).status).toBe('avoided');
  });
  it('bends a leg clear of the coast round a charted rock, says which, and keeps doing so when the path is asked again', async () => {
    const rock = { kind: 'rock' as const, lat: 46.5, lon: -4.4 };
    const r = new WaterRouter({ readTile });
    const plain = await r.solve([A, B], { template: '', maxZoom: 14 });
    expect(plain).toMatchObject({ ok: true, zoneLegs: [] });
    const a = await r.solve([A, B], { template: '', maxZoom: 14 }, undefined, [rock]);
    if (!a.ok) throw new Error(a.reason);
    expect(a.zoneLegs).toEqual([0]);
    expect(a.crossed).toEqual([]);
    expect(a.path.length).toBeGreaterThan(2);
    const again = await r.again();
    expect(again).toMatchObject({ ok: true, zoneLegs: [0] });
    // The mask handed to the optimised routing is closed on the rock
    const land = (await r.mask())!;
    const at = Math.floor(mercY(rock.lat, land.grid.world) - land.grid.y0) * land.grid.w + Math.floor(mercX(rock.lon, land.grid.world) - land.grid.x0);
    expect(land.passable[at]).toBe(0);
    // Switched off, the straight leg is kept and is not said to cross land
    expect(followedRoute([A, B], a, false)).toMatchObject({ points: [A, B], status: 'avoided' });
  });
  it('drops the earlier request when a new one comes', async () => {
    const slow = vi.fn((_z: number, _x: number, _y: number, signal?: AbortSignal) => new Promise<WaterShapes>((ok, no) => {
      const t = setTimeout(() => ok([[FULL]]), 30);
      signal?.addEventListener('abort', () => { clearTimeout(t); no(signal.reason); });
    }));
    const r = new WaterRouter({ readTile: slow });
    const first = r.solve([A, B], { template: '', maxZoom: 6 });
    const second = r.solve([A, { lat: 46.5, lon: -4.3 }], { template: '', maxZoom: 6 });
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await expect(second).resolves.toMatchObject({ ok: true });
  });
});
