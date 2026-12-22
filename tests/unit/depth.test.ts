import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { bandOf, shadePixels, type Rgb } from '../../src/layers/depth/bands';
import { decodeDepthTiff, DepthStore, gridAt, gridUrl, levelFor, type DepthGrid } from '../../src/layers/depth/grid';
import { inNarrows, pickSoundings } from '../../src/layers/depth/soundings';

const file = readFileSync('tests/fixtures/depth/trinite.tif');
const bytes = () => file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;

/** A store whose grids all come from one function of the position. */
function storeOf(depth: (lat: number, lon: number) => number, zoom = 12) {
  const store = new DepthStore(async () => new Response());
  const level = levelFor(zoom);
  const fill = (lat: number, lon: number) => {
    const id = gridAt(level, lat, lon);
    const values = new Float32Array(240 * 240);
    for (let r = 0; r < 240; r++) for (let c = 0; c < 240; c++) values[r * 240 + c] = depth((id.j + 1) * level.span - ((r + 0.5) * level.span) / 240, id.i * level.span + ((c + 0.5) * level.span) / 240);
    store.put(id, { width: 240, height: 240, values } satisfies DepthGrid);
  };
  return { store, level, fill };
}

describe('depth grids', () => {
  it('reads metres below the zero as positive depths from the published file', async () => {
    const g = await decodeDepthTiff(bytes());
    expect([g.width, g.height]).toEqual([48, 48]);
    // Entrance of La Trinité, in the last rows of the file: 5 to 10 m of water
    expect(g.values[47 * 48 + 20]).toBeGreaterThan(5);
    expect(g.values[47 * 48 + 20]).toBeLessThan(12);
    // North-west corner is land, above the zero
    expect(g.values[0]).toBeLessThan(-5);
  });

  it('refuses a file that is not a depth grid', async () => {
    await expect(decodeDepthTiff(new TextEncoder().encode('<ows:Exception/>').buffer as ArrayBuffer)).rejects.toThrow();
  });

  it('reads the finest grid only when zoomed in, coarser ones above', () => {
    expect(levelFor(13).spacingM).toBeLessThan(levelFor(9).spacingM);
    expect(levelFor(9).spacingM).toBeLessThan(levelFor(6).spacingM);
  });

  it('names the grid that holds a place, west and south included', () => {
    const id = gridAt(levelFor(13), 47.565, -3.01);
    expect(id.i * 0.25).toBe(-3.25);
    expect(id.j * 0.25).toBe(47.5);
    const url = decodeURIComponent(gridUrl(id));
    expect(url).toContain('coverageId=emodnet__mean');
    expect(url).toMatch(/subset=Lat\(47\.50\d*,47\.74\d*\)/);
    expect(url).toMatch(/subset=Long\(-3\.24\d*,-3\.00\d*\)/);
  });

  it('asks once for a grid however many tiles need it, and keeps it', async () => {
    const fetcher = vi.fn(async () => new Response(bytes()));
    const store = new DepthStore(fetcher);
    const id = gridAt(levelFor(13), 47.565, -3.01);
    await Promise.all([store.load(id), store.load(id)]);
    await store.load(id);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('remembers that a place outside the coverage has no depths', async () => {
    const fetcher = vi.fn(async () => new Response('<x/>', { status: 404 }));
    const store = new DepthStore(fetcher);
    const id = gridAt(levelFor(13), 40.5, -73.6);
    expect(await store.load(id)).toBeNull();
    expect(await store.load(id)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('asks again after a network failure', async () => {
    const fetcher = vi.fn(async (): Promise<Response> => new Response('', { status: 503 }));
    const store = new DepthStore(fetcher);
    const id = gridAt(levelFor(13), 47.565, -3.01);
    await expect(store.load(id)).rejects.toThrow();
    fetcher.mockImplementation(async () => new Response(bytes()));
    expect(await store.load(id)).not.toBeNull();
  });

  it('gives the depth at a place between points, and nothing where no grid is loaded', () => {
    const { store, level, fill } = storeOf((lat) => (lat - 47.5) * 100);
    fill(47.6, -3.1);
    expect(store.depthAt(level, 47.6, -3.1)).toBeCloseTo(10, 1);
    expect(store.depthAt(level, 45, -3.1)).toBeNaN();
  });
});

describe('depth bands', () => {
  it('separates drying ground, 0-2, 2-5, 5-10, 10-20 and deeper', () => {
    expect([-1, 0.5, 3, 7, 15, 40].map(bandOf)).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it('puts a limit value on the shallow side', () => {
    expect(bandOf(2)).toBe(1);
    expect(bandOf(5)).toBe(2);
  });
  it('gives no band to an unknown depth or to ground no tide covers', () => {
    expect(bandOf(NaN)).toBe(-1);
    expect(bandOf(-18)).toBe(-1);
  });
  it('leaves unknown water without colour and draws a line where the band changes', () => {
    const colours: Rgb[] = [0, 1, 2, 3, 4, 5].map((n) => [n * 10, 0, 0]);
    const px = new Uint8ClampedArray(4 * 4 * 4);
    // Columns: unknown, 1 m, 1 m, 8 m
    shadePixels(px, 4, (_row, col) => [NaN, 1, 1, 8][col], colours, [200, 200, 200]);
    const at = (c: number) => [...px.slice(c * 4, c * 4 + 4)];
    expect(at(0)[3]).toBe(0);
    expect(at(1)).toEqual([10, 0, 0, 255]);
    expect(at(2)).toEqual([200, 200, 200, 255]);
    expect(at(3)).toEqual([30, 0, 0, 255]);
  });
});

describe('soundings', () => {
  const box = { west: -3.2, south: 47.55, east: -3.1, north: 47.65 };
  it('writes the shallowest depth of each patch, at its own place, rounded to the shallow side', () => {
    const rock = { lat: 47.6, lon: -3.15 };
    const near = (lat: number, lon: number) => Math.abs(lat - rock.lat) < 0.0006 && Math.abs(lon - rock.lon) < 0.0006;
    const { store, level, fill } = storeOf((lat, lon) => (near(lat, lon) ? 3.9 : 12.4));
    fill(47.6, -3.1501);
    const s = pickSoundings(store, level, box, 16, () => true);
    expect(s.length).toBeGreaterThan(10);
    const three = s.filter((p) => p.label === '3');
    expect(three.length).toBeGreaterThan(0);
    for (const p of three) expect(near(p.lat, p.lon)).toBe(true);
    expect(new Set(s.map((p) => p.label))).toEqual(new Set(['3', '12']));
  });
  it('writes nothing on land, on drying ground or where the depth is unknown', () => {
    const { store, level, fill } = storeOf((lat) => (lat > 47.6 ? NaN : -1));
    fill(47.6, -3.1501);
    expect(pickSoundings(store, level, box, 16, () => true)).toEqual([]);
    const wet = storeOf(() => 8);
    wet.fill(47.6, -3.1501);
    expect(pickSoundings(wet.store, wet.level, box, 16, () => false)).toEqual([]);
  });
});

describe('narrow water', () => {
  const m = 1 / 111_320;
  /** A north-south channel of the given width in metres, centred on 3° W. */
  const channel = (width: number) => (_lat: number, lon: number) => Math.abs(lon + 3) < (width / 2) * (m / Math.cos((47.5 * Math.PI) / 180));

  it('is water with land close on both sides, which one point per 115 m cannot sound', () => {
    expect(inNarrows(channel(250), 47.5, -3)).toBe(true);
    // The Goulet de Brest is 1.8 km wide
    expect(inNarrows(channel(1800), 47.5, -3)).toBe(false);
  });

  it('is not the water beside one shore, nor beside water not read yet', () => {
    expect(inNarrows((_lat, lon) => lon < -2.999, 47.5, -3)).toBe(false);
    expect(inNarrows(() => undefined, 47.5, -3)).toBe(false);
  });
});
