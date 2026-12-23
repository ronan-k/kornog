import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { DEFAULT_WINDOW_LIMITS } from '../../src/panels/window';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { turnBackWords, type TurnBackGoal } from '../../src/tools/turn-back-plan';
import { TURN_BACK_KEY, TurnBackControl } from '../../src/ui/turn-back-ui';

const MIN = 60_000;
const H = 60 * MIN;
const NOW = Date.parse('2026-12-23T10:00:00Z');
const TZ = 'Europe/Paris';
const HOME = { lat: 47.2, lon: -4.2, name: 'Départ' };
const plain = (s: string | null) => (s ?? '').replace(/[\u00a0\u202f]/g, ' ');
const goal: TurnBackGoal = { home: HOME, kind: 'time', deadlineMs: NOW + 7 * H, marginMin: 30, tz: TZ };
const ok = { ok: true as const, leaveMs: NOW + 2 * H, limitMs: NOW + 2.4 * H, etaMs: NOW + 6.5 * H, back: [], track: [], because: null };
const words = (result: Parameters<typeof turnBackWords>[1], now = NOW, g = goal) => {
  const w = turnBackWords(g, result, now);
  return { ...w, line: plain(w.line), detail: plain(w.detail) };
};

describe('the words of the turn-back time', () => {
  it('gives the safe time first, then the limit', () => {
    const w = words(ok);
    expect(w.line).toBe('Demi-tour au plus tard à 13:00, dans 2 h 00');
    expect(w.detail).toContain('30 min de marge avant 18:00');
    expect(w.detail).toContain('Sans marge : 13:24');
    expect(w.tone).toBe('plain');
  });
  it('raises its tone in the last quarter of an hour, then says now, then says it is past', () => {
    expect(words(ok, NOW + 1.8 * H).tone).toBe('watch');
    expect(words(ok, NOW + 2.1 * H).line).toContain('Demi-tour maintenant');
    expect(words(ok, NOW + 2.1 * H).detail).toContain('13:24');
    expect(words(ok, NOW + 3 * H).line).toContain('est passée');
  });
  it('says what is left of the margin, and by how much it is too late', () => {
    expect(words({ ok: false, kind: 'margin', etaMs: NOW + 6.8 * H }).line).toBe('Demi-tour maintenant : retour prévu à 17:48');
    expect(words({ ok: false, kind: 'margin', etaMs: NOW + 6.8 * H }).detail).toContain('12 min de marge au lieu de 30');
    const late = words({ ok: false, kind: 'late', etaMs: NOW + 8 * H }, NOW, { ...goal, kind: 'sunset' });
    expect(late.line).toBe('Trop tard pour le coucher du soleil (18:00)');
    expect(late.detail).toContain('retour prévu à 19:00');
  });
  it('names the wind of the way back, and warns when it is above the limits', () => {
    const limits = { windKn: 20, gustKn: 25, chosen: true };
    const say = (blow: { windKn: number; gustKn: number | null; gustGap: boolean }, l = limits, r: object = ok) => {
      const w = turnBackWords(goal, { ...r, blow } as never, NOW, { units: DEFAULT_UNITS, limits: l });
      return { ...w, detail: plain(w.detail) };
    };
    const calm = say({ windKn: 12.2, gustKn: 17, gustGap: false });
    expect(calm.tone).toBe('plain');
    expect(calm.detail).toMatch(/Vent au retour : 12 nd, rafales 17 nd\.$/);
    const storm = say({ windKn: 46.7, gustKn: 65.3, gustGap: false });
    expect(storm).toMatchObject({ tone: 'watch', stage: 1 });
    expect(storm.detail).toMatch(/^Vent fort au retour : 47 nd, rafales 65 nd, au-dessus de vos limites\. Retour à/);
    expect(say({ windKn: 15, gustKn: 30, gustGap: false }, { ...limits, chosen: false }).detail).toMatch(/^Vent fort au retour : 15 nd, rafales 30 nd, au-dessus des limites par défaut\./);
    expect(say({ windKn: 12, gustKn: null, gustGap: true }).detail).toContain('Vent au retour : 12 nd, rafales inconnues.');
    expect(say({ windKn: 12, gustKn: 17, gustGap: true }).detail).toContain('Vent au retour : 12 nd, rafales 17 nd ou plus.');
    expect(say({ windKn: 47, gustKn: 65, gustGap: false }, limits, { ok: false, kind: 'late', etaMs: NOW + 8 * H }).detail).toMatch(/^En rentrant maintenant.*\. Vent fort au retour : 47 nd/);
  });
  it('gives the reason when it cannot be computed', () => {
    const w = words({ ok: false, kind: 'calm', message: 'Vent trop faible.' });
    expect(w.line).toBe('Demi-tour non calculé');
    expect(w.detail).toContain('Vent trop faible.');
    expect(w.tone).toBe('unknown');
  });
});

