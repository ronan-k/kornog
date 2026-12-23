import { describe, expect, it } from 'vitest';
import {
  baseFor,
  changeLine,
  compareForecasts,
  comparisonSentence,
  loadSnapshot,
  loadSnapshots,
  MAX_HOURS,
  MAX_PLACES,
  saveDue,
  saveSnapshot,
  snapshotFrom,
  type ForecastSnapshot,
  type SeenHour
} from '../../src/data/forecast-changes';
import { DEFAULT_UNITS, KN_PER_MS } from '../../src/data/units';
import { DEFAULT_WINDOW_LIMITS } from '../../src/panels/window';

const H = 3600;
const T0 = Date.parse('2026-12-26T06:00:00Z') / 1000;
const kn = (v: number) => v / KN_PER_MS;
const fmt = { units: DEFAULT_UNITS, zone: 'Europe/Paris' };

const hour = (i: number, over: Partial<SeenHour> = {}): SeenHour => ({
  t: T0 + i * H,
  wind: kn(12),
  gust: kn(16),
  dir: 270,
  wave: 1,
  rain: 0,
  day: true,
  model: 'arome',
  run: T0 - 6 * H,
  waveModel: 'mfwam',
  waveRun: T0 - 12 * H,
  ...over
});
const snap = (seenAt: number, change: (i: number) => Partial<SeenHour> = () => ({}), n = 8): ForecastSnapshot => ({
  lat: 48.38,
  lon: -4.5,
  seenAt,
  hours: Array.from({ length: n }, (_, i) => hour(i, change(i)))
});
const newRun = { run: T0, waveRun: T0 };
const old = () => snap(T0 - 10 * H);
const next = (change: (i: number) => Partial<SeenHour> = () => ({})) => snap(T0 - H, (i) => ({ ...newRun, ...change(i) }));
const opts = { now: T0 - H };

const memory = () => {
  const map = new Map<string, string>();
  return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
};

describe('comparing two forecasts of one place', () => {
  it('has nothing to say the first time', () => {
    const c = compareForecasts(null, next(), opts);
    expect(c.status).toBe('first');
    expect(comparisonSentence(c, fmt)).toMatch(/rien à comparer/);
  });

  it('says stable, never reliable, for differences under the thresholds', () => {
    const c = compareForecasts(old(), next(() => ({ wind: kn(15), gust: kn(21), dir: 300, wave: 1.3 })), opts);
    expect(c.status).toBe('stable');
    const s = comparisonSentence(c, fmt);
    expect(s).toMatch(/^Stable depuis/);
    expect(s).not.toMatch(/fiable/i);
  });

  it('tells the mean wind, the gusts and the sea, with the hour of the largest change', () => {
    const c = compareForecasts(old(), next((i) => (i >= 3 ? { wind: kn(i === 5 ? 22 : 18), gust: kn(28), wave: 1.8 } : {})), opts);
    expect(c.status).toBe('changed');
    expect(c.changes.map((x) => x.quantity)).toEqual(['wind', 'gust', 'wave']);
    expect(c.changes[0]).toMatchObject({ at: T0 + 5 * H, before: kn(12), after: kn(22) });
    const s = comparisonSentence(c, fmt);
    expect(s).toMatch(/vent moyen plus fort/);
    expect(s).toMatch(/12 nd → 22 nd/);
    expect(s).toMatch(/12:00/); // T0 + 5 h in Paris
  });

  it('ignores a single hour of mean wind but not of gusts', () => {
    const c = compareForecasts(old(), next((i) => (i === 4 ? { wind: kn(22), gust: kn(30) } : {})), opts);
    expect(c.changes.map((x) => x.quantity)).toEqual(['gust']);
  });

  it('compares only the hours still to come', () => {
    const c = compareForecasts(old(), next((i) => (i < 3 ? { wind: kn(30) } : {})), { now: T0 + 3 * H });
    expect(c.status).toBe('stable');
    expect(c.compared).toBe(5);
  });

  it('tells when a wind shift moves', () => {
    const before = snap(T0 - 10 * H, (i) => ({ dir: i >= 6 ? 330 : 270 }));
    const after = next((i) => ({ dir: i >= 3 ? 330 : 270 }));
    const c = compareForecasts(before, after, opts);
    expect(c.changes.find((x) => x.quantity === 'shift')).toMatchObject({ before: T0 + 6 * H, after: T0 + 3 * H, to: 330 });
    expect(comparisonSentence(c, fmt)).toMatch(/bascule.*13:00.*10:00/);
  });

  it('does not turn a direction in light airs into a change', () => {
    const calm = { wind: kn(3), gust: kn(5) };
    const c = compareForecasts(snap(T0 - 10 * H, () => calm), next(() => ({ ...calm, dir: 90 })), opts);
    expect(c.status).toBe('stable');
  });

  it('never compares two models, and says so', () => {
    const c = compareForecasts(old(), next(() => ({ model: 'arpege', waveModel: 'ecmwf', wind: kn(30) })), opts);
    expect(c.status).toBe('other-model');
    expect(c.changes).toEqual([]);
    expect(comparisonSentence(c, fmt)).toMatch(/modèle a changé/);
  });

  it('keeps the hours of the same model when only the later ones changed model', () => {
    const c = compareForecasts(old(), next((i) => (i >= 4 ? { model: 'arpege', wind: kn(30) } : {})), opts);
    expect(c.status).toBe('stable');
    expect(c.otherModelHours).toBe(4);
    expect(comparisonSentence(c, fmt)).toMatch(/autre modèle/);
  });

  it('says when the run is the same', () => {
    const c = compareForecasts(old(), snap(T0 - H), opts);
    expect(c.status).toBe('same-run');
    expect(comparisonSentence(c, fmt)).toMatch(/Même run/);
  });

  it('compares values when the run is unknown', () => {
    const unknown = () => ({ run: null, waveRun: null });
    const c = compareForecasts(snap(T0 - 10 * H, unknown), snap(T0 - H, unknown), opts);
    expect(c.status).toBe('stable');
  });

  it('never reads a missing value as zero, and says what it could not compare', () => {
    const c = compareForecasts(old(), next(() => ({ wave: null })), opts);
    expect(c.status).toBe('stable');
    expect(c.changes).toEqual([]);
    expect(c.notCompared).toEqual(['wave']);
    expect(comparisonSentence(c, fmt)).toMatch(/mer : non comparé/i);
  });

  it('cannot compare when nothing is common', () => {
    const c = compareForecasts(old(), next(() => ({ wind: null, gust: null, dir: null, wave: null })), opts);
    expect(c.status).toBe('nothing-common');
  });

  it('refuses to read an older copy as news', () => {
    const c = compareForecasts(snap(T0 - H), snap(T0 - 10 * H), opts);
    expect(c.status).toBe('older');
  });
});

