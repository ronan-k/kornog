import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { Navigator } from '../../src/tools/nav';
import { loadSession } from '../../src/tools/nav-session';
import type { LiveState } from '../../src/tools/position';

const A = { lat: 47.7, lon: -3.4 };
const nmFrom = (p: { lat: number; lon: number }, bearing: number, nm: number) => destination(p, bearing, nm * KM_PER_NM);
// A north-south route, 2 NM legs
const P1 = nmFrom(A, 0, 2);
const P2 = nmFrom(P1, 0, 2);
const P3 = nmFrom(P2, 0, 2);
const POINTS = [A, P1, P2, P3];

function setup() {
  const listeners = new Set<(s: LiveState) => void>();
  const live = {
    state: { status: 'off', fix: null, motion: null, error: null, following: false, wakeLock: false } as LiveState,
    mapBearing: null as number | null,
    covers: new Set<HTMLElement>(),
    start: vi.fn(() => {
      live.state = { ...live.state, status: 'active' };
    }),
    stop: vi.fn(),
    setFollowing: vi.fn(),
    setWakeLock: vi.fn(async () => {}),
    subscribe: vi.fn((l: (s: LiveState) => void) => {
      listeners.add(l);
      l(live.state);
      return () => listeners.delete(l);
    })
  };
  const ctx = { map: null, announce: vi.fn(), settings: { reducedMotion: () => true, get: () => ({ window: { windMax: 10, gustMax: 13 }, windowChosen: false, units: DEFAULT_UNITS }) }, client: { get: vi.fn(() => new Promise(() => {})) } };
  const nav = new Navigator(ctx as never, live as never);
  const fix = (p: { lat: number; lon: number }) => {
    live.state = { ...live.state, status: 'active', fix: { lat: p.lat, lon: p.lon, accuracy: 5, t: Date.now() } as never };
    for (const l of [...listeners]) l(live.state);
  };
  const priv = nav as unknown as { next: number; finished: boolean; manual(d: 1 | -1): void };
  return { nav, live, fix, priv, client: ctx.client };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  localStorage.clear();
});

describe('Navigator lifecycle', () => {
  it('still stops the GPS watch it started after the navigation is restarted', () => {
    const { nav, live } = setup();
    nav.start(POINTS);
    expect(live.start).toHaveBeenCalledTimes(1);
    nav.start(POINTS);
    nav.stop();
    expect(live.stop).toHaveBeenCalledTimes(1);
  });

  it('leaves a GPS watch it did not start running', () => {
    const { nav, live } = setup();
    live.state = { ...live.state, status: 'active' };
    nav.start(POINTS);
    nav.start(POINTS);
    nav.stop();
    expect(live.stop).not.toHaveBeenCalled();
  });
});

describe('Navigator in another time zone than the device', () => {
  it('gives the hours of arrival and of the wind by the clock of the place', async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 22, 8));
    const { nav, fix, client } = setup();
    const at = Date.UTC(2026, 11, 22, 8) / 1000;
    client.get.mockResolvedValue({ stale: false, fetchedAt: Date.now(), data: { timezone: 'Atlantic/Azores', hourly: { time: [at], wind_speed_10m: [6], wind_gusts_10m: [8], wind_direction_10m: [270] } } } as never);
    nav.start(POINTS, { etasMs: [8, 9, 10, 11].map((h) => Date.UTC(2026, 11, 22, h)), trip: null });
    fix(A);
    await vi.advanceTimersByTimeAsync(10);
    fix(A);
    const said = nav.el.textContent!;
    // 11:00 UTC is 10:00 in the Azores
    expect(said).toContain('D’après le plan (10:00)');
    expect(said).toContain('Vent prévu ici à 07:00');
  });
});

