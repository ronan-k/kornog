import { describe, expect, it } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { haversine, KM_PER_NM } from '../../src/tools/geo';
import { gateCrossings } from '../../src/tools/routing/gates';
import { judge, type DepartureOk } from '../../src/tools/routing/departures';
import { crossings, crossingText, trackNodes, type RouteNode } from '../../src/tools/routing/passages';

const H = 3_600_000;
const paris = (local: string) => Date.parse(`${local}:00+01:00`);
const hm = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
/** Southbound through the Raz de Sein at 6 knots, passing the narrows itself at `at`. */
const NORTH = { lat: 48.25, lon: -4.76 };
const SOUTH = { lat: 47.85, lon: -4.76 };
function south(at: number, kn = 6): RouteNode[] {
  const h = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => (haversine(a, b) / KM_PER_NM / kn) * H;
  const raz = { lat: 48.041, lon: -4.76 };
  return [{ ...NORTH, tMs: at - h(NORTH, raz) }, { ...SOUTH, tMs: at + h(raz, SOUTH) }];
}
const calm = () => ({ twsKn: 6, twd: 0 });
// High water at Brest on 25 December 2026: 05:32. The stream sets north hard four hours before, south two hours after
const AGAINST = paris('2026-12-25T01:30');
const WITH = paris('2026-12-25T07:30');

