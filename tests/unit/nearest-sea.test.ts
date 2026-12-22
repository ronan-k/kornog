import { describe, expect, it, vi } from 'vitest';
import { nearestSea } from '../../src/data/nearest-sea';

/** Sea west of 4.6° W, a river 200 m wide along 48.4° N. */
const coast = async (_lat: number, lon: number) => lon < -4.6;
const river = async (lat: number, lon: number) => lon < -4.6 || Math.abs(lat - 48.4) < 0.0009;

describe('nearest sea point', () => {
  it('is null on the water: nothing to say', async () => {
    expect(await nearestSea(48.4, -4.7, coast)).toEqual({ land: false });
  });
  it('finds open water off a place on land, and how far', async () => {
    const r = await nearestSea(48.4, -4.55, coast);
    if (!r?.land || !r.sea) throw new Error('no sea');
    expect(r.sea.lon).toBeLessThan(-4.6);
    expect(r.sea.km).toBeGreaterThan(3.7);
    expect(r.sea.km).toBeLessThan(6);
  });
  it('does not take a river for the sea', async () => {
    const r = await nearestSea(48.402, -4.55, river);
    if (!r?.land || !r.sea) throw new Error('no sea');
    expect(r.sea.lon).toBeLessThan(-4.6);
  });
  it('says land without a sea when the coast is far', async () => {
    expect(await nearestSea(48.4, -2, coast)).toEqual({ land: true, sea: null });
  });
  it('says nothing when the coastline cannot be read', async () => {
    expect(await nearestSea(48.4, -4.55, vi.fn(async () => null))).toBeNull();
  });
});
