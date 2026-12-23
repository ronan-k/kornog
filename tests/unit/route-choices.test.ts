import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChoices, noGain } from '../../src/tools/route-choices';
import { createSavedList } from '../../src/tools/route-saved';
import { SavedRoutes } from '../../src/tools/route-store';
import { Notices } from '../../src/ui/notices';
import { renderPlan } from '../../src/tools/plan-view';
import { buildGpx, parseGpx, summarize, type PlanLeg } from '../../src/tools/routing/plan';

afterEach(() => document.body.replaceChildren());

describe('the results side by side', () => {
  it('each says its time, its arrival and whether it fits; choosing one says which', () => {
    const chosen = vi.fn();
    const c = createChoices(chosen);
    c.show([
      { id: 'fast', title: 'Au plus rapide', main: '3 h 40', detail: 'arrivée 14:10 · 24 NM', state: 'ready', fits: false, note: 'hors limites' },
      { id: 'short', title: 'Au plus court', main: '4 h 05', detail: 'arrivée 14:35 · 22 NM', state: 'ready', fits: true, note: 'dans vos limites' }
    ], 'short');
    const cards = [...c.root.querySelectorAll('button')];
    expect(cards.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    expect(cards[0].textContent).toContain('hors limites');
    cards[0].click();
    expect(chosen).toHaveBeenCalledWith('fast');
  });
  it('keeps the keyboard on the same card when the numbers change', () => {
    const c = createChoices(vi.fn());
    document.body.append(c.root);
    c.show([{ id: 'fast', title: 'a', state: 'working' }, { id: 'short', title: 'b', state: 'ready', main: '1 h' }], 'short');
    c.root.querySelectorAll('button')[0].focus();
    c.show([{ id: 'fast', title: 'a', state: 'ready', main: '2 h' }, { id: 'short', title: 'b', state: 'ready', main: '1 h' }], 'short');
    expect((document.activeElement as HTMLElement).dataset.choice).toBe('fast');
  });
  it('is not there without a route', () => {
    const c = createChoices(vi.fn());
    c.show([], 'short');
    expect(c.root.hidden).toBe(true);
  });
});

describe('my routes', () => {
  const A = { lat: 47.58, lon: -3.02, name: 'La Trinité' };
  const B = { lat: 47.34, lon: -3.15, name: 'Le Palais' };
  const make = () => {
    const m = new Map<string, string>();
    const routes = new SavedRoutes({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) });
    routes.add([A, B]);
    const notices = new Notices();
    const onOpen = vi.fn();
    const onNavigate = vi.fn();
    const list = createSavedList({ routes, notices, announce: vi.fn(), onOpen, onNavigate });
    document.body.append(list.root, notices.el);
    const press = (name: string) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name)!.click();
    return { routes, onOpen, onNavigate, press, list };
  };
  it('open, start and rename', () => {
    const t = make();
    t.press('Ouvrir La Trinité → Le Palais');
    expect(t.onOpen).toHaveBeenCalledWith(t.routes.list()[0]);
    t.press('Naviguer sur La Trinité → Le Palais');
    expect(t.onNavigate).toHaveBeenCalledWith(t.routes.list()[0]);
    t.press('Renommer La Trinité → Le Palais');
    const input = t.list.root.querySelector('input')!;
    expect(input.value).toBe('La Trinité → Le Palais');
    input.value = 'Belle-Île';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(t.routes.list()[0].name).toBe('Belle-Île');
    expect(t.list.root.querySelector('input')).toBeNull();
  });
  it('a route deleted can be brought back', () => {
    const t = make();
    t.press('Supprimer La Trinité → Le Palais');
    expect(t.routes.list()).toHaveLength(0);
    expect(t.list.root.hidden).toBe(true);
    t.press('Annuler');
    expect(t.routes.list()).toHaveLength(1);
    expect(t.list.root.hidden).toBe(false);
  });
});