describe('a window kept against the limits', () => {
  const kept = { start: T0 + 2 * H, end: T0 + 6 * H };
  const check = (change: (i: number) => Partial<SeenHour>, now = T0 - H) =>
    compareForecasts(old(), next(change), { now, kept, limits: DEFAULT_WINDOW_LIMITS });

  it('still holds', () => {
    const c = check(() => ({}));
    expect(c.kept).toMatchObject({ state: 'holds', wasOk: true });
    expect(comparisonSentence(c, fmt)).toMatch(/tient toujours/);
  });

  it('no longer holds, and says why and from when', () => {
    const c = check((i) => (i >= 4 ? { gust: kn(26) } : {}));
    expect(c.kept).toMatchObject({ state: 'broken', blockers: ['gust'], at: T0 + 4 * H });
    expect(comparisonSentence(c, fmt)).toMatch(/ne tient plus : rafales/);
  });

  it('counts as a change when a limit is crossed by less than a threshold', () => {
    const c = compareForecasts(snap(T0 - 10 * H, () => ({ gust: kn(24) })), next(() => ({ gust: kn(26) })), { ...opts, kept, limits: DEFAULT_WINDOW_LIMITS });
    expect(c.changes).toEqual([]);
    expect(c.status).toBe('changed');
  });

  it('is unknown when a value or an hour is missing, never holding', () => {
    expect(check((i) => (i === 3 ? { wave: null } : {})).kept!.state).toBe('unknown');
    const short = compareForecasts(old(), snap(T0 - H, () => newRun, 4), { ...opts, kept, limits: DEFAULT_WINDOW_LIMITS });
    expect(short.kept!.state).toBe('unknown');
    expect(comparisonSentence(short, fmt)).toMatch(/ne peut pas être vérifiée/);
  });

  it('is checked even with nothing to compare, and is past once over', () => {
    expect(compareForecasts(null, next(), { ...opts, kept, limits: DEFAULT_WINDOW_LIMITS }).kept!.state).toBe('holds');
    expect(check(() => ({}), T0 + 7 * H).kept!.state).toBe('past');
  });
});

