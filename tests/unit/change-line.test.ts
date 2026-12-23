// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSnapshots, saveSnapshot, type ForecastSnapshot } from '../../src/data/forecast-changes';
import { DEFAULT_UNITS, KN_PER_MS } from '../../src/data/units';
import { ChangeMemory, createChangeLine, seenSnapshot } from '../../src/panels/change-line';

const H = 3600;
const NOW = Date.parse('2026-12-26T06:00:00Z') / 1000;
const NIGHT = NOW - 10 * H;
const place = { lat: 48.38, lon: -4.5 };
const kn = (v: number) => v / KN_PER_MS;
const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const snap = (seenAt: number, gust = 18, run = seenAt): ForecastSnapshot => ({
  ...place,
  seenAt,
  hours: Array.from({ length: 72 }, (_, i) => ({ t: seenAt + i * H, wind: kn(12), gust: kn(gust), dir: 270, wave: 1, rain: 0, day: true, model: 'AROME', run, waveModel: 'MFWAM', waveRun: run }))
});
const text = (el: Element) => (el.querySelector('.changes__text')?.textContent ?? '').replace(/\s+/g, ' ').trim();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW * 1000);
});
afterEach(() => void vi.useRealTimers());

describe('what is remembered during a visit', () => {
  it('compares with the night, keeps the morning, and still compares with the night later in the visit', () => {
    const storage = memory();
    saveSnapshot(snap(NIGHT), storage);
    const m = new ChangeMemory(storage);
    expect(m.compare(snap(NOW, 26))!.since).toBe(NIGHT);
    expect(loadSnapshots(place.lat, place.lon, storage).map((s) => s.seenAt)).toEqual([NOW, NIGHT]);
    // Seven hours on, the same visit: saved again, compared with the same night
    vi.setSystemTime((NOW + 7 * H) * 1000);
    expect(m.compare(snap(NOW + 7 * H, 26))!.since).toBe(NIGHT);
    // A new visit takes the morning
    m.newVisit();
    expect(m.compare(snap(NOW + 7 * H, 26))!.since).toBe(NOW);
  });
  it('still knows the night when the app is reopened ten minutes later', () => {
    const storage = memory();
    saveSnapshot(snap(NIGHT), storage);
    new ChangeMemory(storage).compare(snap(NOW, 26));
    vi.setSystemTime((NOW + 600) * 1000);
    expect(new ChangeMemory(storage).compare(snap(NOW, 26))!.since).toBe(NIGHT);
  });
  it('has nothing the first time, remembers it, and works without storage', () => {
    const storage = memory();
    expect(new ChangeMemory(storage).compare(snap(NOW))).toBeNull();
    expect(loadSnapshots(place.lat, place.lon, storage)).toHaveLength(1);
    expect(new ChangeMemory(undefined).compare(snap(NOW))).toBeNull();
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } };
    expect(new ChangeMemory(blocked).compare(snap(NOW))).toBeNull();
  });
  it('asks for the models only when there is something to compare or to keep', () => {
    const storage = memory();
    const m = new ChangeMemory(storage);
    expect(m.wanted(place)).toBe(true);
    saveSnapshot(snap(NOW - H), storage);
    expect(m.wanted(place)).toBe(false);
  });
});

describe('the snapshot of what is on screen', () => {
  const time = Array.from({ length: 6 }, (_, i) => NOW + i * H);
  const forecast = { hourly: { time, wind_speed_10m: time.map(() => 5), wind_gusts_10m: time.map(() => 8), wind_direction_10m: time.map(() => 270) } };
  const sea = { hourly: { time, wave_height: time.map(() => 1) } };
  it('names the model hour by hour, and leaves out the wind of hours no model is known for', () => {
    const s = seenSnapshot(place, forecast, sea, { segments: [{ label: 'AROME', from: NOW, to: NOW + H }, { label: 'ARPEGE Europe', from: NOW + 2 * H, to: NOW + 3 * H }], runs: { AROME: NIGHT, MFWAM: NIGHT } }, NOW * 1000)!;
    expect(s.hours.map((x) => x.model)).toEqual(['AROME', 'AROME', 'ARPEGE Europe', 'ARPEGE Europe', '?', '?']);
    expect(s.hours[0]).toMatchObject({ run: NIGHT, waveModel: 'MFWAM', waveRun: NIGHT, wind: 5 });
    expect(s.hours[2].run).toBeNull();
    expect(s.hours[4]).toMatchObject({ wind: null, gust: null, dir: null, wave: 1 });
  });
  it('is none without the models', () => expect(seenSnapshot(place, forecast, sea, null, NOW * 1000)).toBeNull());
});

describe('the line itself', () => {
  const make = (storage = memory()) => {
    const line = createChangeLine({ settings: { get: () => ({ units: DEFAULT_UNITS }) } } as never, place, new ChangeMemory(storage));
    document.body.replaceChildren(line.el);
    return line;
  };
  it('holds its room and says what it is doing as soon as there is a forecast to compare with', () => {
    const storage = memory();
    saveSnapshot(snap(NIGHT), storage);
    const line = make(storage);
    line.begin('Europe/Paris');
    expect(line.el.hidden).toBe(false);
    expect(text(line.el)).toBe('Comparaison avec la prévision vue hier 21 h…');
    expect(line.el.querySelector('.changes__room')!.getAttribute('aria-hidden')).toBe('true');
    line.settle(snap(NOW, 26), 'Europe/Paris');
    expect(text(line.el)).toMatch(/^Depuis hier 21 h : rafales 18 → 26 nd/);
    expect(line.detail()).toMatch(/plus fortes/);
  });
  it('stays away, even when the answer comes, if there was nothing to compare with', () => {
    const line = make();
    line.begin('Europe/Paris');
    expect(line.el.hidden).toBe(true);
    line.settle(snap(NOW), 'Europe/Paris');
    expect(line.el.hidden).toBe(true);
  });
  it('says nothing, and keeps its room, when the comparison cannot be made', () => {
    const storage = memory();
    saveSnapshot(snap(NIGHT), storage);
    const line = make(storage);
    line.begin('Europe/Paris');
    line.settle(null, 'Europe/Paris');
    expect(text(line.el)).toBe('');
    expect(line.el.hidden).toBe(false);
  });
});
