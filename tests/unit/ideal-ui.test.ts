import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PointClient } from '../../src/data/point-client';
import { DEFAULT_UNITS } from '../../src/data/units';
import { RACE_KEY } from '../../src/race/store';
import type { Comparison } from '../../src/tools/ideal/compare';
import { RaceJudge } from '../../src/tools/ideal/run';
import { createIdealPanel, onClock, timedRace } from '../../src/tools/ideal/ui';
import { doubt, headline, roughMin, timesText } from '../../src/tools/ideal/words';
import type { TrackPoint } from '../../src/tools/logbook';
import { chooseBoat, defaultPrefs, savePolarPrefs } from '../../src/tools/polars';
import { runIsochroneInline } from '../../src/tools/routing/runner';
import { HOUR, MIN } from './lived-helpers';
import { POLAR, RACE, SAIL, sail, T0 } from './ideal-helpers';

/** Open-Meteo with one wind everywhere. */
function client(kn: number | null = 12) {
  const get = vi.fn(async (url: string) => {
    const q = new URL(url).searchParams;
    const start = Date.parse(q.get('start_date')!) / 1000;
    const time = Array.from({ length: 48 }, (_, i) => start + i * 3600);
    const value: Record<string, number | null> = { wind_speed_10m: kn, wind_direction_10m: 270, ocean_current_velocity: null, ocean_current_direction: null };
    const hourly = Object.fromEntries([['time', time], ...q.get('hourly')!.split(',').map((k) => [k, time.map(() => value[k])])]);
    return { data: q.get('latitude')!.split(',').map(() => ({ hourly })), stale: false, fetchedAt: 0 };
  });
  return { get, budget: { waitFor: () => 0 } } as unknown as PointClient & { get: typeof get };
}
const judge = { router: null, now: () => T0 + 5 * HOUR, search: async (r: Parameters<typeof runIsochroneInline>[0]) => runIsochroneInline(r) };
const signal = () => new AbortController().signal;
const slow = sail(RACE, 0.8);

describe('the whole answer', () => {
  const ask = (c: PointClient, points = slow, marks: number[] | null = null) => new RaceJudge({ client: c, map: null, ...judge }).judge({ points, marks, polar: POLAR, sail: SAIL }, signal(), () => undefined);

  it('finds the marks and the loss, and says the coast and the stream are not known', async () => {
    const a = await ask(client());
    expect(a.ok && [a.comparison.verdict, a.times.length, a.coast, a.stream]).toEqual(['lost', 4, false, false]);
  });
  it('asks nothing of the network for a track it cannot judge', async () => {
    const c = client();
    expect(await ask(c, sail([{ twa: 90, min: 40 }]))).toEqual({ ok: false, why: 'short' });
    expect(c.get).not.toHaveBeenCalled();
  });
  it('refuses a calm and a day without data', async () => {
    expect(await ask(client(3))).toMatchObject({ ok: false, why: 'calm' });
    expect(await ask(client(null))).toEqual({ ok: false, why: 'no-wind' });
  });
  it('reads the wind once, whatever is changed afterwards', async () => {
    const c = client();
    const j = new RaceJudge({ client: c, map: null, ...judge });
    for (const marks of [null, [T0 + 100 * MIN]]) await j.judge({ points: slow, marks, polar: POLAR, sail: SAIL }, signal(), () => undefined);
    expect(c.get).toHaveBeenCalledTimes(2);
  });
  it('never counts on the engine', async () => {
    const seen: (number | null | undefined)[] = [];
    const j = new RaceJudge({ client: client(), map: null, ...judge, search: async (r) => (seen.push(r.settings?.motorBelowKn), runIsochroneInline(r)) });
    await j.judge({ points: slow, marks: null, polar: POLAR, sail: { ...SAIL, motorBelowKn: 5 } }, signal(), () => undefined);
    expect(new Set(seen)).toEqual(new Set([null]));
  });
});

describe('the coast', () => {
  /** A router whose finest tiles show more land the first `more` times. */
  const fake = (more: number) => {
    let left = more;
    const way = (places: { lat: number; lon: number }[]) => ({ ok: true, path: places.map((p, user) => ({ ...p, user })) });
    let asked: { lat: number; lon: number }[] = [];
    return { solve: vi.fn(async (p: typeof asked) => way((asked = p))), again: vi.fn(async () => way(asked)), check: vi.fn(async () => ({ changed: left-- > 0 })), mask: vi.fn(async () => ({ marker: true })), destroy: vi.fn() };
  };
  const ask = (router: ReturnType<typeof fake>) => {
    const search = vi.fn(async (r: Parameters<typeof runIsochroneInline>[0]) => runIsochroneInline({ ...r, land: null }));
    return { search, answer: new RaceJudge({ client: client(), map: null, ...judge, search, router: router as never }).judge({ points: slow, marks: null, polar: POLAR, sail: SAIL }, signal(), () => undefined) };
  };
  it('is looked at again when finer tiles show more land, and lets the router go', async () => {
    const router = fake(1);
    const { answer, search } = ask(router);
    expect(await answer).toMatchObject({ ok: true, coast: true });
    expect(router.again).toHaveBeenCalledTimes(1);
    expect(router.destroy).toHaveBeenCalled();
    expect(search.mock.calls.every(([r]) => r.land)).toBe(true);
  });
  it('is said not to be read when it never settles', async () => {
    expect(await ask(fake(9)).answer).toMatchObject({ ok: true, coast: false });
  });
});

