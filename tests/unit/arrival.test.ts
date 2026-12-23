import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TIDE_GATES } from '../../src/data/tide-gates';
import { gateText } from '../../src/tools/gates-view';
import { DEFAULT_UNITS } from '../../src/data/units';
import { haversine, KM_PER_NM } from '../../src/tools/geo';
import { arrivalDoubt, type ArrivalDoubt } from '../../src/tools/arrival';
import { shoreText, type ShoreInput } from '../../src/tools/board-data';
import { renderBoard, type BoardInput } from '../../src/tools/board-view';
import { renderDepartures } from '../../src/tools/departure-view';
import { renderPlan, type PlanViewInput } from '../../src/tools/plan-view';
import { openShore } from '../../src/tools/shore-view';
import type { Polar } from '../../src/tools/polars';
import { evaluateDeparture, judge, judgeDepartures, type DepartureEval, type DepartureLimits } from '../../src/tools/routing/departures';
import { crossings, type RouteNode } from '../../src/tools/routing/passages';
import { buildCsv, buildGpx, summarize, type PlanLeg } from '../../src/tools/routing/plan';
import { latestDeparture } from '../../src/tools/routing/timing';
import { latestText } from '../../src/tools/arrive-before';

const H = 3_600_000;
const paris = (local: string) => Date.parse(`${local}:00+01:00`);
const plain = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const calm = () => ({ twsKn: 6, twd: 0 });
const RAZ = { lat: 48.041, lon: -4.76 };
/** Southbound through the Raz de Sein, at the narrows itself at `at`. */
function south(at: number, kn: number): RouteNode[] {
  const [n, s] = [{ lat: 48.25, lon: -4.76 }, { lat: 47.85, lon: -4.76 }];
  const h = (a: typeof RAZ, b: typeof RAZ) => (haversine(a, b) / KM_PER_NM / kn) * H;
  return [{ ...n, tMs: at - h(n, RAZ) }, { ...s, tMs: at + h(RAZ, s) }];
}
// Springs: the stream sets north at up to 6.6 knots four hours before high water at Brest
const FOUL = paris('2026-12-25T01:30');
const FAIR = paris('2026-12-25T07:30');
const raz = (at: number, kn: number) => crossings(south(at, kn), calm)[0];
const doubt = (at: number, kn: number) => arrivalDoubt([raz(at, kn)], DEFAULT_UNITS);

beforeEach(() => {
  localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
});
afterEach(() => document.body.replaceChildren());

describe('a foul stream counted against the hour of arrival', () => {
  it('stronger than the boat: there is no arrival', () => {
    expect(raz(FOUL, 5).held).toBe('stopped');
    const d = doubt(FOUL, 5)!;
    expect(d.blocked).toBe(true);
    expect(plain(d.short)).toBe('pas d’arrivée');
    expect(plain(d.text)).toMatch(/^Pas d’heure d’arrivée : dans le Raz de Sein, le courant contraire \(\d,\d nd au plus fort\) dépasse la vitesse de votre bateau à cette heure\.$/);
  });
  it('slower than the boat but strong: the arrival is not reliable', () => {
    expect(raz(FOUL, 9).held).toBe('late');
    const d = doubt(FOUL, 9)!;
    expect(d.blocked).toBe(false);
    expect(plain(d.short)).toBe('arrivée non fiable');
    expect(plain(d.text)).toMatch(/^Arrivée non fiable : courant contraire dans le Raz de Sein \(\d,\d nd au plus fort\), non compté dans la durée\.$/);
  });
  it('fair, or lost in the error of the hour itself: the arrival stands', () => {
    expect(raz(FAIR, 5).held).toBeUndefined();
    expect(doubt(FAIR, 5)).toBeNull();
    expect(doubt(FOUL, 40)).toBeNull();
    expect(arrivalDoubt([], DEFAULT_UNITS)).toBeNull();
    expect(arrivalDoubt(undefined, DEFAULT_UNITS)).toBeNull();
  });
  it('is in doubt from the narrows on, not before', () => {
    const d = doubt(FOUL, 5)!;
    expect(d.fromMs).toBeGreaterThan(FOUL - 1.2 * H);
    expect(d.fromMs).toBeLessThan(FOUL);
  });
});

