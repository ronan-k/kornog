import { describe, expect, it } from 'vitest';
import { MemoryCache } from '../../src/data/cache';
import { PointClient } from '../../src/data/point-client';
import { fetchRouteForecast, MAX_SAMPLES, planRoute } from '../../src/tools/route';

// Distances along a meridian on the mean-radius sphere: d = R × Δφ
const R = 6371.0088;
const degForKm = (km: number) => (km / R) * (180 / Math.PI);

const DEP = Date.UTC(2026, 11, 19, 10, 0); // 10:00 UTC
const H = 3_600_000;

/** One location's hourly forecast, 08:00 to 14:00 UTC; each value encodes its hour. */
function fixtureLocation() {
  const hours = [8, 9, 10, 11, 12, 13, 14];
  return {
    latitude: 0,
    longitude: 0,
    hourly: {
      time: hours.map((h) => (DEP + (h - 10) * H) / 1000),
      temperature_2m: hours.map((h) => h + 0.5),
      precipitation: hours.map((h) => h / 10),
      wind_speed_10m: hours.map((h) => h * 2),
      wind_direction_10m: hours.map((h) => h * 10),
      wind_gusts_10m: hours.map((h) => h * 3)
    }
  };
}

class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
}

describe('route weather', () => {
  it('a 100 km route at 50 km/h leaving at 10:00 reaches the 50 km sample at 11:00 and reads that hour', async () => {
    const route = [
      { lat: 45, lon: 5 },
      { lat: 45 + degForKm(100), lon: 5 }
    ];
    const samples = planRoute(route, DEP, 50);
    const mid = samples.find((s) => Math.abs(s.distKm - 50) < 1e-6);
    expect(mid).toBeDefined();
    expect(Math.abs(mid!.etaMs - (DEP + H))).toBeLessThan(1000);

    const client = new PointClient({
      cache: new MemoryCache(),
      storage: new MemStorage(),
      now: () => DEP,
      fetcher: async () => new Response(JSON.stringify(samples.map(() => fixtureLocation())), { status: 200 })
    });
    const { rows } = await fetchRouteForecast(client, samples, DEP);
    const row = rows.find((r) => Math.abs(r.distKm - 50) < 1e-6)!;
    expect(row.hourMs).toBe(DEP + H);
    expect(row.temperature).toBe(11.5);
    expect(row.precipitation).toBeCloseTo(1.1, 6);
    expect(row.wind).toBe(22);
    expect(row.direction).toBe(110);
    expect(row.gusts).toBe(33);
    // The first sample leaves at 10:00 and the last arrives at 12:00
    expect(rows[0].temperature).toBe(10.5);
    expect(rows[rows.length - 1].temperature).toBe(12.5);
  });

  it('samples a 1 200 km route to at most 100 points and reserves the cost before sending', async () => {
    const route = [
      { lat: 40, lon: 3 },
      { lat: 40 + degForKm(600), lon: 3 },
      { lat: 40 + degForKm(1200), lon: 3 }
    ];
    const samples = planRoute(route, DEP, 80);
    expect(MAX_SAMPLES).toBe(100);
    expect(samples.length).toBeLessThanOrEqual(100);
    expect(samples.length).toBeGreaterThan(10);
    expect(samples[samples.length - 1].distKm).toBeCloseTo(1200, 3);

    let reservedAtSend = -1;
    let requests = 0;
    let lastUrl = '';
    const client: PointClient = new PointClient({
      cache: new MemoryCache(),
      storage: new MemStorage(),
      now: () => DEP,
      fetcher: async (url) => {
        requests++;
        lastUrl = url;
        reservedAtSend = client.budget.usage().minute;
        return new Response(JSON.stringify(samples.map(() => fixtureLocation())), { status: 200 });
      }
    });
    await fetchRouteForecast(client, samples, DEP);
    expect(requests).toBe(1);
    // One location costs at least one weighted call: n samples reserve at least n
    expect(reservedAtSend).toBeGreaterThanOrEqual(samples.length);
    const lats = new URL(lastUrl).searchParams.get('latitude')!.split(',');
    expect(lats.length).toBe(samples.length);
    expect(new URL(lastUrl).searchParams.get('wind_speed_unit')).toBe('ms');
  });
});

describe('boat legs', () => {
  it('gives every sample the course of the leg it lies on, including after a corner', () => {
    // North 50 km, then east 50 km
    const corner = { lat: 45 + degForKm(50), lon: 5 };
    const route = [{ lat: 45, lon: 5 }, corner, { lat: corner.lat, lon: 5.7 }];
    const samples = planRoute(route, DEP, 10);
    expect(samples[0].heading).toBeCloseTo(0, 0);
    const onSecondLeg = samples.filter((s) => s.distKm > 51);
    expect(onSecondLeg.length).toBeGreaterThan(0);
    for (const s of onSecondLeg) expect(Math.abs(s.heading! - 90)).toBeLessThan(1);
    const before = samples.filter((s) => s.distKm > 0 && s.distKm < 49);
    for (const s of before) expect(Math.min(s.heading!, 360 - s.heading!)).toBeLessThan(1);
  });

  it('6 knots over 60 nautical miles takes 10 hours', () => {
    const KT = 1.852;
    const route = [{ lat: 45, lon: 5 }, { lat: 45 + degForKm(60 * KT), lon: 5 }];
    const samples = planRoute(route, DEP, 6 * KT);
    expect((samples[samples.length - 1].etaMs - DEP) / H).toBeCloseTo(10, 3);
  });
});

describe('stale route forecast', () => {
  it('reports the oldest cached chunk instead of passing it off as fresh', async () => {
    const route = [{ lat: 45, lon: 5 }, { lat: 45 + degForKm(100), lon: 5 }];
    const samples = planRoute(route, DEP, 50);
    const fake = {
      get: async () => ({ data: samples.map(() => fixtureLocation()), stale: true, fetchedAt: DEP - 3 * 24 * H })
    } as unknown as PointClient;
    const res = await fetchRouteForecast(fake, samples, DEP);
    expect(res.stale).toBe(true);
    expect(res.fetchedAt).toBe(DEP - 3 * 24 * H);
    expect(res.rows).toHaveLength(samples.length);
  });
});