describe('names in the plan and the GPX', () => {
  const H = 3_600_000;
  // Turns too wide to be joined
  const P = [{ lat: 47, lon: -3 }, { lat: 47.1, lon: -3 }, { lat: 47.1, lon: -2.9 }, { lat: 47, lon: -2.9 }];
  const leg = (index: number, over: Partial<PlanLeg>): PlanLeg => ({ index, from: P[index], to: P[index + 1], distKm: 11, cumKm: 11, startMs: index * H, endMs: (index + 1) * H, durationH: 1, headingDeg: 0, twsKn: 10, maxTwsKn: 12, gustKn: 15, twa: 90, side: 'babord', pointOfSail: 'travers', boatKn: 6, alongKn: 6, mode: 'direct', motor: false, motorH: 0, maneuvers: { tacks: 0, gybes: 0 }, lostS: 0, ...over });
  const legs = [leg(0, { toName: '1a' }), leg(1, { toName: '1b', gustKn: 30, twsKn: 20, maxTwsKn: 22 }), leg(2, { toName: '2' })];
  const plan = () => renderPlan({ legs, summary: summarize(legs, 0, 0), assumptions: [], distUnit: 'NM', multiDay: false, onSelect: vi.fn(), placeOf: (n) => (n === '2' ? 'Le Palais' : undefined) });
  it('« Tronçon le plus dur » is named as in the table', () => {
    const el = plan();
    const tile = [...el.querySelectorAll('.plan__stat')].find((t) => t.textContent!.includes('Tronçon le plus dur'))!;
    expect(tile.querySelector('dd')!.textContent).toMatch(/^→1b/);
    expect([...el.querySelectorAll('.plan__go')].map((b) => b.textContent)).toContain('→1b');
  });
  it('the arrival has its name in the table', () => {
    expect(plan().querySelectorAll('.plan__row th')[2].textContent).toBe('→2Le Palais');
  });
  it('names go out in the GPX and come back', () => {
    const points = [{ lat: 47.58, lon: -3.02, name: 'La Trinité' }, { lat: 47.4, lon: -3.1 }, { lat: 47.34, lon: -3.15, name: 'Le Palais & Sauzon' }];
    const text = buildGpx({ name: 'x', points, names: ['1', '1a', '2'] });
    expect(text).toContain('<name>Le Palais &amp; Sauzon</name>');
    expect(text).toContain('<name>Point 1a</name>');
    const back = parseGpx(text);
    expect(back.ok && back.points).toEqual([points[0], points[2]]);
    const plain = parseGpx(buildGpx({ name: 'x', points: points.map(({ lat, lon }) => ({ lat, lon })) }));
    expect(plain.ok && plain.points[0]).toEqual({ lat: 47.58, lon: -3.02 });
  });
});

describe('an optimiser that gains nothing', () => {
  const late = { blocked: false };
  const none = { blocked: true };
  it('is judged on the duration, by more than the margin of the calculation', () => {
    expect(noGain({ durationH: 5.25, doubt: null }, { durationH: 4.9, doubt: null })).toBe(true);
    expect(noGain({ durationH: 4.89, doubt: null }, { durationH: 4.9, doubt: null })).toBe(true);
    expect(noGain({ durationH: 4.5, doubt: null }, { durationH: 4.9, doubt: null })).toBe(false);
  });
  it('minutes gained on an arrival that does not hold are not a gain; an arrival that holds is one', () => {
    expect(noGain({ durationH: 4, doubt: late }, { durationH: 5, doubt: late })).toBe(true);
    expect(noGain({ durationH: 4, doubt: late }, { durationH: 5, doubt: null })).toBe(true);
    expect(noGain({ durationH: 6, doubt: null }, { durationH: 5, doubt: late })).toBe(false);
    expect(noGain({ durationH: 6, doubt: late }, { durationH: 5, doubt: none })).toBe(false);
  });
  it('is one line under the only card, which still opens it', () => {
    const onChoose = vi.fn();
    const c = createChoices(onChoose);
    c.show([{ id: 'fast', title: 'Au plus rapide', state: 'ready', line: 'L’optimisation ne gagne rien ici (5 h 15).' }, { id: 'short', title: 'Au plus court et au plus rapide', main: '4 h 53', state: 'ready' }], 'short');
    expect(c.root.querySelectorAll('.route-choice')).toHaveLength(1);
    const line = c.root.lastElementChild as HTMLButtonElement;
    expect(line.textContent).toBe('L’optimisation ne gagne rien ici (5 h 15). Voir cette route');
    line.click();
    expect(onChoose).toHaveBeenCalledWith('fast');
  });
});
