import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { destination } from '../../src/tools/geo';
import { markLine, readMarks } from '../../src/tools/log-marks';
import { toGpx } from '../../src/tools/logbook';
import { MOB_KEY } from '../../src/tools/mob';
import { MobControl } from '../../src/tools/mob-ui';
import type { LiveState } from '../../src/tools/position';

const SPOT = { lat: 48.36, lon: -4.6 };
const T0 = Date.UTC(2026, 11, 23, 14, 0, 0);

function setup() {
  const listeners = new Set<(s: LiveState) => void>();
  const live = {
    state: { status: 'off', fix: null, motion: null, error: null, following: false, wakeLock: false } as LiveState,
    start: vi.fn(),
    setWakeLock: vi.fn(async () => {}),
    setFollowing: vi.fn(),
    subscribe: (l: (s: LiveState) => void) => {
      listeners.add(l);
      l(live.state);
      return () => listeners.delete(l);
    }
  };
  const ctx = { map: null, announce: vi.fn(), settings: { reducedMotion: () => true } };
  const mob = new MobControl(ctx as never, live as never);
  const fix = (p: { lat: number; lon: number }, cogDeg: number | null = 90, accuracy = 6) => {
    live.state = { ...live.state, status: 'active', fix: { ...p, accuracy, t: Date.now(), speed: null, heading: null }, motion: { sogKt: 5, cogDeg, moving: cogDeg !== null, source: 'device' } };
    for (const l of [...listeners]) l(live.state);
  };
  const fail = () => {
    live.state = { ...live.state, status: 'error', fix: null, motion: null, error: 'refused' };
    for (const l of [...listeners]) l(live.state);
  };
  const button = mob.button();
  document.body.append(button);
  return { mob, live, ctx, fix, fail, button };
}
const press = (b: HTMLElement) => b.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
const release = (b: HTMLElement) => b.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
const keyClick = (b: HTMLElement) => b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  localStorage.clear();
  document.body.replaceChildren();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(() => vi.useRealTimers());

describe('the man-overboard button', () => {
  it('marks after a long press, at the moment the press began', () => {
    const { fix, button, mob } = setup();
    fix(SPOT);
    press(button);
    vi.advanceTimersByTime(500);
    expect(Number(button.style.getPropertyValue('--hold'))).toBeGreaterThan(0.3);
    expect(mob.active).toBe(false);
    vi.advanceTimersByTime(700);
    expect(mob.active).toBe(true);
    expect(JSON.parse(localStorage.getItem(MOB_KEY)!).atMs).toBe(T0);
    expect($('mob').hasAttribute('open')).toBe(true);
  });
  it('a short touch does nothing but say to keep pressing', () => {
    const { fix, button, mob } = setup();
    fix(SPOT);
    press(button);
    vi.advanceTimersByTime(300);
    release(button);
    expect(button.textContent).toContain('Gardez appuyé');
    vi.advanceTimersByTime(4000);
    expect(mob.active).toBe(false);
    expect(button.textContent).toContain('Homme à la mer');
  });
  it('asks the keyboard to confirm, and forgets after a while', () => {
    const { fix, button, mob } = setup();
    fix(SPOT);
    keyClick(button);
    expect(mob.active).toBe(false);
    expect(button.textContent).toContain('Confirmer');
    vi.advanceTimersByTime(7000);
    keyClick(button);
    expect(mob.active).toBe(false);
    vi.advanceTimersByTime(500);
    keyClick(button);
    expect(mob.active).toBe(true);
  });
});

