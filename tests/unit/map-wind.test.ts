import { describe, expect, it, vi } from 'vitest';
import { getModel } from '../../src/data/catalogue';
import { candidates, pickSteps, readMapWind, type MapWind, type ReadPoint } from '../../src/data/map-wind';
import { omFileUrl, type Step } from '../../src/data/runs';

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 23, 18, 40);
const run = new Date(Date.UTC(2026, 11, 23, 12));
const every = (hours: number, count: number): Step[] => Array.from({ length: count }, (_, i) => ({ time: new Date(run.getTime() + i * hours * H), run }));
const hoursOf = (steps: Step[]) => steps.map((s) => (s.time.getTime() - run.getTime()) / H);
const QUIBERON = { lat: 47.48, lon: -3.12 };

describe('the hours read', () => {
  it('start with the hour in progress, then one every three hours for a day', () => {
    expect(hoursOf(pickSteps(every(1, 60), NOW))).toEqual([6, 9, 12, 15, 18, 21, 24, 27, 30]);
    expect(hoursOf(pickSteps(every(3, 20), NOW))).toEqual([6, 9, 12, 15, 18, 21, 24, 27, 30]);
  });
  it('stop with the run', () => expect(hoursOf(pickSteps(every(1, 11), NOW))).toEqual([6, 9]));
  it('are none when the run is over', () => expect(pickSteps(every(1, 5), NOW)).toEqual([]));
});

it('the model of the map comes first where it reaches, then the reference one', () => {
  expect(candidates('arome', QUIBERON).map((m) => m.id)).toEqual(['arome', 'ecmwf_ifs']);
  expect(candidates('arome', { lat: 0, lon: 100 }).map((m) => m.id)).toEqual(['ecmwf_ifs']);
  expect(candidates(undefined, QUIBERON).map((m) => m.id)).toEqual(['ecmwf_ifs']);
});

describe('reading', () => {
  const UV = ['wind_u_component_10m', 'wind_v_component_10m'];
  const runsOf = (domains: Record<string, string[]>, steps = every(1, 60)) =>
    ({ resolve: async (d: string) => (domains[d] ? { domain: d, steps, variables: new Set(domains[d]), latest: {} } : null) }) as never;
  const wind = async (_d: string, _f: string, vars: readonly string[]) => vars.map((v) => (v === 'wind_speed_10m' ? { value: 5, direction: 270 } : { value: 8, direction: null }));
  const go = (runs: never, read: ReadPoint, model = 'arome', onChange: (w: MapWind) => void = () => undefined, signal = new AbortController().signal) => readMapWind({ runs, read, now: () => NOW }, QUIBERON, model, onChange, signal);

  it('gives speed, gusts and direction of each hour with the model and its run', async () => {
    const files: string[] = [];
    const out = await go(runsOf({ meteofrance_arome_france0025: [...UV, 'wind_gusts_10m'] }), (d, f, v) => (files.push(f), wind(d, f, v)));
    expect(out).toMatchObject({ model: { id: 'arome' }, gusts: true });
    expect(out!.rows).toHaveLength(9);
    expect(out!.rows[0]).toEqual({ time: run.getTime() + 6 * H, run: run.getTime(), state: 'read', speed: 5, gust: 8, direction: 270 });
    expect(files[0]).toBe(omFileUrl('meteofrance_arome_france0025', run, new Date(run.getTime() + 6 * H)));
  });

  it('prefers the files of a model that hold the gusts too', async () => {
    const asked = new Set<string>();
    const out = await go(runsOf({ ecmwf_ifs025: UV, ecmwf_ifs: [...UV, 'wind_gusts_10m'] }), (d, f, v) => (asked.add(d), wind(d, f, v)), 'ecmwf_ifs');
    expect([...asked]).toEqual(['ecmwf_ifs']);
    expect(out!.gusts).toBe(true);
  });

  it('says that gusts are not given, and never asks for them', async () => {
    const asked = new Set<string>();
    const out = await go(runsOf({ ecmwf_ifs025: UV }), (d, f, v) => (v.forEach((x) => asked.add(x)), wind(d, f, v)), 'ecmwf_ifs025');
    expect(out!.gusts).toBe(false);
    expect(out!.rows[0].gust).toBeNull();
    expect([...asked]).toEqual(['wind_speed_10m']);
  });

  it('shows the first hours while the others are on their way, three files at once at most', async () => {
    let open = 0;
    let most = 0;
    const seen: string[] = [];
    await go(runsOf({ meteofrance_arome_france0025: UV }), async (d, f, v) => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r));
      open--;
      return wind(d, f, v);
    }, 'arome', (w) => seen.push(w.rows.map((r) => r.state[0]).join('')));
    expect(seen[0]).toBe('rwwwwwwww');
    expect(seen.at(-1)).toBe('rrrrrrrrr');
    expect(most).toBe(3);
  });

  it('an hour that cannot be read is missing, never calm', async () => {
    const out = await go(runsOf({ meteofrance_arome_france0025: UV }), async (d, f, v) => {
      if (f.endsWith('T2100.om')) throw new Error('HTTP 503');
      return wind(d, f, v);
    });
    expect(out!.rows[1]).toMatchObject({ state: 'missing', speed: null, direction: null });
    expect(out!.rows[2].speed).toBe(5);
  });

  it('turns to the reference model when the first one has nothing here, and gives up after it', async () => {
    const both = runsOf({ meteofrance_arome_france0025: UV, ecmwf_ifs: UV });
    const empty: ReadPoint = async (d, f, v) => (d.startsWith('meteofrance') ? v.map(() => ({ value: null, direction: null })) : wind(d, f, v));
    expect((await go(both, empty))!.model.id).toBe('ecmwf_ifs');
    expect(await go(both, async () => Promise.reject(new Error('down')))).toBeNull();
    expect(await go(runsOf({}), wind)).toBeNull();
  });

  it('asks for nothing more once the place is closed', async () => {
    const ctl = new AbortController();
    const read = vi.fn(wind);
    const onChange = vi.fn(() => ctl.abort());
    expect(await go(runsOf({ meteofrance_arome_france0025: UV }), read, 'arome', onChange, ctl.signal)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('knows the models of the catalogue', () => expect(getModel('arome')).toBeDefined());
});