describe('crossings of the known passages', () => {
  it('names the passage, when it is crossed and the stream against the boat', () => {
    const [c, ...rest] = crossings(south(AGAINST), calm);
    expect(rest).toEqual([]);
    expect(c.name).toBe('Raz de Sein');
    // Eight kilometres on each side at 6 knots: about 43 minutes before and after
    expect((AGAINST - c.fromMs) / 60_000).toBeGreaterThan(35);
    expect((AGAINST - c.fromMs) / 60_000).toBeLessThan(50);
    expect(c.toMs).toBeGreaterThan(AGAINST);
    expect(c.stream!.way).toBe('against');
    expect(c.stream!.kn).toBeGreaterThan(5);
    expect(c.stream!.kn).toBeLessThan(8);
    expect(c.against).toBe(true);
    expect(c.windAgainst).toBe(false);
  });
  it('the turn comes after, when the stream leaves the boat’s bow', () => {
    const c = crossings(south(AGAINST), calm)[0];
    const turn = c.stream!.turnMs!;
    expect(turn).toBeGreaterThan(AGAINST);
    expect(turn).toBeLessThan(paris('2026-12-25T07:00'));
  });
  it('when the stream turns on the way, tells the contrary one that makes it unwise, and always the turn', () => {
    // Camaret to Audierne: the course turns east after the narrows
    const pts = [{ lat: 48.27, lon: -4.68 }, { lat: 48.05, lon: -4.78 }, { lat: 47.99, lon: -4.6 }];
    for (let i = 0; i < 96; i++) {
      let t = paris('2026-12-22T16:00') + i * (H / 2);
      const nodes = pts.map((p, k) => ({ ...p, tMs: k ? (t += (haversine(pts[k - 1], p) / KM_PER_NM / 5) * H) : t }));
      const c = crossings(nodes, calm).find((x) => x.name === 'Raz de Sein')!;
      if (c.against) expect(c.stream!.way, `${i}`).toBe('against');
      expect(c.stream!.turnMs, `${i}`).not.toBeNull();
    }
  });
  it('a stream on the beam of more than half the boat’s speed is told apart', () => {
    // Eastbound off the Raz while the stream sets north
    const east = (kn: number) => crossings([{ lat: 48.041, lon: -4.8, tMs: AGAINST }, { lat: 48.041, lon: -4.72, tMs: AGAINST + (haversine({ lat: 48.041, lon: -4.8 }, { lat: 48.041, lon: -4.72 }) / KM_PER_NM / kn) * H }], calm)[0];
    expect(east(4).across).toBe(true);
    expect(east(8).across).toBe(true);
    expect(east(20).across).toBe(false);
    // A slow boat is swept by less than two knots, as the rule on screen says
    const slow = Array.from({ length: 96 }, (_, i) => paris('2026-12-17T00:00') + i * (H / 4))
      .map((t) => crossings([{ lat: 48.041, lon: -4.765, tMs: t }, { lat: 48.041, lon: -4.755, tMs: t + (haversine({ lat: 48.041, lon: -4.765 }, { lat: 48.041, lon: -4.755 }) / KM_PER_NM / 3) * H }], calm)[0])
      .filter((c) => c.stream!.way === 'across' && c.stream!.kn > 1.6 && c.stream!.kn < 2);
    expect(slow.length).toBeGreaterThan(0);
    expect(slow.every((c) => c.across)).toBe(true);
    // Oblique, about 3.4 knots on the beam: much for 6 knots, little for 10
    expect([6, 10].map((kn) => crossings(south(WITH, kn), calm)[0].across)).toEqual([true, false]);
  });
  it('the same place six hours later has the stream behind', () => {
    const c = crossings(south(WITH), calm)[0];
    expect(c.stream!.way).toBe('with');
    expect(c.against).toBe(false);
  });
  it('a strong wind against a strong stream is told even with the stream behind', () => {
    // The stream sets south, the wind blows from the south
    const c = crossings(south(WITH), () => ({ twsKn: 18, twd: 190 }))[0];
    expect([c.against, c.windAgainst]).toEqual([false, true]);
    expect(crossings(south(WITH), () => ({ twsKn: 18, twd: 10 }))[0].windAgainst).toBe(false);
    expect(crossings(south(WITH), () => ({ twsKn: 9, twd: 190 }))[0].windAgainst).toBe(false);
  });
  it('a slow boat is stopped by less: half its speed is enough', () => {
    // At neaps, an hour and a half before the turn, about 1 to 2 knots
    const day = paris('2026-12-17T00:00');
    const hours = Array.from({ length: 48 }, (_, i) => day + i * (H / 2));
    // Half a mile in a quarter of an hour, so that the stream hardly changes on the way
    const short = (t: number): RouteNode[] => [{ lat: 48.045, lon: -4.76, tMs: t }, { lat: 48.0367, lon: -4.76, tMs: t + H / 4 }];
    const weak = hours.map((t) => crossings(short(t), calm)[0]).filter((c) => c.stream!.way === 'against' && c.stream!.kn < 1.95 && c.stream!.kn > 1.1);
    expect(weak.length).toBeGreaterThan(0);
    for (const c of weak) expect(c.against).toBe(true);
  });
  it('a passage without figures is named and its stream unknown', () => {
    const [c] = crossings([{ lat: 47.6, lon: -2.92, tMs: AGAINST }, { lat: 47.45, lon: -2.92, tMs: AGAINST + 2 * H }], calm);
    expect(c.name).toBe('Entrée du golfe du Morbihan');
    expect(c.stream).toBeNull();
    expect([c.against, c.windAgainst]).toEqual([false, false]);
    expect(crossingText(c, hm)).toMatch(/^Entrée du golfe du Morbihan de \d\d:\d\d à \d\d:\d\d : courant fort possible, non connu de Kornog\. Consultez l’atlas du Shom\.$/);
  });
  it('the bay of Quiberon is not the entrance of the gulf of Morbihan, Le Crouesty is', () => {
    const names = (...pts: [number, number][]) => crossings(pts.map(([lat, lon], i) => ({ lat, lon, tMs: AGAINST + i * H })), calm).map((c) => c.name);
    // La Trinité to Hoëdic goes by 4.5 km to the west
    expect(names([47.557, -3.0], [47.53, -2.972], [47.34, -2.88])).toEqual([]);
    expect(names([47.543, -2.905], [47.5, -2.92], [47.34, -2.88])).toContain('Entrée du golfe du Morbihan');
    expect(names([47.6, -2.88], [47.548, -2.918], [47.5, -2.95])).toContain('Entrée du golfe du Morbihan');
  });
  it('passing at the edge of its reach is not going through it', () => {
    // Out of Camaret to the west: the Goulet de Brest is 8 km away and stays behind
    const out = [{ lat: 48.277, lon: -4.596 }, { lat: 48.29, lon: -4.66 }, { lat: 48.22, lon: -4.72 }];
    const nodes = (pts: { lat: number; lon: number }[]) => pts.map((p, i) => ({ ...p, tMs: AGAINST + i * H }));
    expect(crossings(nodes(out), calm).map((c) => c.name)).not.toContain('Goulet de Brest');
    expect(crossings(nodes([{ lat: 48.277, lon: -4.596 }, { lat: 48.345, lon: -4.6 }, { lat: 48.345, lon: -4.5 }]), calm).map((c) => c.name)).toContain('Goulet de Brest');
  });
  it('nothing in the open sea', () => {
    expect(crossings([{ lat: 47, lon: -6, tMs: AGAINST }, { lat: 47.2, lon: -6, tMs: AGAINST + 3 * H }], calm)).toEqual([]);
  });
  it('speaks the chosen unit', () => {
    expect(crossingText(crossings(south(AGAINST), calm)[0], hm, { ...DEFAULT_UNITS, speed: 'kmh' })).toMatch(/courant \d+,\d\skm\/h contre/);
  });
  it('reads as one line', () => {
    expect(crossingText(crossings(south(AGAINST), calm)[0], hm).replace(/\s/g, ' ')).toMatch(/^Raz de Sein de 00:4\d à 02:1\d : courant \d,\d nd contre, renverse vers 0\d:\d\d\.$/);
    expect(crossingText(crossings(south(WITH), () => ({ twsKn: 18, twd: 190 }))[0], hm).replace(/\s/g, ' ')).toMatch(/courant \d,\d nd portant, renverse vers \d\d:\d\d, vent contre courant : mer dure\.$/);
  });
});