describe('the forecasts remembered on the device', () => {
  it('builds a snapshot from the responses', () => {
    const s = snapshotFrom(
      { lat: 48.38, lon: -4.5 },
      { hourly: { time: [T0, T0 + H], wind_speed_10m: [5, null], wind_gusts_10m: [8, 9], wind_direction_10m: [270, 280], precipitation: [0, 0], is_day: [1, 1] } },
      { hourly: { time: [T0], wave_height: [1.2] } },
      { seenAt: T0 - H, model: 'arome', run: T0 - 6 * H, waveModel: 'mfwam', waveRun: null }
    );
    expect(s.hours[0]).toMatchObject({ t: T0, wind: 5, gust: 8, dir: 270, wave: 1.2, day: true, model: 'arome', waveRun: null });
    expect(s.hours[1]).toMatchObject({ wind: null, wave: null });
  });

  it('gives back what was saved', () => {
    const store = memory();
    const s = next(() => ({ wind: 6.17, gust: 8.23 }));
    saveSnapshot(s, store);
    expect(loadSnapshot(48.38, -4.5, store)).toEqual(s);
    expect(loadSnapshot(43, 5, store)).toBeNull();
  });

  it('keeps a bounded number of places and hours, the oldest leaving first', () => {
    const store = memory();
    for (let i = 0; i < MAX_PLACES + 5; i++) saveSnapshot({ ...snap(T0 + i, () => ({}), 400), lat: i / 10 }, store);
    expect(loadSnapshot(0, -4.5, store)).toBeNull();
    expect(loadSnapshot((MAX_PLACES + 4) / 10, -4.5, store)!.hours).toHaveLength(MAX_HOURS);
    expect([...store.map.values()].join('').length).toBeLessThanOrEqual(200_000);
  });

  it('tolerates a corrupt or full storage', () => {
    for (const raw of ['{', '[1]', '{"v":1,"places":[null,{"k":"48.380,-4.500","h":[["x"]]}]}', '{"v":1,"places":3}']) {
      const store = memory();
      store.map.set('kornog.seen.v1', raw);
      expect(loadSnapshot(48.38, -4.5, store)).toBeNull();
      saveSnapshot(next(), store);
      expect(loadSnapshot(48.38, -4.5, store)!.hours).toHaveLength(8);
    }
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      }
    };
    expect(() => saveSnapshot(next(), full)).not.toThrow();
    expect(() => saveSnapshot(next(), undefined)).not.toThrow();
  });
});

describe('a window further out than what is remembered', () => {
  it('is still judged on the forecast just fetched', () => {
    const time = Array.from({ length: 200 }, (_, i) => T0 + i * H);
    const all = (v: number) => time.map(() => v);
    const s = snapshotFrom(
      { lat: 48.38, lon: -4.5 },
      { hourly: { time, wind_speed_10m: all(kn(12)), wind_gusts_10m: all(kn(16)), wind_direction_10m: all(270), precipitation: all(0), is_day: all(1) } },
      { hourly: { time, wave_height: all(1) } },
      { seenAt: T0, model: 'arome', run: T0, waveModel: 'mfwam', waveRun: T0 }
    );
    const kept = { start: T0 + 150 * H, end: T0 + 154 * H };
    expect(compareForecasts(null, s, { now: T0, kept, limits: DEFAULT_WINDOW_LIMITS }).kept!.state).toBe('holds');
  });
});

describe('a gale that comes sooner, later, or goes away', () => {
  const gale = (from: number, to = 99) => (i: number) => (i >= from && i < to ? { wind: kn(36), gust: kn(48) } : { wind: kn(28), gust: kn(40) });
  const compared = (a: (i: number) => Partial<SeenHour>, b: (i: number) => Partial<SeenHour>) => compareForecasts(snap(T0 - 10 * H, a, 24), snap(T0 - H, (i) => ({ ...newRun, ...b(i) }), 24), opts);
  const found = (c: ReturnType<typeof compared>) => c.changes.find((x) => x.quantity === 'gale');

  it('tells by how much it moved', () => {
    const c = compared(gale(9), gale(6));
    expect(found(c)).toEqual({ quantity: 'gale', before: T0 + 9 * H, after: T0 + 6 * H });
    expect(comparisonSentence(c, fmt)).toMatch(/coup de vent/);
  });
  it('does not call one hour a move', () => expect(found(compared(gale(9), gale(8)))).toBeUndefined());
  it('always tells a new one, and one that goes only when the wind drops for good', () => {
    const under = () => ({ wind: kn(33), gust: kn(45) });
    expect(found(compared(under, gale(6)))).toMatchObject({ before: null, after: T0 + 6 * H });
    expect(found(compared(gale(6), under))).toBeUndefined();
    expect(found(compared(gale(6), () => ({ wind: kn(25), gust: kn(35) })))).toMatchObject({ before: T0 + 6 * H, after: null });
  });
  it('gives no hour when the hour before is not compared: the gale may have begun in the gap', () => {
    const c = compared(gale(9), (i) => ({ ...gale(6)(i), ...(i === 5 ? { model: 'arpege' } : {}) }));
    expect(found(c)).toBeUndefined();
  });
});