describe('Navigator without network', () => {
  it('dates the wind kept for the route, and says how far from the boat it was asked', async () => {
    const { nav, fix, client } = setup();
    const at = Math.floor(Date.now() / 3_600_000) * 3600;
    client.get.mockResolvedValue({ stale: true, fetchedAt: Date.parse('2026-12-22T05:00:00Z'), awayKm: 6.2, data: { hourly: { time: [at], wind_speed_10m: [6], wind_gusts_10m: [8], wind_direction_10m: [270] } } } as never);
    nav.start(POINTS);
    fix(P1);
    await vi.advanceTimersByTimeAsync(10);
    expect(client.get.mock.calls[0]).toMatchObject([expect.any(String), { nearKm: expect.any(Number) }]);
    expect(nav.el.textContent).toMatch(/Prévision hors ligne du 22 décembre à \d\d:00, à 3.NM d’ici/);
    expect(nav.el.textContent).toContain('d’ouest, 270°');
  });
});

describe('Navigator manual waypoint change', () => {
  it('keeps the waypoint chosen with Précédent when the next fix is still past the perpendicular', () => {
    const { nav, fix, priv } = setup();
    nav.start(POINTS);
    fix(nmFrom(P1, 0, 0.3)); // past P1 by the perpendicular rule, outside the arrival circle
    expect(priv.next).toBe(2);
    priv.manual(-1);
    expect(priv.next).toBe(1);
    fix(nmFrom(P1, 0, 0.5));
    expect(priv.next).toBe(1);
    fix(nmFrom(P1, 0, 0.9));
    expect(priv.next).toBe(1);
  });

  it('advances again after the boat has come back and reaches the arrival circle', () => {
    const { nav, fix, priv } = setup();
    nav.start(POINTS);
    fix(nmFrom(P1, 0, 0.3));
    priv.manual(-1);
    fix(nmFrom(P1, 180, 1)); // back before the waypoint: the override is over
    expect(priv.next).toBe(1);
    fix(nmFrom(P1, 180, 0.02)); // inside the arrival circle
    expect(priv.next).toBe(2);
  });
});

describe('Navigator after the final arrival', () => {
  it('shows no cross-track error and raises no cross-track alarm', () => {
    const { nav, fix, priv } = setup();
    nav.start(POINTS);
    fix(nmFrom(P1, 0, 0.3));
    fix(nmFrom(P2, 0, 0.3));
    fix(P3);
    expect(priv.finished).toBe(true);
    // Turn off the route, well beyond the 0.2 NM default threshold
    fix(nmFrom(P3, 90, 1));
    expect(nav.el.querySelector('[data-testid="nav-xte"]')?.textContent).toBe('Arrivé');
    expect(nav.el.textContent).not.toContain('Écart de route de');
  });
});

describe('Navigator started away from the route', () => {
  const said = (nav: Navigator) => nav.el.querySelector('[data-testid="nav-alerts"]')!.textContent!;
  const wait = (nav: Navigator) => nav.el.querySelector<HTMLElement>('[data-testid="nav-xte-wait"]')!;
  const off = (nm: number) => nmFrom(nmFrom(A, 0, 1), 90, nm);

  it('raises no cross-track alarm before the boat has been on the route, and says so beside the figure', () => {
    const { nav, fix } = setup();
    nav.start(POINTS);
    fix(off(1));
    expect(said(nav)).toBe('');
    expect(nav.el.querySelector('[data-testid="nav-xte"]')!.textContent).toMatch(/^1,00 NM à tribord/);
    expect(wait(nav).textContent).toBe('L’alerte commencera une fois sur la route.');
    fix(off(0.1));
    expect(wait(nav).textContent).toBe('');
    fix(off(0.5));
    expect(said(nav)).toMatch(/^Écart de route de 0,50 NM/);
  });
  it('waits again after a point chosen by hand', () => {
    const { nav, fix, priv } = setup();
    nav.start(POINTS);
    fix(off(0));
    priv.manual(1);
    fix(off(0.5));
    expect(said(nav)).toBe('');
  });
  it('is not on the route on the line drawn beyond its ends', () => {
    const { nav, fix } = setup();
    nav.start(POINTS);
    fix(nmFrom(A, 180, 3));
    fix(nmFrom(nmFrom(A, 180, 3), 90, 0.5));
    expect(said(nav)).toBe('');
  });
  it('taken up again after the page closed, a boat that was on its route is still warned', () => {
    const { nav, fix } = setup();
    nav.start(POINTS);
    fix(off(0));
    vi.advanceTimersByTime(120_000);
    fix(off(0.05));
    const left = loadSession(Date.now())!;
    const again = setup();
    again.nav.start(left.points, left.plan, left.onRoute);
    again.fix(off(0.5));
    expect(said(again.nav)).toMatch(/^Écart de route de 0,50 NM/);
  });
});

