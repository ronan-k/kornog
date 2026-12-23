import { describe, expect, it, vi } from 'vitest';
import { createGaugeClient, gaugeFor, parseGauges, parseLevels, predictedAt } from '../../src/data/tide-gauges';

const NOW = Date.parse('2026-12-23T09:05:00Z') / 1000;
const list = [
  { shom_id: '3', name: 'BREST', latitude: 48.3829, longitude: -4.4948, state: 'OK' },
  { shom_id: '6305', name: 'AUDIERNE', latitude: 48.02155, longitude: -4.537583, state: 'OK' },
  { shom_id: '1', name: 'X', latitude: 'n', longitude: 0 }
];

describe('the gauges', () => {
  it('reads the list and finds the one near a place, none far away', () => {
    const gauges = parseGauges(list);
    expect(gauges.map((g) => g.id)).toEqual(['3', '6305']);
    expect(gaugeFor(gauges, 48.02, -4.54)?.gauge.id).toBe('6305');
    expect(gaugeFor(gauges, 47.2, -1.5)).toBeNull();
  });

  it('reads UTC times and drops absurd or future levels', () => {
    const json = { data: [{ value: 2.5, timestamp: '2026/12/23 09:00:00' }, { value: 99, timestamp: '2026/12/23 09:01:00' }, { value: 'x', timestamp: '2026/12/23 09:02:00' }, { value: 1, timestamp: '2027/01/01 00:00:00' }, { value: 2.4, timestamp: '2026/12/23 08:50:00' }] };
    expect(parseLevels(json, NOW)).toEqual([{ time: NOW - 900, level: 2.4 }, { time: NOW - 300, level: 2.5 }]);
    expect(parseLevels('<html>', NOW)).toEqual([]);
  });

  it('predicts the height only where the gauge is a port Kornog has constants for', () => {
    const [brest] = parseGauges(list);
    const h = predictedAt(brest, NOW)!;
    expect(h).toBeGreaterThan(0);
    expect(h).toBeLessThan(9);
    expect(predictedAt({ ...brest, lat: 43.1, lon: 6 }, NOW)).toBeNull();
  });

  it('asks the gauge for the last three hours and keeps the answer five minutes', async () => {
    let now = NOW * 1000;
    const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('tidegauges') ? list : { data: [{ value: 1.1, timestamp: '2026/12/23 09:00:00' }] }), { status: 200 }));
    const client = createGaugeClient(fetcher, () => now);
    const r = await client.near(48.02, -4.54);
    expect(r?.gauge.name).toBe('Audierne');
    expect(r?.last).toEqual({ time: NOW - 300, level: 1.1 });
    expect(fetcher.mock.calls[1][0]).toContain('/observation/json/6305?sources=1&interval=10&dtStart=2026-12-23T06:00:00Z&dtEnd=2026-12-23T09:10:00Z');
    now += 60_000;
    await client.near(48.02, -4.54);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await client.near(47.2, -1.5)).toBeNull();
  });

  it('leaves out the river flood gauges, whose zero is not always the chart datum', () => {
    expect(parseGauges([{ shom_id: '9', name: 'LA_COTINIERE_VIGICRUES', latitude: 45.91, longitude: -1.33 }])).toEqual([]);
  });

  it('tries the next gauge when the nearest one is silent', async () => {
    const two = [{ shom_id: '1', name: 'MUET', latitude: 48.02, longitude: -4.54 }, { shom_id: '2', name: 'PARLE', latitude: 48.05, longitude: -4.54 }];
    const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('tidegauges') ? two : { data: url.includes('/1?') ? [] : [{ value: 1.1, timestamp: '2026/12/23 09:00:00' }] }), { status: 200 }));
    expect((await createGaugeClient(fetcher, () => NOW * 1000).near(48.02, -4.54))?.gauge.id).toBe('2');
  });

  it('a level older than two hours is not given', async () => {
    const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('tidegauges') ? list : { data: [{ value: 1.1, timestamp: '2026/12/23 06:00:00' }] }), { status: 200 }));
    expect(await createGaugeClient(fetcher, () => NOW * 1000).near(48.02, -4.54)).toBeNull();
  });
});