type State = { status: string; fix: { lat: number; lon: number; t: number; accuracy: number } | null; motion: unknown };
let controls: TurnBackControl[] = [];
function setup(fail = false, ms = 6, stream: ((hour: number) => number | null) | null = null) {
  const net = { fail };
  const listeners = new Set<(s: State) => void>();
  const live = { state: { status: 'off', fix: null, motion: null } as State, subscribe: (l: (s: State) => void) => (listeners.add(l), l(live.state), () => listeners.delete(l)) };
  const hours = Array.from({ length: 72 }, (_, i) => NOW / 1000 + (i - 12) * 3600);
  const get = vi.fn(async (url: string) => {
    if (net.fail) throw new Error('offline');
    const n = (new URL(url).searchParams.get('latitude') ?? '').split(',').length;
    if (url.includes('marine')) {
      if (!stream) throw new Error('no current');
      const sea = { hourly: { time: hours, ocean_current_velocity: hours.map((t) => stream(t - NOW / 1000)), ocean_current_direction: hours.map(() => 0) } };
      return { data: Array.from({ length: n }, () => sea), fetchedAt: NOW, stale: false };
    }
    const one = { timezone: TZ, hourly: { time: hours, wind_speed_10m: hours.map(() => ms), wind_direction_10m: hours.map(() => 270), wind_gusts_10m: hours.map(() => ms * 1.4) } };
    return { data: n > 1 ? Array.from({ length: n }, () => one) : one, fetchedAt: NOW, stale: false };
  });
  const ctx = { map: null, client: { get }, announce: vi.fn(), store: { get: () => ({ point: null }) }, settings: { get: () => ({ units: DEFAULT_UNITS, window: DEFAULT_WINDOW_LIMITS, windowChosen: false }) } };
  const water = vi.fn(async (points: { lat: number; lon: number }[]) => ({ points, checked: true }));
  const control = new TurnBackControl(ctx as never, live as never, { wayHome: water });
  controls.push(control);
  const view = control.view('turn');
  document.body.replaceChildren(view);
  const emit = (fix: State['fix'], motion: unknown = null) => {
    live.state = { status: fix ? 'active' : 'locating', fix, motion };
    for (const l of [...listeners]) l(live.state);
  };
  return { net, control, view, emit, ctx, get, water };
}
const at = (nm: number, t = Date.now()) => ({ ...destination(HOME, 0, nm * KM_PER_NM), t, accuracy: 5 });
const settle = () => vi.advanceTimersByTimeAsync(20);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  localStorage.clear();
});
afterEach(() => {
  for (const c of controls.splice(0)) c.destroy();
  vi.useRealTimers();
});