describe('Navigator on a route that rounds the coast', () => {
  // The user placed two points; three turns were added between them
  const T1 = { ...nmFrom(A, 90, 2), turn: true };
  const T2 = { ...nmFrom(T1, 0, 2), turn: true };
  const T3 = { ...nmFrom(T2, 0, 2), turn: true };
  const END = nmFrom(T3, 270, 2);
  const ROUTE = [A, T1, T2, T3, END];
  const text = (nav: Navigator, id: string) => nav.el.querySelector(`[data-testid="${id}"]`)!.textContent!;

  it('counts the user’s waypoints and names the turns apart', () => {
    const { nav, fix } = setup();
    nav.start(ROUTE);
    fix(nmFrom(A, 90, 1));
    expect(text(nav, 'nav-wp')).toBe('Vers l’arrivée');
    expect(text(nav, 'nav-turn')).toBe('D’abord un virage, puis 2 autres');
    fix(nmFrom(T3, 270, 1));
    expect(text(nav, 'nav-wp')).toBe('Vers l’arrivée');
  });

  it('a boat sailing it: bearing, distance and cross-track to the next turn, time and distance to the waypoint along the way', () => {
    vi.setSystemTime(new Date('2026-12-22T10:00:00Z'));
    const { nav, live, fix } = setup();
    nav.start(ROUTE);
    const sail = (p: { lat: number; lon: number }, cogDeg: number) => {
      live.state = { ...live.state, motion: { sogKt: 6, cogDeg, moving: true, source: 'device' } };
      fix(p);
    };
    // 1 NM out, 0.1 NM north of the eastbound leg: to port
    sail(nmFrom(nmFrom(A, 90, 1), 0, 0.1), 90);
    expect(text(nav, 'nav-bearing')).toBe('096°');
    expect(text(nav, 'nav-dist')).toMatch(/^1,0[01] NM$/);
    expect(text(nav, 'nav-xte')).toBe('0,10 NM à bâbord');
    // 1 + 2 + 2 + 2 = 7 NM by the turns, not the straight line
    expect(text(nav, 'nav-to-end')).toMatch(/7,0\d NM/);
    sail(T1, 0);
    expect(text(nav, 'nav-turn')).toBe('D’abord un virage, puis un autre');
    expect(text(nav, 'nav-bearing')).toBe('000°');
    expect(text(nav, 'nav-alerts')).toMatch(/Virage passé : cap au 000°/);
    sail(T2, 0);
    sail(T3, 270);
    expect(text(nav, 'nav-turn')).toBe('');
    sail(END, 270);
    expect(text(nav, 'nav-wp')).toBe('Arrivée');
    expect(text(nav, 'nav-alerts')).toMatch(/^Vous êtes à l’arrivée/);
  });

  it('« Suivant » steps through the turns: it never aims across the land they avoid', () => {
    const { nav, fix, priv } = setup();
    nav.start(ROUTE);
    fix(nmFrom(A, 90, 0.5));
    priv.manual(1);
    expect(priv.next).toBe(2);
    expect(text(nav, 'nav-wp')).toBe('Vers l’arrivée');
  });
});

