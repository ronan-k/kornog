import { describe, expect, it, vi } from 'vitest';
import { API } from '../../src/data/point-client';
import { fetchSpots, MAX_SPOTS, peekSpots, spotList } from '../../src/data/spots';

const places = [
  { name: 'Brest', lat: 48.38, lon: -4.49 },
  { name: 'Paris', lat: 48.85, lon: 2.35 }
];
const answer = (wave: number | null) => ({ timezone: 'Europe/Paris', utc_offset_seconds: 3600, hourly: { time: [0, 3600], wind_speed_10m: [5, 6], wave_height: [wave, wave] } });

describe('forecast of all the spots', () => {
  it('asks once for the weather and once for the sea, whatever the number of spots, at its real weight', async () => {
    const get = vi.fn(async (_url: string, _o: { cost: number }) => ({ data: [answer(1), answer(null)], stale: false, fetchedAt: 5 }));
    const { weather, sea } = fetchSpots({ get } as never, places);
    const [w, s] = await Promise.all([weather, sea]);
    expect(get).toHaveBeenCalledTimes(2);
    const url = new URL(get.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe(API.forecast);
    expect(url.searchParams.get('latitude')).toBe('48.3800,48.8500');
    expect(url.searchParams.get('timezone')).toBe('auto');
    expect(get.mock.calls.map((c) => c[1].cost)).toEqual([2, 2]);
    expect(w.data).toHaveLength(2);
    // Inland: no wave at all is « no sea », not a sea of zero
    expect(s.data[0]?.hourly.wave_height).toEqual([1, 1]);
    expect(s.data[1]).toBeNull();
  });
  it('reads the bare answer given for one spot', async () => {
    const get = vi.fn(async () => ({ data: answer(1), stale: true, fetchedAt: 5 }));
    const r = await fetchSpots({ get } as never, places.slice(0, 1)).weather;
    expect(r).toMatchObject({ stale: true, fetchedAt: 5 });
    expect(r.data).toHaveLength(1);
  });
  it('refuses an answer that does not match the spots: a wind never lands on another place', async () => {
    const get = vi.fn(async () => ({ data: [answer(1)], stale: false, fetchedAt: 5 }));
    const r = fetchSpots({ get } as never, places);
    await expect(r.weather).rejects.toThrow();
    await expect(r.sea).rejects.toThrow();
  });
  it('shows the last copy at once when there is one', async () => {
    const peek = vi.fn(async () => ({ data: [answer(1), answer(1)], stale: true, fetchedAt: 5 }));
    expect((await peekSpots({ peek } as never, places))?.weather.fetchedAt).toBe(5);
    peek.mockResolvedValue(null as never);
    expect(await peekSpots({ peek } as never, places)).toBeNull();
  });
  it('lists the home port first, once, and keeps the request reasonable', () => {
    const favs = Array.from({ length: 30 }, (_, i) => ({ name: `F${i}`, lat: 40 + i / 10, lon: 0 }));
    const list = spotList(places[0], [{ ...places[0], name: 'Brest (favori)' }, ...favs]);
    expect(list[0]).toEqual(places[0]);
    expect(list[1].name).toBe('F0');
    expect(list).toHaveLength(MAX_SPOTS);
  });
});