describe('the one line on the home card', () => {
  // 25 December 21:00 in Paris; looked at on the 26th at 07:00
  const night = Date.parse('2026-12-25T20:00:00Z') / 1000;
  const now = T0;
  const seen = (change: (i: number) => Partial<SeenHour> = () => ({}), n = 72) => snap(night, change, n);
  const fresh = (change: (i: number) => Partial<SeenHour> = () => ({}), n = 72) => snap(now, (i) => ({ ...newRun, ...change(i) }), n);
  const line = (a: ForecastSnapshot, b: ForecastSnapshot, max?: number) => changeLine(compareForecasts(a, b, { now }), { ...fmt, now }, max)?.replace(/[\u00a0\u202f]/g, ' ') ?? null;

  it('says since when, what, from what to what, and when', () => {
    expect(line(seen(() => ({ gust: kn(18) })), fresh((i) => ({ gust: kn(i === 32 ? 26 : 18) })))).toBe('Depuis hier 21 h : rafales 18 → 26 nd demain vers 15 h.');
  });
  it('puts the gale first and keeps to the number of changes asked for', () => {
    const a = seen((i) => (i >= 30 ? { wind: kn(36), gust: kn(48) } : {}));
    const b = fresh((i) => (i >= 27 ? { wind: kn(36), gust: kn(48), wave: 3 } : {}));
    expect(line(a, b)).toBe('Depuis hier 21 h : coup de vent avancé de 3 h (demain vers 10 h), rafales 16 → 48 nd demain vers 10 h, et 2 autres changements.');
    expect(line(a, b, 1)).toBe('Depuis hier 21 h : coup de vent avancé de 3 h (demain vers 10 h), et 3 autres changements.');
  });
  it('says unchanged, and on how many hours when some could not be compared', () => {
    expect(line(seen(), fresh())).toBe('Prévision inchangée depuis hier 21 h.');
    expect(line(seen(), fresh((i) => (i >= 60 ? { model: 'arpege', waveModel: 'x' } : {})))).toBe('Prévision inchangée depuis hier 21 h, sur les 60 h comparables.');
    expect(line(seen(), fresh(() => ({ wave: null })))).toBe('Prévision inchangée depuis hier 21 h, sauf mer (non comparée).');
  });
  it('says that the model has not run again', () => expect(line(seen(), snap(now, () => ({}), 72))).toBe('Pas de nouveau calcul du modèle depuis hier 21 h.'));
  it('says nothing rather than guess', () => {
    expect(changeLine(compareForecasts(null, fresh(), { now }), { ...fmt, now })).toBeNull();
    expect(line(seen(), fresh(() => ({ model: 'arpege', waveModel: 'x' })))).toBeNull();
    // Too few hours in common to call the whole forecast unchanged; no wind compared at all
    expect(line(seen(), fresh((i) => (i >= 8 ? { model: 'arpege', waveModel: 'x' } : {})))).toBeNull();
    expect(line(seen(), fresh(() => ({ model: 'arpege' })))).toBeNull();
  });
});

describe('which forecast is compared with', () => {
  const at = (h: number, over: Partial<SeenHour> = {}) => snap(T0 + h * H, () => ({ run: T0 + h * H, waveRun: T0 + h * H, ...over }), 72);
  it('takes the last one seen at least six hours ago, else the one before, else nothing', () => {
    expect(baseFor([], T0)).toBeNull();
    expect(baseFor([at(-1)], T0)).toBeNull();
    expect(baseFor([at(-4)], T0)!.seenAt).toBe(T0 - 4 * H);
    expect(baseFor([at(-1), at(-11)], T0)!.seenAt).toBe(T0 - 11 * H);
    expect(baseFor([at(-7), at(-30)], T0)!.seenAt).toBe(T0 - 7 * H);
  });
  it('is saved once per run and per six hours', () => {
    expect(saveDue([], at(0))).toBe(true);
    expect(saveDue([at(-5)], at(0))).toBe(false);
    expect(saveDue([at(-7)], at(0))).toBe(true);
    expect(saveDue([at(-7)], { ...at(-7), seenAt: T0 })).toBe(false);
    expect(saveDue([at(-7, { run: null, waveRun: null })], at(0, { run: null, waveRun: null }))).toBe(true);
    expect(saveDue([], { ...at(0), hours: [] })).toBe(false);
  });
  it('keeps the one before beside the last, and no more', () => {
    const store = memory();
    for (const x of [-30, -20, -10]) saveSnapshot(at(x), store);
    expect(loadSnapshots(48.38, -4.5, store).map((s) => (s.seenAt - T0) / H)).toEqual([-10, -20]);
  });
});
