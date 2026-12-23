import { describe, expect, it, vi } from 'vitest';
import { TIDE_GATES } from '../../src/data/tide-gates';
import type { Polar } from '../../src/tools/polars';
import { evaluateDeparture, type DepartureEval, type DepartureLimits } from '../../src/tools/routing/departures';
import { gateCrossings, gateWindows, type GateCrossing } from '../../src/tools/routing/gates';
import { passHours, passHoursText, steadySail, type PassHours } from '../../src/tools/routing/pass-hours';
import { renderGates } from '../../src/tools/gates-view';

const MIN = 60_000;
const H = 60 * MIN;
const paris = (local: string) => Date.parse(`${local}:00+01:00`);
const plain = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 180], tws: [5, 20], speeds: [[6, 6], [6, 6]] };
const LIMITS: DepartureLimits = { windMaxKn: 20, gustMaxKn: 28, waveMaxM: 2, daylightOnly: false };
const RAZ = [{ lat: 48.2, lon: -4.76 }, { lat: 47.9, lon: -4.77 }];
/** The sea is over the limit all week. */
const sail = (dep: number): DepartureEval => evaluateDeparture({ points: RAZ, polar: FLAT, efficiency: 1, settings: { tackLossS: 0, gybeLossS: 0 }, wind: () => ({ twsKn: 12, twd: 270 }) }, dep, () => 18, [0, 10], () => 4);
const DEP = paris('2026-12-24T09:00');
const now = { yieldFn: () => Promise.resolve() };
const gatesAt = (dep: number) => (sail(dep) as { gates: GateCrossing[] }).gates;

describe('the next hours of a pass', () => {
  it('gives them with the departure that fits, however high the waves', async () => {
    const [p] = await passHours(gatesAt(DEP), DEP, LIMITS, { sail, notBeforeMs: DEP, ...now });
    expect(p.gate.name).toBe('Raz de Sein');
    expect(p.hours).toHaveLength(3);
    const windows = gateWindows(p.gate, p.way, DEP, DEP + 72 * H);
    for (const x of p.hours) {
      expect(windows).toContainEqual(x.window);
      const [c] = gatesAt(x.leave!.departureMs);
      expect(c.atMs).toBeGreaterThanOrEqual(x.window.fromMs);
      expect(c.atMs).toBeLessThanOrEqual(x.window.toMs);
      expect(x.leave!.departureMs).toBeGreaterThanOrEqual(DEP);
      expect(x.leave!.breaches).toContain('wave');
    }
  });
  it('offers a departure that holds: the plan made from it finds the hour good, not at the edge of the window', async () => {
    // Tonight the boat is slower than on the days after: shifting tonight's passage lands early in the window
    const boat = (dep: number, slowMin: number) => {
      const min = dep < DEP + 2 * H ? 90 + slowMin : 90;
      return [{ ...RAZ[0], tMs: dep }, { ...RAZ[1], tMs: dep + min * MIN }];
    };
    for (const slowMin of [0, 15, 30, 45]) {
      const real = (dep: number) => steadySail(boat(dep, slowMin))(dep);
      const start = gateCrossings(boat(DEP, slowMin));
      const [p] = await passHours(start, DEP, LIMITS, { sail: real, notBeforeMs: DEP, ...now });
      const offered = p.hours.filter((x) => x.leave);
      expect(offered.length).toBeGreaterThan(0);
      for (const { window: w, leave } of offered) {
        const [c] = (real(leave!.departureMs) as { gates: GateCrossing[] }).gates;
        expect(Math.abs(c.atMs - (w.fromMs + w.toMs) / 2)).toBeLessThanOrEqual(5 * MIN);
        const best = [-10, -5, 0, 5, 10].some((d) => (real(leave!.departureMs + d * MIN) as { gates: GateCrossing[] }).gates[0].state === 'good');
        if (best) expect(c.state).toBe('good');
      }
    }
  });
  it('a pass at the start of the way, at the end of its window when leaving at once, is still offered', async () => {
    const [w] = gateWindows(gatesAt(DEP)[0].gate, gatesAt(DEP)[0].way, DEP, DEP + 72 * H);
    // Leaving now, the boat gets there five minutes before the window closes
    const under = gatesAt(DEP)[0].atMs - DEP;
    const from = w.toMs - 5 * MIN - under;
    const [p] = await passHours(gatesAt(from), from, LIMITS, { sail, notBeforeMs: from, ...now });
    expect(p.hours[0].window).toEqual(w);
    expect(p.hours[0].leave).not.toBeNull();
  });
  it('without a forecast that far, the hours stay and only the departure is missing', async () => {
    const blind = (t: number): DepartureEval => ({ ok: false, departureMs: t, reason: 'no wind' });
    const [p] = await passHours(gatesAt(DEP), DEP, LIMITS, { sail: blind, notBeforeMs: DEP, ...now });
    expect(p.hours).toHaveLength(3);
    expect(p.hours.every((x) => x.leave === null)).toBe(true);
    expect((await passHours(gatesAt(DEP), DEP, LIMITS, { notBeforeMs: DEP, ...now }))[0].hours).toHaveLength(3);
  });
  it('at a fixed speed the departure is found too', async () => {
    const nodes = [{ ...RAZ[0], tMs: DEP }, { ...RAZ[1], tMs: DEP + 3 * H }];
    const [p] = await passHours(gateCrossings(nodes), DEP, LIMITS, { sail: steadySail(nodes), notBeforeMs: DEP, ...now });
    expect(p.hours[0].leave).not.toBeNull();
    expect(p.hours[0].leave!.breaches.filter((b) => b === 'wave' || b === 'gate')).toEqual([]);
  });
});