describe('Navigator when the GPS falls silent', () => {
  const text = (nav: Navigator, id: string) => nav.el.querySelector(`[data-testid="${id}"]`)!.textContent!;
  it('stops showing old figures as live ones, puts the warning first, and recovers at once', () => {
    vi.setSystemTime(new Date('2026-12-22T10:00:00Z'));
    const { nav, live, fix } = setup();
    nav.start(POINTS);
    live.state = { ...live.state, motion: { sogKt: 6, cogDeg: 0, moving: true, source: 'device' } };
    fix(nmFrom(A, 0, 1));
    expect(text(nav, 'nav-dist')).toMatch(/NM/);
    vi.advanceTimersByTime(20_000);
    for (const id of ['nav-bearing', 'nav-dist', 'nav-sog', 'nav-cog', 'nav-vmg', 'nav-eta-wp', 'nav-eta-end']) expect(text(nav, id), id).toBe('—');
    expect(text(nav, 'nav-xte')).toMatch(/^GPS muet depuis (19|20|21) s/);
    vi.advanceTimersByTime(60_000);
    expect(nav.el.querySelector('.nav-hud__alert')!.textContent).toMatch(/^Position GPS perdue/);
    fix(nmFrom(A, 0, 1.1));
    expect(text(nav, 'nav-dist')).toMatch(/NM/);
  });
  it('lets « Point 2 atteint » go after half a minute', () => {
    const { nav, fix } = setup();
    nav.start(POINTS);
    fix(P1);
    expect(nav.el.textContent).toContain('Point 2 atteint');
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(10_000);
      fix(nmFrom(P1, 0, 0.05 * (i + 1)));
    }
    expect(nav.el.textContent).not.toContain('Point 2 atteint');
  });
});

describe('Navigator started along the route', () => {
  it('begins at the leg the boat is on', () => {
    const { nav, fix, priv } = setup();
    // North, east, then back south: the boat is halfway down the last leg
    const C = nmFrom(P1, 90, 5);
    nav.start([A, P1, C, nmFrom(C, 180, 6)]);
    fix(nmFrom(nmFrom(C, 180, 3), 90, 0.1));
    expect(priv.next).toBe(3);
  });
  it('begins at the first leg when the boat is far from the route, or as near to it', () => {
    const { nav, fix, priv } = setup();
    nav.start([A, P1, nmFrom(A, 0, 0.05)]); // out and back
    fix(nmFrom(A, 0, 0.5));
    expect(priv.next).toBe(1);
    const far = setup();
    far.nav.start(POINTS);
    far.fix(nmFrom(nmFrom(A, 180, 5), 90, 8));
    expect(far.priv.next).toBe(1);
  });
});

describe('Navigator started on an old position', () => {
  it('waits for a position of now before choosing the leg and showing figures', () => {
    const { nav, live, fix, priv } = setup();
    // Ten minutes ago she was on the last leg; the phone slept since
    live.state = { ...live.state, status: 'active', fix: { ...nmFrom(P2, 0, 1), accuracy: 5, t: Date.now() - 600_000 } as never };
    nav.start(POINTS);
    expect(priv.next).toBe(1);
    expect(nav.el.querySelector('[data-testid="nav-dist"]')!.textContent).toBe('—');
    fix(nmFrom(A, 0, 0.5));
    expect(priv.next).toBe(1);
    expect(nav.el.querySelector('[data-testid="nav-dist"]')!.textContent).not.toBe('—');
  });
});

describe('Navigator and the route it follows', () => {
  const stopOf = (nav: Navigator) => nav.el.querySelector<HTMLButtonElement>('[data-testid="nav-stop"]')!;
  const down = (b: HTMLElement) => b.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true }));
  const up = (b: HTMLElement) => b.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));

  it('does not stop on a tap, only on a press of a second', () => {
    const { nav } = setup();
    nav.start(POINTS);
    down(stopOf(nav));
    vi.advanceTimersByTime(200);
    up(stopOf(nav));
    stopOf(nav).dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
    expect(nav.active).toBe(true);
    down(stopOf(nav));
    vi.advanceTimersByTime(1100);
    expect(nav.active).toBe(false);
  });

  it('keeps the route on the device while it is followed, and gives it back when stopped', () => {
    const { nav } = setup();
    const plan = { etasMs: [0, 1, 2, 3], trip: null };
    const onStop = vi.fn();
    nav.onStop = onStop;
    nav.start(POINTS, plan);
    expect(loadSession(Date.now())).toEqual({ points: POINTS, plan });
    nav.stop();
    expect(onStop).toHaveBeenCalledWith({ points: POINTS, plan });
    expect(loadSession(Date.now())).toBeNull();
  });

  it('has nothing left to give back once arrived', () => {
    const { nav, fix } = setup();
    const onStop = vi.fn();
    nav.onStop = onStop;
    nav.start([A, P1]);
    fix(P1);
    expect(loadSession(Date.now())).toBeNull();
    nav.stop();
    expect(onStop).not.toHaveBeenCalled();
  });
});