const D: ArrivalDoubt = { blocked: false, where: 'dans le Raz de Sein', names: ['Raz de Sein'], short: 'arrivée non fiable', text: 'Arrivée non fiable : courant contraire dans le Raz de Sein (6,6 nd au plus fort), non compté dans la durée.', fromMs: paris('2026-12-24T12:30') , untilMs: paris('2026-12-24T12:30') };
const at = (h: number, m = 0) => paris(`2026-12-24T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
const P = [{ lat: 48.27, lon: -4.6 }, { lat: 48.2, lon: -4.76 }, { lat: 48.02, lon: -4.54 }];
const leg = (i: number, startMs: number, endMs: number): PlanLeg => ({ index: i, from: P[i], to: P[i + 1], distKm: 20, cumKm: 20 * (i + 1), startMs, endMs, durationH: (endMs - startMs) / H, headingDeg: 200, twsKn: 12, maxTwsKn: 14, gustKn: 18, twa: 70, side: 'babord', pointOfSail: 'travers', boatKn: 5, alongKn: 5, mode: 'direct', motor: false, motorH: 0, maneuvers: { tacks: 0, gybes: 0 }, lostS: 0 });
const LEGS = [leg(0, at(9), at(11, 20)), leg(1, at(11, 20), at(14, 52))];
const hour = (ms: number) => new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(ms);

describe('no firm hour anywhere once the arrival is in doubt', () => {
  it('on the plan: the reason in its place, hours only before the pass', () => {
    const el = renderPlan({ legs: LEGS, summary: summarize(LEGS, at(9), 10), assumptions: [], distUnit: 'NM', multiDay: false, onSelect: () => undefined, doubt: D } as PlanViewInput);
    const t = plain(el.textContent);
    expect(t).toContain('non fiable');
    expect(t).toContain(D.text);
    expect(t).toContain(hour(at(11, 20)));
    expect(t).not.toContain(hour(at(14, 52)));
    expect(t).not.toContain(hour(summarize(LEGS, at(9), 10).etaMarginMs));
    expect(t).toMatch(/sans le courant/);
  });
  const board = (patch: Partial<BoardInput> = {}): BoardInput => ({ from: 'Camaret', to: 'Audierne', boatName: '', boatModel: 'First', legs: LEGS, nameOf: () => undefined, ...summarize(LEGS, at(9), 10), light: '', gates: [{ text: 'Raz de Sein : courant contre vous.', danger: true }], warnings: [], fetchedAt: at(7), stale: false, models: Promise.resolve(null), nowMs: at(7), doubt: D, ...patch });
  it('on the sheet: the pass and the doubt at the very top, no hour after it, no tide of arrival', () => {
    const el = renderBoard(board());
    expect(plain(el.querySelector('header + section')?.textContent)).toMatch(/Raz de Sein : courant contre vous\..*Arrivée non fiable/);
    expect(plain(el.textContent)).not.toContain(hour(at(14, 52)));
    expect(plain(el.querySelector('.board__tides')?.textContent)).not.toContain('Arrivée');
    expect(el.textContent!.match(/courant contre vous/g)).toHaveLength(1);
  });
  it('on the sheet: a pass at its hour stays among the others, under the legs', () => {
    const el = renderBoard(board({ gates: [{ text: 'Raz de Sein : bonne heure.' }], doubt: null }));
    expect(el.querySelector('header + section')).toBeNull();
    expect(el.querySelector('.board__passes')?.textContent).toContain('bonne heure');
    expect(plain(el.textContent)).toContain(hour(at(14, 52)));
  });
  it('said once when the line of the pass already says it', () => {
    const told = { ...D, told: true };
    expect(renderPlan({ legs: LEGS, summary: summarize(LEGS, at(9), 0), assumptions: [], distUnit: 'NM', multiDay: false, onSelect: () => undefined, doubt: told }).textContent).not.toContain(D.text);
    expect(renderBoard(board({ doubt: told })).textContent).not.toContain(D.text);
    const c = { gate: TIDE_GATES[0], way: 1 as const, atMs: FOUL, state: 'against' as const, window: null, none: 'far' as const };
    expect(plain(gateText(c, raz(FOUL, 5), DEFAULT_UNITS, FOUL, true))).toMatch(/courant contre vous \(\d,\d nd\), plus fort que votre bateau : pas d’heure d’arrivée\.$/);
    expect(plain(gateText(c, raz(FOUL, 9), DEFAULT_UNITS, FOUL, true))).toMatch(/ : arrivée non fiable\.$/);
  });
  const shore: ShoreInput = { who: '', boat: '', model: 'First', from: 'Camaret', to: 'Audierne', stops: 0, departureMs: at(9), etaMs: at(14, 52), alarmMs: at(20), waters: 'all', url: null, zone: null };
  it('in the text ashore', () => {
    const t = plain(shoreText({ ...shore, doubt: D }));
    expect(t).not.toContain(hour(at(14, 52)));
    expect(t).toContain('Arrivée : heure non fiable, courant contraire dans le Raz de Sein');
    expect(plain(shoreText({ ...shore, doubt: { ...D, blocked: true } }))).toContain('Arrivée : pas d’heure, courant contraire dans le Raz de Sein');
  });
  it('and the hour to raise the alarm is left to the sailor', () => {
    openShore({ model: 'First', from: 'Camaret', to: 'Audierne', stops: 0, departureMs: at(9), etaMs: at(14, 52), points: P, url: null, doubt: D }, null);
    const alarm = document.querySelector<HTMLInputElement>('.shore input[type="datetime-local"]')!;
    expect(alarm.value).toBe('');
    expect(plain(document.querySelector('.shore__error')?.textContent)).toMatch(/L’arrivée n’est pas fiable : choisissez vous-même l’heure d’alerte/);
    expect(document.querySelector<HTMLElement>('.shore__text')!.hidden).toBe(true);
  });
  it('in the files taken away', () => {
    expect(buildCsv(LEGS, { distUnit: 'NM', sureUntilMs: D.fromMs }).match(/2026-12-24T/g)).toHaveLength(1);
    expect(buildGpx({ name: 'x', points: P, etasMs: [at(9), null, null] }).match(/<time>/g)).toHaveLength(2);
  });
});

describe('the departures compared', () => {
  const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 180], tws: [5, 20], speeds: [[6, 6], [6, 6]] };
  const LIMITS: DepartureLimits = { windMaxKn: 20, gustMaxKn: 28, waveMaxM: 2, daylightOnly: false };
  const route = [{ lat: 48.2, lon: -4.76 }, { lat: 47.9, lon: -4.77 }];
  const sail = (dep: number): DepartureEval => evaluateDeparture({ points: route, polar: FLAT, efficiency: 1, settings: { tackLossS: 0, gybeLossS: 0 }, wind: () => ({ twsKn: 12, twd: 270 }) }, dep, () => 18, [0, 10], () => 1);
  const blocked = FOUL - (haversine(route[0], RAZ) / KM_PER_NM / 6) * H;
  it('the hour of arrival is replaced, and such a departure is never recommended', () => {
    const v = judgeDepartures([sail(blocked)], LIMITS);
    expect(v.recommended).toBeNull();
    const eta = hour((sail(blocked) as { etaMs: number }).etaMs);
    const el = renderDepartures({ ...v, limits: LIMITS, limitsChosen: true, wavesKnown: true, onChoose: () => undefined, onEditLimits: () => undefined });
    expect(plain(el.textContent)).toContain('pas d’arrivée');
    expect(plain(el.textContent)).not.toContain(eta);
  });
  it('is further from good than the same with an hour of arrival', () => {
    const e = sail(blocked);
    if (!e.ok) throw new Error('not sailed');
    const late = { ...e, passages: e.passages.map((p) => ({ ...p, held: 'late' as const })) };
    expect(judge(e, LIMITS).excess).toBeGreaterThan(judge(late, LIMITS).excess);
  });
  it('« Arriver avant » does not promise the hour of a boat held by the stream', async () => {
    const e = sail(blocked) as { etaMs: number };
    const by = e.etaMs + 0.5 * H;
    const r = (await latestDeparture((t) => sail(t), { byMs: by, notBeforeMs: blocked - 10 * 60_000, marginPct: 10, limits: LIMITS }, { yieldFn: () => Promise.resolve() }))!;
    expect(r.found).toBeNull();
    expect(r.inTime).toBe(0);
    expect(r.held).toBeGreaterThan(0);
    expect(plain(latestText({ ...r, soonestMs: null }, by, 10))).toMatch(/^Aucun départ n’a d’heure d’arrivée fiable avant \d\d:\d\d : courant contraire dans un passage\.$/);
  });
});
