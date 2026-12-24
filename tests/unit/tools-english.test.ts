import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IsochroneResult } from '../../src/tools/routing/isochrone';
import type { RunRequest } from '../../src/tools/routing/runner';

const LEG = { index: 0, from: { lat: 48, lon: -5 }, to: { lat: 47.5, lon: -4.5 }, distKm: 1.852, cumKm: 1.852, startMs: 0, endMs: 3_600_000, durationH: 1, headingDeg: 200, twa: 60, twsKn: 12.5, gustKn: 18.25, boatKn: 5.5, alongKn: 5.5, side: 'babord', mode: 'direct', motor: true, motorH: 1, maneuvers: { tacks: 0, gybes: 0 }, lostS: 0, pointOfSail: 'pres' };

beforeEach(() => {
  vi.resetModules();
  localStorage.setItem('kornog.lang.v1', 'en');
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the tools in English', () => {
  it('says where the wind comes from as one says it', async () => {
    const { windFromText } = await import('../../src/data/units');
    expect([270, 45].map(windFromText)).toEqual(['from the west', 'from the northeast']);
  });
  it('says why the search stopped in the page’s language, whatever the worker wrote', async () => {
    const atMs = Date.UTC(2026, 5, 1, 12);
    const answer = (error: object): IsochroneResult => ({ ok: false, error: { message: 'Texte du worker', ...error }, isochrones: [] }) as unknown as IsochroneResult;
    let result = answer({ kind: 'horizon', days: 5 });
    vi.stubGlobal('Worker', class {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      postMessage() {
        queueMicrotask(() => this.onmessage?.({ data: { type: 'done', result } }));
      }
      terminate() {}
    });
    const { runIsochrone } = await import('../../src/tools/routing/runner');
    const said = async () => {
      const r = await runIsochrone({} as RunRequest);
      return r.ok ? '' : r.error.message;
    };
    expect(await said()).toBe('The destination is not reached within 5 days: calculation stopped.');
    result = answer({ kind: 'no-wind', atMs });
    expect(await said()).toMatch(/^No wind data on Mon 1, \d\d:00: calculation stopped, no speed is assumed\.$/);
    result = answer({ kind: 'no-way' });
    expect(await said()).toMatch(/^No way by water/);
  });

  it('drops the sentence about the direct track, as in French', async () => {
    const { coastSentences } = await import('../../src/tools/route-coast');
    const [text] = coastSentences({ answer: { ok: false, reason: 'no-way', index: 1 }, status: 'no-way', points: [], added: 0, directKm: 0 } as never);
    expect(text.replace(/ The direct track.*$/, '')).toBe('No way by water found to waypoint 2 in the area searched.');
  });

  it('writes files for English readers and reads back its own GPX', async () => {
    const { buildCsv, buildGpx, parseGpx } = await import('../../src/tools/routing/plan');
    const [head, row] = buildCsv([LEG] as never, { distUnit: 'NM' }).split('\r\n');
    expect(head).toMatch(/^\uFEFFLeg,Time \(UTC\),True course \(°\),Distance \(NM\)/);
    expect(row.split(',')).toHaveLength(head.split(',').length);
    expect(row).toContain('1.00,12.5,18.3,60,port,');
    const points = [{ lat: 48, lon: -5 }, { lat: 48.1, lon: -5 }, { lat: 48.2, lon: -5 }];
    const gpx = buildGpx({ name: 'Kornog: route', points, names: ['1', '1a', '2'] });
    expect(gpx).toContain('<name>Start</name>');
    expect(gpx).toContain('<type>kornog-coast-turn</type>');
    const back = parseGpx(gpx);
    expect(back.ok && back.points).toEqual([points[0], points[2]]);
  });

  it('marks the engine legs of the plan and names the sides', async () => {
    const { legFlags } = await import('../../src/tools/plan-view');
    const { xteSide } = await import('../../src/tools/nav-math');
    const { formatLatLon } = await import('../../src/tools/geo');
    expect(legFlags(LEG as never)).toEqual(['engine']);
    expect([xteSide(1), xteSide(-1), xteSide(0)]).toEqual(['starboard', 'port', 'centre']);
    expect(formatLatLon(48.38, -4.49)).toBe('48°22.80′\u00a0N, 4°29.40′\u00a0W');
  });

  it('reads a typed decimal comma or point', async () => {
    const { parseNumber } = await import('../../src/tools/polar-view');
    const { parseCoordinates } = await import('../../src/tools/search');
    expect([parseNumber('12,5'), parseNumber('12.5 kn')]).toEqual([12.5, 12.5]);
    expect([parseCoordinates('48.38, -4.49'), parseCoordinates('48,38 -4,49')]).toEqual([{ lat: 48.38, lon: -4.49 }, { lat: 48.38, lon: -4.49 }]);
  });
});