describe('the turn-back control', () => {
  const choose = (view: HTMLElement, time: string) => {
    view.querySelector<HTMLButtonElement>('.next-event__btn')!.click();
    const input = view.querySelector<HTMLInputElement>('input[type="time"]')!;
    input.value = time;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    view.querySelector<HTMLButtonElement>('[data-testid="turn-start"]')!.click();
  };

  it('asks only for the hour; the place and the margin are said, and folded at the end', async () => {
    const { view, emit } = setup();
    emit(at(0));
    emit(at(6));
    choose(view, '18:00');
    await settle();
    const f = view.querySelector<HTMLDetailsElement>('details.advanced')!;
    const title = () => plain(f.querySelector('summary')!.textContent);
    expect(f.open).toBe(false);
    expect(view.querySelector('form')!.lastElementChild).toBe(f);
    for (const s of view.querySelectorAll('select')) expect(s.closest('details')).toBe(f);
    expect(title()).toBe('Réglages avancés');
    const said = () => plain(view.querySelector('.turn-back__assumed')!.textContent);
    expect(said()).toMatch(/^Retour à : Départ \(GPS de \d\d:\d\d\), avec 30 min de marge\.$/);
    const margin = view.querySelectorAll('select')[1];
    margin.value = '60';
    margin.dispatchEvent(new Event('change', { bubbles: true }));
    expect(title()).toBe('Réglages avancés · 1 modifié');
    expect(said()).toContain('60 min de marge');
    f.querySelector<HTMLButtonElement>('.advanced__reset')!.click();
    expect(margin.value).toBe('30');
    expect(said()).toContain('30 min de marge');
    view.querySelector<HTMLButtonElement>('[data-testid="turn-stop"]')!.click();
  });

  it('computes from the GPS, and keeps its goal over a reload', async () => {
    const { view, emit } = setup();
    emit(at(0));
    emit(at(6));
    choose(view, '18:00');
    await settle();
    expect(plain(view.textContent)).toMatch(/Demi-tour au plus tard à \d\d:\d\d, dans/);
    expect(plain(view.textContent)).toContain('Courant non pris en compte');
    const again = setup();
    again.emit(at(6));
    await settle();
    expect(plain(again.view.textContent)).toMatch(/Demi-tour au plus tard/);
  });

  it('on a route, goes on at the pace of the arrival shown, not at the speed of the moment', async () => {
    const { control, view, emit } = setup();
    control.route = () => ({ points: [destination(HOME, 0, 40 * KM_PER_NM)], behind: [HOME], paceKn: 4 });
    emit(at(6), { sogKt: 7.5, cogDeg: 90, moving: true });
    choose(view, '18:00');
    await settle();
    expect(plain(view.textContent)).toContain('suite de la route à 4 nd, l’allure de l’arrivée affichée');
    control.route = () => ({ points: [destination(HOME, 0, 40 * KM_PER_NM)], behind: [HOME], paceKn: null });
    vi.setSystemTime(NOW + 6 * MIN);
    emit(at(6.5), { sogKt: 7.5, cogDeg: 90, moving: true });
    await settle();
    expect(plain(view.textContent)).toContain('suite de la route à 7,5 nd, votre vitesse actuelle');
  });

  it('goes back to where the GPS was turned on, not to where it is after a reload', async () => {
    const { emit } = setup();
    emit(at(0));
    emit(at(6));
    vi.advanceTimersByTime(MIN);
    const { view, emit: later } = setup();
    later(at(7));
    choose(view, '18:00');
    await settle();
    const kept = JSON.parse(localStorage.getItem(TURN_BACK_KEY)!);
    expect(kept.home.lat).toBeCloseTo(HOME.lat, 3);
  });

  it('computes again at a calm rhythm, not at every position', async () => {
    const { view, emit, water } = setup();
    emit(at(0));
    emit(at(6));
    choose(view, '18:00');
    await settle();
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(1000);
      emit(at(6 + i * 0.001));
    }
    await settle();
    expect(water).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5 * MIN);
    emit(at(6.1));
    await settle();
    expect(water).toHaveBeenCalledTimes(2);
  });

  it('says why when there is no forecast, and when the GPS is silent', async () => {
    const { view, emit } = setup(true);
    emit(at(0));
    emit(at(6));
    choose(view, '18:00');
    await settle();
    expect(plain(view.textContent)).toContain('Demi-tour non calculé');
    expect(plain(view.textContent)).toContain('prévision');
    const two = setup();
    two.emit(at(6, Date.now() - 10 * MIN));
    await settle();
    expect(plain(two.view.textContent)).toContain('GPS muet depuis 10 min');
  });

  const said = (view: HTMLElement) => ({ line: plain(view.querySelector('.next-event__line')!.textContent), detail: plain(view.querySelector('.next-event__detail')!.textContent), tone: view.dataset.tone });
  /** The minutes go by, with or without a GPS and a network. */
  async function pass(minutes: number, each: (nm: number) => void = () => {}) {
    for (let i = 0; i < minutes; i++) {
      await vi.advanceTimersByTimeAsync(MIN);
      each(6 + i * 0.0001);
      await settle();
    }
  }
  const sailing = async (s: ReturnType<typeof setup>, time = '14:00') => {
    s.emit(at(0));
    s.emit(at(6));
    choose(s.view, time);
    await settle();
  };

  it('without a network, computes again with the forecast held, and still raises the alert', async () => {
    const s = setup();
    await sailing(s);
    expect(said(s.view).line).toContain('Demi-tour au plus tard à 12:31');
    s.net.fail = true;
    s.ctx.announce.mockClear();
    await pass(60, (nm) => s.emit(at(nm)));
    expect(said(s.view).line).toMatch(/^Demi-tour au plus tard à 12:3\d/);
    expect(plain(s.view.textContent)).toContain('prévision reçue à 11:00, hors ligne');
    expect(plain(s.view.textContent)).toMatch(/Calculé à (11:5\d|12:00)/);
    await pass(35, (nm) => s.emit(at(nm)));
    expect(said(s.view).tone).toBe('watch');
    expect(plain(s.ctx.announce.mock.calls.map((c) => c[0]).join(' '))).toMatch(/Demi-tour au plus tard à 12:\d\d, dans 1\d min/);
  });

  it('keeps the last answer, dated, when the forecast held does not cover the way back', async () => {
    const s = setup();
    await sailing(s);
    s.net.fail = true;
    await vi.advanceTimersByTimeAsync(6 * MIN);
    // 60 NM away: no forecast was fetched there
    s.emit(at(60));
    await settle();
    expect(said(s.view).line).toContain('Demi-tour au plus tard à 12:31');
    expect(said(s.view).detail).toContain('Calculé à 11:00, prévision non rechargée depuis.');
    s.net.fail = false;
    await vi.advanceTimersByTimeAsync(3 * MIN);
    s.emit(at(6));
    await settle();
    expect(said(s.view).detail).not.toContain('non rechargée');
  });

  it('a silent GPS does not mute the alert: soon, then now, then past', async () => {
    const s = setup();
    const buzz = vi.fn();
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { vibrate: buzz }));
    await sailing(s);
    s.ctx.announce.mockClear();
    await pass(70);
    expect(said(s.view)).toMatchObject({ tone: 'unknown' });
    expect(s.ctx.announce).not.toHaveBeenCalled();
    await pass(60);
    const told = s.ctx.announce.mock.calls.map((c) => plain(c[0]));
    expect(told).toHaveLength(3);
    expect(told[0]).toMatch(/^Demi-tour au plus tard à 12:31, dans 15 min/);
    expect(told[1]).toMatch(/^Demi-tour maintenant : la marge est entamée/);
    expect(told[2]).toMatch(/^L’heure du demi-tour est passée \(13:01\)/);
    expect(told[2]).toContain('Calculé à 11:00. GPS muet depuis');
    expect(buzz).toHaveBeenCalledTimes(3);
    expect(said(s.view).tone).toBe('watch');
    vi.unstubAllGlobals();
  });

  it('once home, no alert comes later, whatever the GPS does', async () => {
    const s = setup();
    await sailing(s);
    s.emit(at(0));
    await settle();
    expect(said(s.view).line).toBe('Vous êtes au lieu de retour');
    s.ctx.announce.mockClear();
    s.emit(null);
    await pass(180);
    expect(s.ctx.announce).not.toHaveBeenCalled();
  });

  it('a silent GPS last seen at the place to come back to does not say that the boat is there', async () => {
    const s = setup();
    s.emit(at(0));
    choose(s.view, '14:00');
    await settle();
    expect(said(s.view).line).toBe('Vous êtes au lieu de retour');
    await pass(30);
    expect(said(s.view)).toMatchObject({ line: 'Demi-tour non calculé', detail: 'GPS muet depuis 30 min.', tone: 'unknown' });
  });

  it('does not announce calmly a return in a gale', async () => {
    const s = setup(false, 24);
    await sailing(s, '18:00');
    expect(said(s.view).tone).toBe('watch');
    expect(said(s.view).detail).toMatch(/^Vent fort au retour : 47 nd, rafales 65 nd, au-dessus des limites par défaut\./);
    expect(s.ctx.announce).toHaveBeenCalledTimes(1);
  });

  it('says why a later return would fail: the stream, not a calm', async () => {
    const s = setup(false, 6, (t) => (t >= 2 * 3600 ? 12 : 0));
    await sailing(s, '18:00');
    expect(plain(s.view.textContent)).toContain('En partant plus tard, un courant trop fort arrête le voilier.');
    expect(plain(s.view.textContent)).not.toContain('calme');
  });

  it('never says that the current is counted where it is not known', async () => {
    const all = setup(false, 6, () => 0.5);
    await sailing(all);
    expect(plain(all.view.textContent)).toContain('Courant du modèle compté ; il sous-estime');
    const part = setup(false, 6, (t) => (t < 3 * 3600 ? 0.5 : null));
    await sailing(part);
    expect(plain(part.view.textContent)).toContain('Courant inconnu sur une partie du retour, compté nul là ; il peut retarder le retour.');
    expect(plain(part.view.textContent)).not.toContain('Courant du modèle compté');
    const none = setup(false, 6, (t) => (t < 0 ? 0.5 : null));
    await sailing(none);
    expect(plain(none.view.textContent)).toContain('Courant non pris en compte : pas de prévision ici.');
  });

  it('forgets the goal of a past outing', () => {
    localStorage.setItem(TURN_BACK_KEY, JSON.stringify({ ...goal, deadlineMs: NOW - 13 * H }));
    const { view } = setup();
    expect(view.textContent).toContain('Rentrer avant…');
  });

  it('stops when asked', async () => {
    const { view, emit } = setup();
    emit(at(0));
    emit(at(6));
    choose(view, '18:00');
    await settle();
    view.querySelector<HTMLButtonElement>('[data-testid="turn-stop"]')!.click();
    expect(view.textContent).not.toContain('Demi-tour au plus tard');
    expect(localStorage.getItem(TURN_BACK_KEY)).toBe('');
  });
});
