import { describe, expect, it, vi } from 'vitest';
import { MarkStore } from '../../src/layers/marks/store';

const index = { date: '2026-12-22', areas: [[47, -6, 49, -4], [49, -6, 50, 0]], cells: ['48_-5', '47_-5'] };
const file = { marks: [['r', 4826420, -465743, 0, 'Mendufa Bian']] };
const make = (fetch: (url: string) => Promise<Response>) => new MarkStore({ index, fetch, url: (k) => `https://x.test/${k}` });

describe('files of marks', () => {
  it('are the ones a box touches, among those that exist', () => {
    const store = make(async () => new Response('{}'));
    expect(store.cellsIn({ west: -4.6, south: 47.9, east: -4.5, north: 48.1 })).toEqual(['47_-5', '48_-5']);
    expect(store.cellsIn({ west: -5.6, south: 48.2, east: -5.5, north: 48.3 })).toEqual([]);
  });

  it('are read once, and again after a failure', async () => {
    let up = false;
    const fetch = vi.fn(async () => {
      if (!up) throw new TypeError('no network');
      return new Response(JSON.stringify(file));
    });
    const store = make(fetch);
    await expect(store.load('48_-5')).rejects.toThrow();
    up = true;
    expect(await store.load('48_-5')).toHaveLength(1);
    await store.load('48_-5');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('are refused when the app page comes back in their place', async () => {
    await expect(make(async () => new Response('<!doctype html>')).load('48_-5')).rejects.toThrow();
    await expect(make(async () => new Response('gone', { status: 404 })).load('48_-5')).rejects.toThrow();
  });

  it('tells a place without marks from a place never read', () => {
    const store = make(async () => new Response('{}'));
    const box = (west: number, south: number, east: number, north: number) => store.covers({ west, south, east, north });
    expect(box(-5.6, 48.2, -5.5, 48.3)).toBe(true);
    // Across two areas
    expect(box(-5, 48.9, -4.5, 49.1)).toBe(true);
    expect(box(-60, 40, -59, 41)).toBe(false);
    expect(box(-4.5, 48.2, -3.5, 48.3)).toBe(false);
  });
});