describe('Navigator: one arrival hour', () => {
  const text = (nav: Navigator, id: string) => nav.el.querySelector(`[data-testid="${id}"]`)!.textContent!.replace(/[\u00a0\u202f]/g, ' ');
  const hm = (iso: string) => new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(Date.parse(iso));
  const T0 = Date.parse('2026-12-22T10:00:00Z');
  const H = 3_600_000;
  // The plan is slow on the last leg: 1 h, 1 h, 4 h
  const plan = { etasMs: [T0, T0 + H, T0 + 2 * H, T0 + 6 * H], trip: null };
  const sail = (s: ReturnType<typeof setup>, p: { lat: number; lon: number }, sogKt: number) => {
    s.live.state = { ...s.live.state, motion: { sogKt, cogDeg: 0, moving: true, source: 'device' } };
    s.fix(p);
  };

  it('is that of the plan, shifted by the delay, whatever the speed of the moment', () => {
    vi.setSystemTime(T0 + 0.75 * H);
    const s = setup();
    s.nav.start(POINTS, plan);
    sail(s, nmFrom(A, 0, 1), 6);
    expect(text(s.nav, 'nav-eta-end')).toBe(hm('2026-12-22T16:15:00Z'));
    expect(text(s.nav, 'nav-eta-wp')).toBe(hm('2026-12-22T11:15:00Z'));
    expect(text(s.nav, 'nav-eta-from')).toBe(`D’après le plan (${hm('2026-12-22T16:00:00Z')}), avec 15 min de retard.`);
    sail(s, nmFrom(A, 0, 1), 1);
    expect(text(s.nav, 'nav-eta-end')).toBe(hm('2026-12-22T16:15:00Z'));
    expect(s.nav.el.textContent).not.toContain('Aux polaires');
    // The line of the next event says the same hour, from the same source
    expect(s.nav.ahead()!.waypoint!.source.replace(/\u00a0/g, ' ')).toBe(`d’après le plan (${hm('2026-12-22T16:00:00Z')}), avec 15 min de retard`);
    expect(Math.round((s.nav.ahead()!.waypoint!.etaMs - T0) / 60_000)).toBe(75);
  });

  it('shows one hour only on the way to the last point', () => {
    vi.setSystemTime(T0);
    const s = setup();
    s.nav.start([A, P1], { etasMs: [T0, T0 + H], trip: null });
    sail(s, nmFrom(A, 0, 0.1), 6);
    expect(s.nav.el.querySelector<HTMLElement>('[data-testid="nav-eta-wp"]')!.closest<HTMLElement>('.nav-hud__tile')!.hidden).toBe(true);
    s.fix(P1);
    expect(text(s.nav, 'nav-eta-end')).toBe('—');
  });

  it('without a plan, waits for ten minutes of progress, then uses it', () => {
    vi.setSystemTime(T0);
    const s = setup();
    s.nav.start(POINTS);
    // 4 kn made good, whatever the 8 knots shown
    for (let m = 0; m <= 9; m++) {
      sail(s, nmFrom(A, 0, (4 * m) / 60), 8);
      if (m < 9) vi.advanceTimersByTime(60_000);
    }
    expect(text(s.nav, 'nav-eta-end')).toBe('—');
    expect(text(s.nav, 'nav-eta-from')).toBe('Sans plan : heure connue après 10 min de route.');
    for (let m = 10; m <= 15; m++) {
      vi.advanceTimersByTime(60_000);
      sail(s, nmFrom(A, 0, (4 * m) / 60), 8);
    }
    // 1 NM done at 10:15, 5 left at 4 kn: 11:30
    expect(text(s.nav, 'nav-eta-end')).toBe(hm('2026-12-22T11:30:00Z'));
  });
});