describe('told', () => {
  const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();
  const raz: GateCrossing = { gate: TIDE_GATES[0], way: 1, atMs: at(24, 13, 5), state: 'against', window: null, none: 'far' };
  const list: PassHours = {
    gate: TIDE_GATES[0],
    way: 1,
    errorMin: 25,
    turns: [],
    hours: [
      { window: { fromMs: at(24, 23, 18), toMs: at(24, 23, 28) }, leave: { ok: true, departureMs: at(24, 19, 15), breaches: ['wave', 'night'] } as never },
      { window: { fromMs: at(25, 11, 49), toMs: at(25, 11, 59) }, leave: null }
    ]
  };
  it('each hour with its departure, what is over the limits after', () => {
    const onLeave = vi.fn();
    const v = renderGates({ gates: [raz], passages: [], startMs: at(24, 9), onLeave })!;
    v.hours([list]);
    const t = plain(v.root.querySelector('.gates__hours')?.textContent);
    expect(t).toMatch(/Raz de Sein, prochaines bonnes heures/);
    expect(t).toMatch(/jeu\. 24, de 23:18 à 23:28 ?Partir jeu\. 24,? 19:15 ?hors de vos limites : vagues, nuit/);
    expect(t).toMatch(/ven\. 25, de 11:49 à 11:59 ?départ à calculer en approchant/);
    expect(t).toContain('à 25 min près');
    v.root.querySelector<HTMLButtonElement>('.gates__hours button')!.click();
    expect(onLeave).toHaveBeenCalledWith(at(24, 19, 15));
  });
  it('an hour that stays tight whatever the departure is said to be so before it is taken', () => {
    const tight = { ok: true, departureMs: at(24, 19, 15), breaches: [], gates: [{ ...raz, atMs: at(24, 23, 23), state: 'tight' }] } as never;
    const v = renderGates({ gates: [raz], passages: [], startMs: at(24, 9), onLeave: vi.fn() })!;
    v.hours([{ ...list, hours: [{ window: list.hours[0].window, leave: tight }] }]);
    expect(plain(v.root.querySelector('.gates__hours')?.textContent)).toMatch(/Partir jeu\. 24,? 19:15 ?heure juste : peu de marge/);
  });
  it('when no hour is sure, when the stream turns', () => {
    const v = renderGates({ gates: [{ ...raz, none: 'strong' }], passages: [], onLeave: vi.fn() })!;
    v.hours([{ ...list, hours: [], turns: [{ fromMs: at(24, 23, 5), toMs: at(24, 23, 40) }] }]);
    expect(plain(v.root.querySelector('.gates__hours')?.textContent)).toContain('Le courant tourne dans votre sens : jeu. 24 entre 23:05 et 23:40, selon les sources.');
  });
  it('one answer for one pass: no second departure beside the list, unless it alone is within the limits', () => {
    const ok = (dep: number, breaches: string[] = []) => ({ ok: true, departureMs: dep, breaches }) as never;
    const w = { fromMs: at(24, 16, 50), toMs: at(24, 17, 40) };
    const g = (n: number) => renderGates({ gates: Array.from({ length: n }, () => ({ gate: TIDE_GATES[0], way: 1 as const, atMs: at(24, 13), state: 'against' as const, window: w })), passages: [], onLeave: () => undefined })!;
    const row = (breaches: string[]) => ({ gate: TIDE_GATES[0], way: 1 as const, hours: [{ window: w, leave: ok(at(24, 12, 35), breaches) }], turns: [], errorMin: 25 });
    const button = (v: ReturnType<typeof g>) => v.root.querySelector('[data-testid="route-gates-leave"]');
    const a = g(1);
    a.hours([row([])]);
    expect(a.offer(ok(at(24, 12, 10)), at(24, 9))).toContain('prochaine bonne heure');
    expect(button(a)).toBeNull();
    expect(a.root.textContent).not.toContain('Passez entre');
    const b = g(1);
    b.hours([row(['wave'])]);
    b.offer(ok(at(24, 12, 10)), at(24, 9));
    expect(button(b)).not.toBeNull();
    const c = g(2);
    c.hours([row([]), row([])]);
    c.offer(ok(at(24, 12, 10)), at(24, 9));
    expect(button(c)).not.toBeNull();
  });
  it('no longer says that no departure fits', () => {
    const v = renderGates({ gates: [raz], passages: [], onLeave: vi.fn() })!;
    v.offer(null, at(24, 9));
    expect(plain(v.root.textContent)).not.toContain('Aucun départ proche');
  });
  it('in one sentence for the sheet', () => {
    expect(plain(passHoursText(raz, at(24, 9)))).toMatch(/^Bonnes heures de marée : (jeu\. 24|ven\. 25), de \d\d:\d\d à \d\d:\d\d ; .*Votre heure de passage n’est connue qu’à \d+ min près : refaites le calcul en approchant\.$/);
  });
});
