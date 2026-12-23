/** A race kept in one language opens in the other: what is stored is keys and the sailor's own names. */
import { afterEach, describe, expect, it, vi } from 'vitest';

type Lang = 'fr' | 'en';
/** The race modules as a page of that language loads them; storage stays, as on a real change of language. */
async function open(lang: Lang) {
  vi.resetModules();
  localStorage.setItem('kornog.lang.v1', lang);
  const [course, store, session, polars] = [await import('../../src/race/course'), await import('../../src/race/store'), await import('../../src/race/session'), await import('../../src/tools/polars')];
  const prefs = polars.loadPolarPrefs();
  const boat = { polar: polars.resolvePolar(prefs), sail: polars.sailSettings(prefs) };
  const start = (now: () => number) => new session.RaceSession({ storage: localStorage, now, boat: () => boat });
  return { ...course, ...store, start };
}
afterEach(() => localStorage.clear());

const line = { pin: { lat: 47.5, lon: -3.002 }, committee: { lat: 47.5, lon: -3 } };
const NAMES = { fr: ['Départ', 'Bouée au vent', 'Arrivée'], en: ['Start', 'Windward mark', 'Finish'] };

describe.each<[Lang, Lang]>([['fr', 'en'], ['en', 'fr'], ['fr', 'fr'], ['en', 'en']])('a race kept in %s, opened in %s', (from, to) => {
  it('gives its course, its events and its saved courses back', async () => {
    const a = await open(from);
    let now = Date.UTC(2026, 6, 14, 12);
    const s = a.start(() => now);
    s.placeEnd('pin', line.pin);
    s.placeEnd('committee', line.committee);
    s.setCourse(a.template('banane', { line, twd: 0, beatM: 1500, laps: 1 }));
    s.start('5410');
    now += 310_000;
    // Over at the gun but not recalled, the first mark passed, then the finish
    const inside = s as unknown as { data: typeof s.data; approach: { state: string; t: number } };
    inside.data = { ...s.data, atGun: { distM: -20, sigmaM: 3, back: false } };
    s.notRecalled();
    inside.approach.state = 'ask';
    inside.approach.t = now;
    s.answerPassed(true);
    now += 60_000;
    s.finish();
    s.save();
    a.saveCourse(localStorage, { ...s.data.course, name: 'Mardi soir' });

    const raw = localStorage.getItem(a.RACE_KEY)!;
    for (const text of [...NAMES.fr, ...NAMES.en, ...Object.values(a.TEMPLATES)]) expect(raw).not.toContain(text);

    const b = await open(to);
    const r = b.start(() => now);
    expect(r.phase).toBe('finished');
    expect(r.data.leg).toBe(1);
    expect(r.data.course.marks.map((m) => b.MARK_KINDS[m.kind])).toEqual(NAMES[to].slice(1));
    expect(r.data.events.map(b.eventName)).toEqual(NAMES[to]);
    expect(b.courseName(r.data.course.name)).toBe(to === 'fr' ? 'Banane' : 'Windward-leeward');
    expect(b.loadCourses(localStorage).map((c) => c.name)).toEqual(['Mardi soir']);
    b.deleteCourse(localStorage, 'Mardi soir');
    expect(b.loadCourses(localStorage)).toEqual([]);
  });
});

it('a race kept before the English interface holds French labels: read as they are, or by their kind', async () => {
  const events = [{ t: 1, kind: 'start', label: 'Départ' }, { t: 2, kind: 'mark', label: 'Bouée au vent' }, { t: 3, kind: 'finish', label: 'Arrivée' }];
  const old = { events, course: { name: 'Côtier', marks: [] } };
  for (const [lang, names, course] of [['fr', NAMES.fr, 'Côtier'], ['en', ['Start', 'Mark', 'Finish'], 'Côtier']] as const) {
    const m = await open(lang);
    localStorage.setItem(m.RACE_KEY, JSON.stringify(old));
    const r = m.loadRace(localStorage);
    expect(r.events.map(m.eventName)).toEqual(names);
    expect(m.courseName(r.course.name)).toBe(course);
  }
});

it('each point of sail keeps its own row in both languages', async () => {
  for (const lang of ['fr', 'en'] as const) {
    const m = await open(lang);
    expect(new Set([30, 60, 90, 125, 150, 175].map(m.pointOfSail)).size).toBe(6);
  }
});

it.each<[Lang, string[]]>([['fr', ['0 minute', '1 minute', '2 minutes']], ['en', ['0 minutes', '1 minute', '2 minutes']]])('minutes in words, in %s', async (lang, words) => {
  await open(lang);
  const { minutesInWords } = await import('../../src/race/ui-parts');
  expect([0, 1, 2].map(minutesInWords)).toEqual(words);
});