describe('Navigator on a map whose tiles do not come', () => {
  const onMap = (nav: Navigator, map: unknown) => Object.assign((nav as unknown as { ctx: object }).ctx, { map: { getBearing: () => 0, easeTo: vi.fn(), ...(map as object) }, store: new Store(DEFAULT_STATE) });
  it('draws the route at once: a style still waiting for its tiles takes layers', () => {
    const { nav } = setup();
    const added: string[] = [];
    const map = {
      // What MapLibre answers as long as one tile of the basemap is awaited
      isStyleLoaded: () => false,
      getSource: () => undefined,
      getLayer: () => undefined,
      addSource: vi.fn(),
      addLayer: (l: { id: string }) => added.push(l.id),
      on: vi.fn(),
      off: vi.fn()
    };
    onMap(nav, map);
    nav.start(POINTS);
    expect(added).toHaveLength(3);
    nav.stop();
  });

  it('waits for the next style when there is none', () => {
    const { nav } = setup();
    const on = vi.fn();
    onMap(nav, { isStyleLoaded: () => false, getSource: () => undefined, getLayer: () => undefined, addSource: () => { throw new Error('Style is not done loading.'); }, on, off: vi.fn() });
    expect(() => nav.start(POINTS)).not.toThrow();
    expect(on).toHaveBeenCalledWith('style.load', expect.any(Function));
  });
});

describe('Navigator at a glance', () => {
  const T0 = Date.UTC(2026, 11, 23, 9);
  const text = (nav: Navigator, id: string) => nav.el.querySelector(`[data-testid="${id}"]`)!.textContent!.replace(/[\u00a0\u202f]/g, ' ');
  const forecast = (wind: number, gust: number, more: object = {}) => ({ stale: false, fetchedAt: T0, ...more, data: { timezone: 'Europe/Paris', hourly: { time: Array.from({ length: 24 }, (_, i) => T0 / 1000 + i * 3600), wind_speed_10m: Array(24).fill(wind), wind_gusts_10m: Array(24).fill(gust), wind_direction_10m: Array(24).fill(270) } } });
  const trip = (names: (string | undefined)[], points = POINTS) => ({ etasMs: null, trip: { points: points.map((p, i) => ({ lat: p.lat, lon: p.lon, ...(names[i] ? { name: names[i] } : {}) })), departure: null, mode: 'boat', speed: 10 } });

  it('shows the speed, and the wind and gusts forecast for now with their hour', async () => {
    vi.setSystemTime(T0);
    const { nav, live, fix, client } = setup();
    client.get.mockResolvedValue(forecast(6, 8) as never);
    nav.start(POINTS);
    live.state = { ...live.state, motion: { sogKt: 5.6, cogDeg: 0, moving: true, source: 'device' } };
    fix(nmFrom(A, 0, 1));
    expect(text(nav, 'nav-glance')).toContain('—');
    await vi.advanceTimersByTimeAsync(10);
    fix(nmFrom(A, 0, 1));
    expect(text(nav, 'nav-glance-sog')).toBe('5,6 nd');
    expect(text(nav, 'nav-glance-wind')).toBe('12 nd raf. 16');
    expect(text(nav, 'nav-glance-when')).toBe('Vent prévu 10:00');
    // The hours go by without a network
    client.get.mockRejectedValue(new Error('offline'));
    vi.setSystemTime(T0 + 3 * 3_600_000);
    fix(nmFrom(A, 0, 1));
    await vi.advanceTimersByTimeAsync(10);
    expect(text(nav, 'nav-glance-when')).toBe('Vent prévu 13:00, non actualisé');
  });

  it('says when that wind is kept from before', async () => {
    vi.setSystemTime(T0);
    const { nav, fix, client } = setup();
    client.get.mockResolvedValue(forecast(6, 8, { stale: true }) as never);
    nav.start(POINTS);
    fix(A);
    await vi.advanceTimersByTimeAsync(10);
    expect(text(nav, 'nav-glance-when')).toBe('Vent prévu 10:00, hors ligne');
  });

  it('names the next point, with what follows under it', () => {
    const { nav, fix, priv } = setup();
    nav.start(POINTS, trip(['Camaret-sur-Mer', undefined, 'Île de Sein', 'Audierne']));
    fix(nmFrom(A, 0, 1));
    expect(text(nav, 'nav-wp')).toBe('Vers le point 2');
    expect(text(nav, 'nav-turn')).toBe('Ensuite, encore 2 points');
    fix(P1);
    expect(nav.el.textContent).toContain('vers Île de Sein.');
    expect(text(nav, 'nav-wp')).toBe('Île de Sein');
    expect(text(nav, 'nav-turn')).toBe('Ensuite, l’arrivée');
    priv.manual(1);
    expect(text(nav, 'nav-wp')).toBe('Audierne');
  });

  it('shows where a pin is near, and keeps its number in the sentences', () => {
    const { nav, fix } = setup();
    nav.start(POINTS, trip([undefined, 'Près de Kerleo', 'Près du Palais', undefined]));
    fix(nmFrom(A, 0, 1));
    expect(text(nav, 'nav-wp')).toBe('Près de Kerleo');
    expect(text(nav, 'nav-turn')).toBe('Ensuite, encore 2 points');
    fix(P1);
    expect(text(nav, 'nav-alerts')).toMatch(/^Point 2 atteint\. Cap au \d{3}° vers le point 3\.$/);
  });

  it('names a point behind turns, and none when the plan does not match the points', () => {
    const turn = { ...nmFrom(A, 90, 2), turn: true };
    const { nav, fix } = setup();
    nav.start([A, turn, P2], trip(['Camaret-sur-Mer', 'Audierne'], [A, P2]));
    fix(nmFrom(A, 90, 1));
    expect(text(nav, 'nav-wp')).toBe('Audierne');
    expect(text(nav, 'nav-turn')).toBe('D’abord un virage');
    nav.start(POINTS, trip(['Camaret-sur-Mer', 'Audierne'], [A, P2]));
    fix(nmFrom(A, 0, 1));
    expect(text(nav, 'nav-wp')).toBe('Vers le point 2');
  });
});

