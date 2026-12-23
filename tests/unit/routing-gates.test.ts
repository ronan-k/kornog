import { describe, expect, it } from 'vitest';
import { TIDE_GATES, TOLERANCE_MIN, type TideGate } from '../../src/data/tide-gates';
import { NARROWS } from '../../src/data/stream-atlas';
import { TIDE_PORTS } from '../../src/data/tide-ports';
import { portExtremes } from '../../src/data/tides';
import { streamAt } from '../../src/data/streams';
import { destination, haversine, KM_PER_NM, rad } from '../../src/tools/geo';
import { gateCrossings, gateWindows, gatesOn, timingErrorMin, turnTimes } from '../../src/tools/routing/gates';
import type { RouteNode } from '../../src/tools/routing/passages';

const MIN = 60_000;
const H = 60 * MIN;
const gate = (id: string) => TIDE_GATES.find((g) => g.id === id)!;
const middle = (g: TideGate) => ({ lat: (g.line[0].lat + g.line[1].lat) / 2, lon: (g.line[0].lon + g.line[1].lon) / 2 });
/** Straight through a pass, on the line at `at`, `hours` after leaving. */
function through(g: TideGate, way: 0 | 1, at: number, hours = 1, kn = 6): RouteNode[] {
  const { heading } = g.ways[way];
  const back = destination(middle(g), (heading + 180) % 360, hours * kn * KM_PER_NM);
  const on = destination(middle(g), heading, 6 * KM_PER_NM);
  return [{ ...back, tMs: at - hours * H }, { ...on, tMs: at + (6 / kn) * H }];
}
const from = Date.UTC(2027, 2, 1);
const to = from + 30 * 24 * H;