describe('the race inside the sail', () => {
  const store = (race: object) => ({ getItem: (k: string) => (k === RACE_KEY ? JSON.stringify(race) : null), setItem: () => undefined });
  const end = slow[slow.length - 1].t;
  it('is what the race tool timed, marks included', () => {
    const race = { timer: { gunAt: T0 + 10 * MIN }, finishedAt: T0 + 150 * MIN, events: [{ t: T0 + 100 * MIN, kind: 'mark', label: 'windward' }] };
    expect(timedRace(slow, store(race))).toEqual({ from: T0 + 10 * MIN, to: T0 + 150 * MIN, marks: [T0 + 100 * MIN] });
  });
  it('is the whole sail when the race was another day', () => expect(timedRace(slow, store({ timer: { gunAt: T0 - 48 * HOUR }, finishedAt: T0 + HOUR }))).toEqual({ from: slow[0].t, to: end, marks: null }));
  it('reads a time across midnight', () => {
    const [a, b] = [new Date(2026, 5, 1, 22, 0).getTime(), new Date(2026, 5, 2, 4, 0).getTime()];
    expect(onClock('01:30', a, b)).toBe(new Date(2026, 5, 2, 1, 30).getTime());
    expect(onClock('12:00', a, b)).toBeNull();
    expect(onClock('', a, b)).toBeNull();
    expect(onClock('22:00', a + 20_000, b)).toBe(a + 20_000);
  });
});

describe('what is said', () => {
  const c = (o: Partial<Comparison>): Comparison => ({ actualMs: 190 * MIN, idealMs: 163 * MIN, gapMs: 27 * MIN, range: [11 * MIN, 38 * MIN], verdict: 'lost', parts: { route: 0, speed: 0, turns: 0 }, legs: [], findings: [], turns: 0, idealTurns: 0, ...o });
  it('never goes finer than the wind allows', () => {
    expect([7.6, 12, 27, 63].map((m) => roughMin(m * MIN))).toEqual([8, 10, 25, 65]);
    expect(headline(c({}))).toMatch(/^Environ 25\smin perdues/);
    expect(timesText(c({}))).toMatch(/Vous\s: 3\sh\s10\. Route idéale\s: environ 2\sh\s45\./);
    expect(doubt(c({}), DEFAULT_UNITS)).toMatch(/avec 1,5\snd de moins ou de plus, l’écart va de 10\smin à 40\smin/);
  });
  it('does not conclude when a weaker wind erases the gap', () => {
    const level = c({ verdict: 'level', range: [-4 * MIN, 30 * MIN] });
    expect(headline(level)).toContain('trop peu pour conclure');
    expect(doubt(level, DEFAULT_UNITS)).toContain('n’aurait pas fait mieux que vous');
    expect(headline(c({ verdict: 'level', gapMs: MIN }))).toContain('Aussi bien que la route idéale');
    expect(headline(c({ verdict: 'faster', gapMs: -12 * MIN }))).toContain('Plus vite que la polaire');
  });
});

describe('the panel', () => {
  let panel: ReturnType<typeof createIdealPanel> | null = null;
  const open = (points: TrackPoint[], cl = client()) => {
    panel = createIdealPanel({ client: cl, map: null, settings: { get: () => ({ units: DEFAULT_UNITS }), reducedMotion: () => true } as never, announce: vi.fn(), loading: { begin: vi.fn(), end: vi.fn() } as never, points, release: vi.fn(), judge });
    document.body.append(panel.root);
    return panel.root;
  };
  const by = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  beforeEach(() => localStorage.clear());
  afterEach(() => panel?.destroy());

  it('asks for the boat before anything else', () => {
    expect(open(slow).textContent).toContain('Choisissez d’abord votre bateau');
    expect(by('ideal-go')).toBeNull();
  });
  it('gives the answer, then a mark removed asks for a new one', async () => {
    savePolarPrefs({ ...chooseBoat(defaultPrefs(), POLAR), efficiency: 1 });
    open(slow);
    by('ideal-go')!.click();
    await vi.waitFor(() => expect(by('ideal-gap')?.textContent).toMatch(/perdues sur la route idéale/), 5000);
    expect(document.activeElement).toBe(by('ideal-gap'));
    expect(by('ideal-losses')!.children.length).toBeGreaterThan(0);
    expect(by('ideal-marks')!.querySelectorAll('li')).toHaveLength(2);
    by('ideal-marks')!.querySelector<HTMLElement>('li button')!.click();
    expect(by('ideal-marks')!.querySelectorAll('li')).toHaveLength(1);
    expect(by('ideal-gap')).toBeNull();
    expect(document.activeElement).toBe(by('ideal-marks'));
  });
  it('says that an old race takes longer to read', async () => {
    savePolarPrefs(chooseBoat(defaultPrefs(), POLAR));
    const never = { get: () => new Promise(() => undefined), budget: { waitFor: () => 0 } } as never;
    const said = () => document.body.textContent!;
    open(slow.map((p) => ({ ...p, t: p.t - 200 * 24 * HOUR })), never);
    by('ideal-go')!.click();
    await vi.waitFor(() => expect(said()).toContain('Lecture du vent de ce jour-là'), 3000);
    expect(said()).toContain('jusqu’à une minute');
    panel!.destroy();
    document.body.replaceChildren();
    open(slow.map((p) => ({ ...p, t: p.t - slow[0].t + Date.now() - 48 * HOUR })), never);
    by('ideal-go')!.click();
    await vi.waitFor(() => expect(said()).toContain('Lecture du vent de ce jour-là'), 3000);
    expect(said()).not.toContain('jusqu’à une minute');
  });
  it('says why it refuses and keeps the question', async () => {
    savePolarPrefs(chooseBoat(defaultPrefs(), POLAR));
    open(slow, client(3));
    by('ideal-go')!.click();
    await vi.waitFor(() => expect(by('ideal-result')!.textContent).toContain('Presque pas de vent'));
    expect(by('ideal-go')).not.toBeNull();
  });
});