describe('with someone overboard', () => {
  const start = () => {
    const s = setup();
    s.fix(SPOT);
    press(s.button);
    vi.advanceTimersByTime(1100);
    return s;
  };
  it('shows the way back, the time and the position, and keeps the screen on', () => {
    const s = start();
    vi.advanceTimersByTime(60_000);
    s.fix(destination(SPOT, 0, 0.5));
    expect($('mob-bearing').textContent).toBe('180°');
    expect($('mob-distance').textContent).toBe('500 m');
    expect($('mob-side').textContent).toContain('tribord');
    expect($('mob-since').textContent).toBe('01:01');
    expect($('mob-position').textContent).toContain('48° 21,60′ N');
    expect(s.live.setWakeLock).toHaveBeenCalledWith(true);
  });
  it('puts the call before anything else', () => {
    start();
    expect($('mob').querySelector('p')!.textContent).toMatch(/^Appelez d’abord/);
  });
  it('says when the GPS has gone silent, and that nothing is known of the way back', () => {
    const s = start();
    vi.advanceTimersByTime(30_000);
    expect($('mob-distance').textContent).toBe('—');
    expect($('mob-side').textContent).toBe('Direction et distance inconnues');
    expect($('mob-fix').textContent).toMatch(/^GPS muet depuis/);
    expect($('mob-fix').textContent).not.toContain('marque au');
    expect($('mob-position').textContent).toContain('48° 21,60′ N');
    s.fix(destination(SPOT, 0, 0.5));
    expect($('mob-bearing').textContent).toBe('180°');
    vi.advanceTimersByTime(20_000);
    expect($('mob-bearing').textContent).toBe('—');
    expect($('mob-fix').textContent).toBe('GPS muet depuis 20\u00a0s. À ce moment-là : marque au 180°, à 500 m.');
  });
  it('says that a coarse position cannot give a direction', () => {
    const s = start();
    vi.advanceTimersByTime(60_000);
    s.fix(destination(SPOT, 90, 1.5), 90, 2000);
    expect($('mob-side').textContent).toBe('Position trop imprécise pour une direction');
    expect($('mob-distance').textContent).toBe('—');
    expect($('mob-fix').textContent).toContain('± 2000 m');
  });
  it('is not ended by closing the screen: the figures stay on a bar', () => {
    const s = start();
    ($('mob') as HTMLDialogElement).close();
    expect(s.mob.active).toBe(true);
    expect($('mob-bar').hidden).toBe(false);
    $('mob-bar').click();
    expect($('mob').hasAttribute('open')).toBe(true);
  });
  it('comes back after a reload and starts the GPS again', () => {
    start();
    document.body.replaceChildren();
    const again = setup();
    expect(again.mob.active).toBe(true);
    expect(again.live.start).toHaveBeenCalled();
    expect($('mob').hasAttribute('open')).toBe(true);
  });
  it('ends only after a long press, and the logbook keeps it', () => {
    const s = start();
    expect(readMarks()).toMatchObject([{ atMs: T0, endedAt: null, lat: SPOT.lat }]);
    press($('mob-end'));
    vi.advanceTimersByTime(600);
    expect(s.mob.active).toBe(true);
    vi.advanceTimersByTime(1500);
    expect(s.mob.active).toBe(false);
    expect(localStorage.getItem(MOB_KEY)).toBe('');
    expect(readMarks()[0].endedAt).toBeGreaterThan(T0);
    expect(toGpx([], 'x', readMarks())).toContain('<wpt lat="48.360000" lon="-4.600000">');
  });
  it('a mark forgotten since the day before does not hide a new fall; pressed again within hours, the first place stays', () => {
    const { button, fix } = setup();
    const hold = () => {
      press(button);
      vi.advanceTimersByTime(1100);
      release(button);
    };
    fix(SPOT);
    hold();
    const first = JSON.parse(localStorage.getItem(MOB_KEY)!);
    vi.setSystemTime(T0 + 2 * 3_600_000);
    fix(destination(SPOT, 90, 5));
    hold();
    expect(JSON.parse(localStorage.getItem(MOB_KEY)!).atMs).toBe(first.atMs);
    vi.setSystemTime(T0 + 20 * 3_600_000);
    const there = destination(SPOT, 90, 30);
    fix(there);
    hold();
    const second = JSON.parse(localStorage.getItem(MOB_KEY)!);
    expect(second.atMs).toBeGreaterThan(T0 + 19 * 3_600_000);
    expect(second.fix.lon).toBeCloseTo(there.lon, 4);
    // The first one is still in the logbook
    expect(readMarks().filter((m) => m.kind === 'mob')).toHaveLength(2);
  });
  it('gives the mark its true error, and does not call the place very close when the fall may be far', () => {
    const s = setup();
    s.fix(SPOT);
    vi.advanceTimersByTime(14_000);
    press(s.button);
    vi.advanceTimersByTime(20_000);
    // 5 knots for 14 s, and the 6 m of the GPS
    expect($('mob-mark').textContent).toBe('Dernière position connue, 14\u00a0s avant l’appui, ± 42 m.');
    s.fix(SPOT);
    expect($('mob-side').textContent).toContain('Tout près');
    localStorage.clear();
    document.body.replaceChildren();
    const old = setup();
    old.fix(SPOT);
    vi.advanceTimersByTime(60_000);
    press(old.button);
    vi.advanceTimersByTime(10_000);
    old.fix(SPOT);
    expect($('mob-side').textContent).toBe('Vous êtes à la marque : la chute a pu avoir lieu plus loin');
    expect($('mob-mark').textContent).toContain('cherchez autour');
  });
  it('does not promise a position that the phone refuses to give', () => {
    const s = setup();
    press(s.button);
    vi.advanceTimersByTime(1100);
    expect($('mob-fix').textContent).toBe('Pas encore de position GPS du bateau.');
    s.fail();
    expect($('mob-fix').textContent).toBe('Le téléphone ne donne pas la position : lisez-la sur le GPS du bord.');
    expect($('mob-mark').textContent).toBe('Aucune marque : notez l’heure et la position du bord.');
  });
  it('without any position says so, then takes the first that comes', () => {
    const s = setup();
    press(s.button);
    vi.advanceTimersByTime(1100);
    expect(s.live.start).toHaveBeenCalled();
    expect($('mob-position').textContent).toContain('Aucune position');
    vi.advanceTimersByTime(8000);
    s.fix(SPOT);
    expect($('mob-position').textContent).toContain('48° 21,60′ N');
    expect($('mob-mark').textContent).toContain('après l’appui');
  });
  it('a first position long after the fall is not called the place of the fall', () => {
    const s = setup();
    press(s.button);
    vi.advanceTimersByTime(1100);
    expect($('mob-drift').textContent).toBe('La personne dérive avec le courant et le vent.');
    vi.advanceTimersByTime(720_000 - 1100);
    s.fix(SPOT);
    expect($('mob-mark').textContent).toMatch(/^Position du bateau à \d\d:\d\d, 12\u00a0min après l’appui : pas le lieu de la chute\.$/);
    expect($('mob-side').textContent).toBe('Lieu de la chute inconnu : pas de direction');
    expect($('mob-distance').textContent).toBe('—');
    expect($('mob').textContent).not.toContain('La marque est le lieu de la chute');
    expect(markLine(readMarks()[0])).toContain('position du bateau 12\u00a0min après ');
    expect(toGpx([], 'x', readMarks())).toContain('<name>Homme à la mer : position du bateau 12\u00a0min après</name>');
  });
  it('the note on the drift speaks of the place of the fall only when the mark is there', () => {
    start();
    expect($('mob-drift').textContent).toBe('La marque est le lieu de la chute : la personne dérive avec le courant et le vent.');
    localStorage.clear();
    document.body.replaceChildren();
    const old = setup();
    old.fix(SPOT);
    vi.advanceTimersByTime(60_000);
    press(old.button);
    vi.advanceTimersByTime(1100);
    expect($('mob-drift').textContent).toBe('La personne dérive avec le courant et le vent.');
  });
});