describe('inside a pass whose hours are known, those hours decide', () => {
  const DAY = paris('2026-12-20T00:00');
  const CAMARET = [{ lat: 48.28, lon: -4.6 }, { lat: 48.29, lon: -4.66 }, { lat: 48.05, lon: -4.78 }, { lat: 47.99, lon: -4.6 }];
  const FOUR = [{ lat: 48.3, lon: -4.75 }, { lat: 48.36, lon: -4.82 }, { lat: 48.55, lon: -4.78 }];
  /** The passage every quarter of an hour over a month of tides, with what the gate says of it. */
  const month = (pts: { lat: number; lon: number }[], kn: number) =>
    Array.from({ length: 29 * 96 }, (_, i) => {
      let t = DAY + (i * H) / 4;
      const nodes = pts.map((p, k) => ({ ...p, tMs: k ? (t += (haversine(pts[k - 1], p) / KM_PER_NM / kn) * H) : t }));
      const gate = gateCrossings(nodes)[0];
      return { nodes, gate, state: gate.state, pass: crossings(nodes, calm).find((c) => c.name === gate.gate.name)! };
    });

  it('Camaret - Audierne: no good hour is called too strong on the beam, and the judge agrees', () => {
    for (const pts of [CAMARET, CAMARET.slice().reverse(), FOUR]) {
      const right = month(pts, 5).filter((x) => x.state === 'good' || x.state === 'tight');
      expect(right.length).toBeGreaterThan(20);
      expect(right.filter((x) => x.pass.across)).toEqual([]);
      const { gate, pass } = right[0];
      const d = { ok: true, departureMs: 0, etaMs: 1, durationH: 5, maxWindKn: 10, maxGustKn: 12, gustGaps: 0, maxWaveM: 0.5, waveGaps: 0, light: { departureDark: false, arrivalDark: false, darkMs: 0, durationMs: 1, sunset: null, sunrise: null }, passages: [pass], gates: [gate], beatingShare: 0, motorH: 0 } as unknown as DepartureOk;
      expect(judge(d, { windMaxKn: 20, gustMaxKn: 28, waveMaxM: 2, daylightOnly: false }).breaches).toEqual([]);
    }
  });
  it('at a good hour, the cross stream of more than half the speed of the boat is kept as a figure; the verdict is the same', () => {
    const drift = (kn: number) => month(CAMARET, kn).filter((x) => x.state === 'good').map((x) => x.pass.driftKn);
    const slow = drift(5).filter((x) => x !== undefined);
    expect(slow.length).toBeGreaterThan(20);
    expect(Math.min(...slow)).toBeGreaterThan(2.5);
    expect(drift(16).every((x) => x === undefined)).toBe(true);
    // Never beside another verdict, which already says it
    expect(month(CAMARET, 5).filter((x) => x.state === 'against' && x.pass.driftKn)).toEqual([]);
  });
  it('at the wrong hour the cross stream is still told', () => {
    const wrong = month(CAMARET, 5).filter((x) => x.state === 'late' || x.state === 'against');
    expect(wrong.some((x) => x.pass.across)).toBe(true);
  });
  it('a boat slower than what crosses it in the pass itself is still warned at a good hour, with that figure', () => {
    // Half a knot of way: carried across the pass whatever the tide table says
    const nodes = (t: number) => [{ lat: 48.0395, lon: -4.763, tMs: t }, { lat: 48.0385, lon: -4.763, tMs: t + (0.0010 * 60 / 0.5) * H }];
    const good = Array.from({ length: 29 * 96 }, (_, i) => nodes(DAY + (i * H) / 4)).map((n) => ({ gate: gateCrossings(n)[0], pass: crossings(n, calm)[0] })).filter((x) => x.gate?.state === 'good');
    const swept = good.filter((x) => x.pass.across);
    expect(swept.length).toBeGreaterThan(0);
    for (const x of swept) {
      expect(x.pass.stream!.way).toBe('across');
      expect(x.pass.stream!.kn).toBeGreaterThan(0.5);
    }
  });
});

describe('trackNodes', () => {
  it('places the boat on the route at each recorded time', () => {
    const mid = { lat: 48, lon: -4 };
    const pts = [{ lat: 47.5, lon: -4 }, mid, { lat: 48, lon: -3.5 }];
    const a = haversine(pts[0], mid);
    const nodes = trackNodes(pts, [{ distKm: 0, tMs: 0 }, { distKm: a / 2, tMs: 1 }, { distKm: a + 1, tMs: 2 }]);
    expect(nodes[1].lat).toBeCloseTo(47.75, 3);
    expect(nodes[2].lon).toBeGreaterThan(-4);
    expect(nodes.map((n) => n.tMs)).toEqual([0, 1, 2]);
    expect(nodes[2].distKm).toBeCloseTo(a + 1, 6);
  });
});