describe('the rules', () => {
  it('each turn is given within the tolerance by two independent sources', () => {
    for (const g of TIDE_GATES) {
      const highs = portExtremes(TIDE_PORTS.find((p) => p.name === g.port)!, from / 1000, to / 1000).filter((e) => e.kind === 'high').slice(2, -2);
      for (const way of g.ways) {
        const first = way.turns.filter((m) => m.source === 0);
        const agreeing = new Set<number>();
        for (const m of way.turns.filter((x) => x.source !== 0)) {
          const gaps = highs.flatMap((hw) => {
            const at = turnTimes(g, m, hw.t);
            return at === null ? [] : first.map((f) => Math.abs(turnTimes(g, f, hw.t)! - at) / 60);
          });
          gaps.sort((a, b) => a - b);
          // The interval from high to low water varies by a quarter of an hour: nine times out of ten
          if (gaps[Math.floor(gaps.length * 0.9)] <= TOLERANCE_MIN) agreeing.add(m.source);
        }
        expect(agreeing.size, `${g.id} ${way.heading}`).toBeGreaterThan(0);
      }
    }
  });
  it('every source has an address, every port and name is known', () => {
    for (const g of TIDE_GATES) {
      expect(TIDE_PORTS.some((p) => p.name === g.port)).toBe(true);
      expect(NARROWS.some((n) => n.name === g.name)).toBe(true);
      for (const s of g.sources) expect(s.url).toMatch(/^https?:\/\//);
      for (const w of g.ways) for (const m of w.turns) expect(g.sources[m.source]).toBeDefined();
    }
  });
});

describe('the windows', () => {
  it('open after the latest turn of any source and close before the earliest, tide error counted', () => {
    for (const g of TIDE_GATES) {
      const port = TIDE_PORTS.find((p) => p.name === g.port)!;
      const highs = portExtremes(port, from / 1000, to / 1000).filter((e) => e.kind === 'high');
      for (const k of [0, 1] as const) {
        const list = gateWindows(g, k, from + 24 * H, to - 24 * H);
        expect(list.length, g.id).toBeGreaterThan(20);
        const turns = (w: 0 | 1) => highs.flatMap((hw) => g.ways[w].turns.map((m) => turnTimes(g, m, hw.t))).filter((t): t is number => t !== null).map((t) => t * 1000);
        for (const w of list) {
          // No turn, of either side, by any source, inside the window or within the error of the tide
          for (const t of [...turns(0), ...turns(1)]) expect(t > w.fromMs - port.minutes * MIN + 1000 && t < w.toMs + port.minutes * MIN - 1000, `${g.id} ${k}`).toBe(false);
        }
      }
    }
  });
  it('the atlas stream is with the boat all along, and under 5 knots where slack is wanted', () => {
    for (const g of TIDE_GATES) {
      const n = NARROWS.find((x) => x.name === g.name)!;
      if (!n.atlas) continue;
      for (const k of [0, 1] as const)
        for (const w of gateWindows(g, k, from, to))
          for (let t = w.fromMs; t <= w.toMs; t += 5 * MIN) {
            const s = streamAt(n, t / 1000)!;
            // Under half a knot there is no stream to speak of
            if (s.speed * 1.944 > 0.5) expect(Math.cos(rad(s.to - g.ways[k].heading)), `${g.id} ${k} ${new Date(t).toISOString()}`).toBeGreaterThan(0);
            if (g.nearSlack) expect(s.speed * 1.944).toBeLessThanOrEqual(5.01);
          }
    }
  });
  it('near slack, never longer than an hour and a half', () => {
    for (const id of ['raz-de-sein', 'raz-blanchard']) for (const k of [0, 1] as const) for (const w of gateWindows(gate(id), k, from, to)) expect(w.toMs - w.fromMs).toBeLessThanOrEqual(90 * MIN);
  });
});

describe('a route through a pass', () => {
  const g = gate('raz-de-sein');
  const w = gateWindows(g, 1, from + 48 * H, from + 96 * H).find((x) => x.toMs - x.fromMs > 60 * MIN) ?? gateWindows(g, 1, from + 48 * H, to)[0];
  const mid = (w.fromMs + w.toMs) / 2;

  it('is found at its hour, in its direction', () => {
    const [c, ...rest] = gateCrossings(through(g, 1, mid));
    expect(rest).toEqual([]);
    expect(c.gate.id).toBe('raz-de-sein');
    expect(c.way).toBe(1);
    expect(Math.abs(c.atMs - mid)).toBeLessThan(MIN);
    expect(c.state).toBe('good');
    expect(gateCrossings(through(g, 0, mid))[0].way).toBe(0);
  });
  it('against the stream six hours later, and the window named is one the boat can still make', () => {
    const c = gateCrossings(through(g, 1, mid + 6.2 * H), { notBeforeMs: mid + 5.2 * H })[0];
    expect(c.state).toBe('against');
    expect(c.window!.fromMs).toBeGreaterThan(mid + 6 * H);
  });
  it('the nearest window is taken when the boat may leave earlier', () => {
    const c = gateCrossings(through(g, 1, mid + 3 * H), { notBeforeMs: mid - 20 * H })[0];
    expect(c.state).not.toBe('good');
    expect(c.window!.toMs).toBeLessThan(mid + 2 * H);
  });
  it('a long way from the departure narrows the window, then leaves none', () => {
    expect(timingErrorMin(0.5 * H)).toBe(5);
    expect(timingErrorMin(10 * H)).toBe(60);
    const near = gateCrossings(through(g, 1, mid, 1))[0];
    const far = gateCrossings(through(g, 1, mid, 3))[0];
    expect(far.window!.toMs - far.window!.fromMs).toBeLessThan(near.window!.toMs - near.window!.fromMs);
    const tooFar = gateCrossings(through(g, 1, mid, 20))[0];
    expect(tooFar.state).toBe('tight');
    expect([tooFar.window, tooFar.none]).toEqual([null, 'far']);
  });
  it('at the strongest tides the Raz Blanchard has no sure hour, and says why', () => {
    const b = gate('raz-blanchard');
    // Coefficients above 100 around 24 March 2027
    const c = gateCrossings(through(b, 0, Date.UTC(2027, 2, 24, 12)))[0];
    expect([c.window, c.none]).toEqual([null, 'strong']);
  });
  it('a route that crosses no pass, or a pass without a rule, says nothing', () => {
    expect(gateCrossings([{ lat: 47.3, lon: -3.2, tMs: 0 }, { lat: 47.0, lon: -2.6, tMs: 5 * H }])).toEqual([]);
    // Fromveur, Goulet de Brest
    expect(gatesOn([{ lat: 48.52, lon: -4.98 }, { lat: 48.4, lon: -5.09 }])).toEqual([]);
    expect(gatesOn([{ lat: 48.33, lon: -4.7 }, { lat: 48.36, lon: -4.5 }])).toEqual([]);
    // West of the Île de Sein
    expect(gatesOn([{ lat: 48.2, lon: -5.1 }, { lat: 47.8, lon: -5.1 }])).toEqual([]);
  });
  it('every pass is found both ways', () => {
    for (const x of TIDE_GATES) for (const k of [0, 1] as const) {
      const c = gateCrossings(through(x, k, mid));
      expect(c.map((y) => [y.gate.id, y.way])).toEqual([[x.id, k]]);
      expect(haversine(x.line[0], x.line[1])).toBeGreaterThan(1.5);
    }
  });
});
