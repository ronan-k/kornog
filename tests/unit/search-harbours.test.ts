import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { DEFAULT_UNITS } from '../../src/data/units';
import { findPlaces } from '../../src/tools/place-search';
import { createSearch } from '../../src/tools/search';
import harbours from '../fixtures/geocoding-harbours.json';

/** The service gives ten places at most: where ten villages bear the very name, no harbour is left in its answer. */
const villages = (name: string) => Array.from({ length: 10 }, (_, i) => ({ name, latitude: 43.4 + i / 2, longitude: 1 + i / 3, elevation: 180 + 20 * i, population: 200 + 90 * i, admin1: `Région ${i}`, country: 'France' }));
const context = (results: object[], centre: { lat: number; lng: number } | null = null) => {
  const get = vi.fn(async () => ({ data: { results } }));
  return { get, ctx: { client: { get }, map: centre && { getCenter: () => centre }, settings: { get: () => ({ units: DEFAULT_UNITS }) }, store: { update: vi.fn() }, announce: vi.fn(), notices: { show: vi.fn() } } as unknown as AppContext };
};
const names = async (ctx: AppContext, text: string) => (await findPlaces(ctx, text, new AbortController().signal)).map((p) => p.point!.name);

describe('a harbour whose short name ten villages bear', () => {
  it.each([
    ['Saint-Martin', 'Saint-Martin-de-Ré'],
    ['st martin', 'Saint-Martin-de-Ré'],
    ['Beaulieu', 'Beaulieu-sur-Mer'],
    ['beaulieu sur', 'Beaulieu-sur-Mer']
  ])('%s → %s first, and no village lost', async (text, harbour) => {
    const { ctx, get } = context(villages(text));
    const list = await names(ctx, text);
    expect(list[0]).toBe(harbour);
    expect(list).toHaveLength(11);
    expect(get).toHaveBeenCalledTimes(1);
  });
  it('Saint-Denis, on the real answer of the service: Oléron is in the list, the town of 96,000 too', async () => {
    const list = await names(context((harbours as Record<string, object[]>)['Saint-Denis']).ctx, 'Saint-Denis');
    expect(list).toContain('Saint-Denis-d’Oléron');
    expect(list).toHaveLength(11);
  });
  it('the village stays first when the map is on it', async () => {
    const list = await names(context(villages('Beaulieu'), { lat: 45.9, lng: 2.67 }).ctx, 'Beaulieu');
    expect(list[0]).toBe('Beaulieu');
    expect(list).toContain('Beaulieu-sur-Mer');
  });
  it('is not given twice when the service has it, nor for another name', async () => {
    const own = { name: 'Beaulieu-sur-Mer', latitude: 43.7065, longitude: 7.3317, elevation: 10, population: 3700, country: 'France' };
    expect(await names(context([own]).ctx, 'Beaulieu-sur-Mer')).toEqual(['Beaulieu-sur-Mer']);
    for (const text of ['Saint', 'Martin', 'Saint-Malo', 'Be']) expect((await names(context(villages(text)).ctx, text)).every((n) => n === text)).toBe(true);
  });
});

describe('the search of the map', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it('offers it too', async () => {
    const el = createSearch(context(villages('Saint-Martin')).ctx);
    const input = el.querySelector('input')!;
    input.value = 'Saint-Martin';
    input.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(400);
    const shown = [...el.querySelectorAll('.search__name')].map((x) => x.textContent);
    expect(shown[0]).toBe('Saint-Martin-de-Ré');
    expect(shown).toHaveLength(11);
  });
});
