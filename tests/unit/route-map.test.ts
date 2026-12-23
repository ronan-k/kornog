import { describe, expect, it, vi } from 'vitest';
import { Waypoints } from '../../src/tools/measure';
import { evaluatePlan } from '../../src/tools/routing/departures';
import type { PlanLeg } from '../../src/tools/routing/plan';
import { attachSheet } from '../../src/ui/sheet';

describe('a tool that places its own points', () => {
  it('decides what a point added is for; the others keep adding at the end', () => {
    const change = vi.fn();
    const place = vi.fn(() => true);
    const wp = new Waypoints(null, 'route', change, place);
    wp.add({ lat: 1, lon: 1 });
    expect(place).toHaveBeenCalledWith({ lat: 1, lon: 1 }, undefined);
    expect(wp.points).toHaveLength(0);
    expect(change).not.toHaveBeenCalled();
    place.mockReturnValue(false);
    wp.add({ lat: 1, lon: 1 });
    expect(wp.points).toHaveLength(1);
  });
});

describe('an optimised plan judged like a departure', () => {
  const H = 3_600_000;
  const at = Date.UTC(2026, 5, 20, 9);
  const leg = (i: number, over: Partial<PlanLeg>): PlanLeg => ({ index: i, from: { lat: 47 + i / 10, lon: -5 }, to: { lat: 47.1 + i / 10, lon: -5 }, distKm: 11, cumKm: 11 * (i + 1), startMs: at + i * H, endMs: at + (i + 1) * H, durationH: 1, headingDeg: 0, twsKn: 10, maxTwsKn: 12, gustKn: 15, twa: 90, side: 'babord', pointOfSail: 'travers', boatKn: 6, alongKn: 6, mode: 'direct', motor: false, motorH: 0, maneuvers: { tacks: 0, gybes: 0 }, lostS: 0, ...over });
  const calm = () => ({ twsKn: 10, twd: 90 });
  it('gives the strongest wind, gusts and waves, the tacking and the engine', () => {
    const e = evaluatePlan([leg(0, {}), leg(1, { mode: 'tack', maxTwsKn: 19, gustKn: 27, motorH: 0.5 })], calm, (p) => (p.lat > 47.15 ? 1.8 : 0.9));
    expect(e).toMatchObject({ ok: true, departureMs: at, durationH: 2, maxWindKn: 19, maxGustKn: 27, gustGaps: 0, maxWaveM: 1.8, waveGaps: 0, beatingShare: 0.5, motorH: 0.5 });
  });
  it('counts what is unknown rather than calling it calm', () => {
    const e = evaluatePlan([leg(0, { gustKn: null })], calm, () => null);
    expect(e).toMatchObject({ maxGustKn: null, gustGaps: 1, maxWaveM: null });
    expect(e.ok && e.waveGaps).toBeGreaterThan(0);
  });
});

describe('the sheet of a tool', () => {
  it('takes the height its content asks for', () => {
    const el = document.createElement('div');
    const inner = document.createElement('div');
    el.append(inner);
    attachSheet(el, 'peek');
    inner.dispatchEvent(new CustomEvent('sheet-snap', { detail: 'half', bubbles: true }));
    expect(el.dataset.snap).toBe('half');
  });
});