describe('Navigator and its wind alert', () => {
  const T0 = Date.UTC(2026, 11, 23, 9);
  const q = <E extends HTMLElement>(nav: Navigator, s: string) => nav.el.querySelector<E>(s)!;
  const said = (nav: Navigator, s: string) => q(nav, s).textContent!.replace(/[\u00a0\u202f]/g, ' ');
  async function blowing(windKn: number, gustKn: number) {
    vi.setSystemTime(T0);
    const s = setup();
    s.client.get.mockResolvedValue({ stale: false, fetchedAt: T0, data: { timezone: 'Europe/Paris', hourly: { time: [T0 / 1000, T0 / 1000 + 3600], wind_speed_10m: [windKn / 1.943844, windKn / 1.943844], wind_gusts_10m: [gustKn / 1.943844, gustKn / 1.943844], wind_direction_10m: [270, 270] } } } as never);
    s.nav.start(POINTS);
    s.fix(nmFrom(A, 0, 1));
    await vi.advanceTimersByTimeAsync(10);
    return s;
  }
  const alerts = (nav: Navigator) => said(nav, '[data-testid="nav-alerts"]');
  const SWITCH = '[data-testid="nav-wind-alert"] input[role="switch"]';

  const fold = (nav: Navigator) => q<HTMLDetailsElement>(nav, '[data-testid="nav-settings"]');

  it('is on without a word: its switch, its limits and where they come from are with the other settings, folded at the end', async () => {
    const { nav } = await blowing(12, 16);
    expect(nav.el.querySelectorAll('details.advanced')).toHaveLength(1);
    expect(fold(nav).open).toBe(false);
    expect(fold(nav).querySelector('details')).toBeNull();
    expect(q(nav, '.nav-hud__body').lastElementChild).toBe(fold(nav));
    expect(q(nav, '[data-testid="nav-wind-alert"]').closest('details')).toBe(fold(nav));
    expect(said(nav, '[data-testid="nav-settings"] > summary')).toBe('Réglages avancés');
    for (const input of nav.el.querySelectorAll('.nav-hud__body input')) if (!input.closest('.turn-back')) expect(input.closest('details')).toBe(fold(nav));
    // 10 and 13 m/s, not chosen
    expect(said(nav, '[data-testid="nav-wind-alert"] label')).toBe('Alerte vent : active à 19 nd, rafales 25 nd');
    expect(said(nav, '[data-testid="nav-wind-from"]')).toContain('limites par défaut');
    expect(q<HTMLInputElement>(nav, SWITCH).checked).toBe(true);
    expect(alerts(nav)).toBe('');
  });

  it('warns with the limit that is crossed, and stops when switched off', async () => {
    const { nav } = await blowing(15, 27);
    expect(alerts(nav)).toBe('Rafales de 27 nd prévues vers 10:00, limite 25 nd.Régler l’alerte');
    // Said once
    expect(said(nav, '[data-testid="nav-next-event"] .next-event__line')).not.toMatch(/Rafales/);
    const box = q<HTMLInputElement>(nav, SWITCH);
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(alerts(nav)).toBe('');
    expect(said(nav, '[data-testid="nav-wind-alert"] label')).toBe('Alerte vent : coupée');
    // Off, the silence would read as « no wind »
    expect(said(nav, '[data-testid="nav-wind"]')).toContain('alerte vent coupée');
  });

  it('leads from the message to its setting, from the reduced panel too', async () => {
    const { nav } = await blowing(15, 27);
    document.body.append(nav.el);
    if (!nav.el.classList.contains('is-collapsed')) nav.toggleLarge();
    q<HTMLButtonElement>(nav, '[data-testid="nav-alerts"] button').click();
    expect(nav.el.classList.contains('is-collapsed')).toBe(false);
    expect(fold(nav).open).toBe(true);
    expect(document.activeElement).toBe(q(nav, SWITCH));
    nav.el.remove();
  });

  it('counts on the closed fold what is not by default, and puts it back', async () => {
    localStorage.setItem('kornog.nav.v1', JSON.stringify({ xteNm: 0.5, sound: false, windAlert: false, night: true }));
    const { nav } = await blowing(15, 27);
    expect(said(nav, '[data-testid="nav-settings"] > summary')).toBe('Réglages avancés · 3 modifiés');
    q<HTMLButtonElement>(nav, '.advanced__reset').click();
    expect(said(nav, '[data-testid="nav-settings"] > summary')).toBe('Réglages avancés');
    expect(JSON.parse(localStorage.getItem('kornog.nav.v1')!)).toMatchObject({ xteNm: 0.2, sound: true, windAlert: true, night: true });
    expect(fold(nav).querySelector<HTMLInputElement>('.nav-hud__field input[step="0.05"]')!.value).toBe('0.2');
    expect(alerts(nav)).toContain('27 nd');
  });

  it('keeps the threshold chosen before, and calls it that, not limits of the day', async () => {
    localStorage.setItem('kornog.nav.v1', JSON.stringify({ windKn: 28 }));
    const { nav } = await blowing(15, 29);
    expect(alerts(nav)).toContain('Rafales de 29 nd prévues vers 10:00, limite 28 nd.');
    const row = said(nav, '[data-testid="nav-wind-alert"]');
    expect(row).toContain('Le seuil choisi ici');
    expect(row).not.toContain('cette sortie');
  });

  it('takes other limits for this outing, in the line of what comes next too', async () => {
    const { nav } = await blowing(15, 21);
    expect(alerts(nav)).toBe('');
    const [own, apart] = nav.el.querySelectorAll<HTMLInputElement>('[data-testid="nav-wind-alert"] input[type="radio"]');
    expect(own.checked).toBe(true);
    apart.checked = true;
    apart.dispatchEvent(new Event('change'));
    const [wind, gust] = nav.el.querySelectorAll<HTMLInputElement>('[data-testid="nav-wind-alert"] input[type="number"]');
    expect([wind.value, gust.value]).toEqual(['19', '25']);
    gust.value = '18';
    gust.dispatchEvent(new Event('change'));
    expect(alerts(nav)).toContain('Rafales de 21 nd prévues vers 10:00, limite 18 nd.');
    expect(said(nav, '[data-testid="nav-wind-from"]')).toContain('cette sortie');
    expect(said(nav, '[data-testid="nav-next-event"]')).toContain('votre limite de 18 nd');
    // A figure that is not one changes nothing
    gust.value = '900';
    gust.dispatchEvent(new Event('change'));
    expect(gust.value).toBe('18');
    own.checked = true;
    own.dispatchEvent(new Event('change'));
    expect(alerts(nav)).toBe('');
  });
});
