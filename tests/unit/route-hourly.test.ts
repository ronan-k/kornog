import { describe, expect, it } from 'vitest';
import { MemoryCache } from '../../src/data/cache';
import { PointClient } from '../../src/data/point-client';
import { fetchRouteHourly, rowsFromBlocks, type RouteSample } from '../../src/tools/route';

const H = 3_600_000;
const DEP = Date.UTC(2026, 11, 19, 10, 0);
const NOW = Date.UTC(2026, 11, 19, 9, 0);

function block(speedMs: number) {
  const time = Array.from({ length: 12 }, (_, i) => (DEP + i * H) / 1000);
  return { hourly: { time, wind_speed_10m: time.map(() => speedMs), wind_direction_10m: time.map(() => 200), wind_gusts_10m: time.map(() => speedMs * 1.4) } };
}

describe('fetchRouteHourly', () => {
  it('returns the whole hourly series of every location from one multi-location request', async () => {
    const urls: string[] = [];
    const client = new PointClient({
      cache: new MemoryCache(),
      now: () => NOW,
      fetcher: async (url) => {
        urls.push(url);
        return new Response(JSON.stringify([block(5), block(6)]), { status: 200, headers: { 'content-type': 'application/json' } });
      }
    });
    const r = await fetchRouteHourly(client, [{ lat: 47.7, lon: -3.4 }, { lat: 47.5, lon: -3.2 }], DEP, DEP + 6 * H, NOW);
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0]).searchParams.get('latitude')).toBe('47.7000,47.5000');
    expect(r.blocks).toHaveLength(2);
    expect(r.blocks[1]!.time).toHaveLength(12);
    expect(r.stale).toBe(false);
  });
  it('rowsFromBlocks reads the hour nearest each arrival time', () => {
    const samples: RouteSample[] = [{ lat: 0, lon: 0, distKm: 0, etaMs: DEP + 3 * H }, { lat: 0, lon: 0, distKm: 5, etaMs: DEP + 3 * H + 5 * 60_000 }];
    const rows = rowsFromBlocks(samples, [block(5).hourly, undefined]);
    expect(rows[0].wind).toBe(5);
    expect(rows[1].wind).toBeNull(); // no data for that location: left empty, never invented
  });
});
