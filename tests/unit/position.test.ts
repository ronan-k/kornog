import { describe, expect, it, vi } from 'vitest';
import { KN_PER_MS } from '../../src/data/units';
import { bearing as initialBearing, haversine } from '../../src/tools/geo';
import { createLiveControls, errorMessage, freeOffset, LivePosition, motionFromFix, type Fix } from '../../src/tools/position';

const fix = (lat: number, lon: number, t: number, extra: Partial<Fix> = {}): Fix => ({ lat, lon, t, accuracy: 8, speed: null, heading: null, ...extra });

describe('great-circle helpers', () => {
  it('one minute of latitude is one nautical mile (1852 m)', () => {
    expect(haversine({ lat: 48, lon: -4 }, { lat: 48 + 1 / 60, lon: -4 }) * 1000).toBeCloseTo(1852, -1);
  });
  it('bearings: north, east, south, west', () => {
    const o = { lat: 48, lon: -4 };
    expect(initialBearing(o, { lat: 49, lon: -4 })).toBeCloseTo(0, 3);
    expect(initialBearing(o, { lat: 48, lon: -3 })).toBeCloseTo(90, 0);
    expect(initialBearing(o, { lat: 47, lon: -4 })).toBeCloseTo(180, 3);
    expect(initialBearing(o, { lat: 48, lon: -5 })).toBeCloseTo(270, 0);
  });
});

describe('motionFromFix', () => {
  it('prefers the speed and heading the device reports', () => {
    const m = motionFromFix(fix(48, -4, 10_000, { speed: 3.0864, heading: 123 }), fix(47.9, -4, 0));
    expect(m.sogKt).toBeCloseTo(3.0864 * KN_PER_MS, 6);
    expect(m.sogKt).toBeCloseTo(6, 1); // 3.0864 m/s is 6 kt
    expect(m.cogDeg).toBe(123);
    expect(m.source).toBe('device');
  });
  it('computes SOG and COG from two fixes when the device gives none: 1 NM north in 10 min is 6 kt, 000°', () => {
    const a = fix(48, -4, 0);
    const b = fix(48 + 1 / 60, -4, 600_000);
    const m = motionFromFix(b, a);
    expect(m.sogKt).toBeCloseTo(6, 1);
    expect(m.cogDeg).toBeCloseTo(0, 1);
    expect(m.source).toBe('computed');
  });
  it('computes an easterly course', () => {
    const a = fix(48, -4, 0);
    const b = fix(48, -3.99, 120_000);
    expect(motionFromFix(b, a).cogDeg).toBeCloseTo(90, 0);
  });
  it('has no course when almost stopped (GPS jitter), but keeps a speed', () => {
    const m = motionFromFix(fix(48, -4, 5000, { speed: 0.1 }), null);
    expect(m.sogKt).toBeCloseTo(0.1 * KN_PER_MS, 6);
    expect(m.cogDeg).toBeNull();
    expect(m.moving).toBe(false);
  });
  it('ignores the device heading when the device reports it as NaN or negative', () => {
    expect(motionFromFix(fix(48, -4, 1000, { speed: 3, heading: Number.NaN }), null).cogDeg).toBeNull();
    expect(motionFromFix(fix(48, -4, 1000, { speed: 3, heading: -1 }), null).cogDeg).toBeNull();
  });
  it('gives nothing from a single fix with no device values', () => {
    const m = motionFromFix(fix(48, -4, 0), null);
    expect(m.sogKt).toBeNull();
    expect(m.cogDeg).toBeNull();
  });
  it('does not divide by zero when two fixes share a timestamp', () => {
    expect(motionFromFix(fix(48, -4, 5), fix(48.001, -4, 5)).sogKt).toBeNull();
  });
  it('normalises a heading of 360 to 0', () => {
    expect(motionFromFix(fix(48, -4, 0, { speed: 3, heading: 360 }), null).cogDeg).toBe(0);
  });
});

describe('errorMessage', () => {
  it('words each GeolocationPositionError in French with what to do', () => {
    expect(errorMessage(1)).toMatch(/refusé/);
    expect(errorMessage(1)).toMatch(/réglages/i);
    expect(errorMessage(2)).toMatch(/indisponible/);
    expect(errorMessage(3)).toMatch(/trop long|délai/i);
    expect(errorMessage(99)).toMatch(/position/);
  });
});

describe('LivePosition recovery', () => {
  type Ok = (p: unknown) => void;
  type Ko = (e: unknown) => void;
  function setup() {
    const watches: { ok: Ok; ko: Ko; opts: PositionOptions }[] = [];
    const clearWatch = vi.fn();
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { watchPosition: vi.fn((ok: Ok, ko: Ko, opts: PositionOptions) => watches.push({ ok, ko, opts })), clearWatch }
    });
    const live = new LivePosition({ announce: vi.fn(), settings: { reducedMotion: () => true } } as never, null);
    return { live, watches, clearWatch };
  }
  const coords = { latitude: 48.38, longitude: -4.49, accuracy: 900, speed: null, heading: null };

  it('« Ma position » pressed again after a timeout really asks again', () => {
    const { live, watches, clearWatch } = setup();
    live.start();
    watches[0].ko({ code: 3 });
    watches[1].ko({ code: 3 });
    expect(live.state.status).toBe('error');
    live.start();
    expect(watches).toHaveLength(3);
    expect(clearWatch).toHaveBeenCalled();
    expect(live.state.status).toBe('locating');
  });

  it('falls back to the network position when the GPS gives nothing', () => {
    const { live, watches } = setup();
    live.start();
    expect(watches[0].opts.enableHighAccuracy).toBe(true);
    watches[0].ko({ code: 2 });
    expect(watches).toHaveLength(2);
    expect(watches[1].opts.enableHighAccuracy).toBe(false);
    expect(live.state.status).toBe('locating');
    watches[1].ok({ coords, timestamp: 1 });
    expect(live.state.status).toBe('active');
    expect(live.state.fix?.lat).toBe(48.38);
  });

  it('with an anchor down, only the user can stop the position or let the screen sleep', async () => {
    const { live, watches } = setup();
    const release = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => ({ addEventListener: () => undefined, release }) } });
    live.start();
    watches[0].ok({ coords, timestamp: 1 });
    await live.setWakeLock(true);
    live.setAnchored(true);
    // The end of a navigation or of a race asks for both
    await live.setWakeLock(false);
    live.stop();
    expect(live.state.status).toBe('active');
    expect(live.state.wakeLock).toBe(true);
    live.stop(true);
    expect(live.state.status).toBe('off');
    expect(release).toHaveBeenCalled();
  });

  it('does not claim the screen is kept on once the system released it', async () => {
    const { live } = setup();
    let released = () => {};
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => ({ addEventListener: (_: string, l: () => void) => (released = l), release: async () => undefined }) } });
    live.start();
    await live.setWakeLock(true);
    released();
    expect(live.state.wakeLock).toBe(false);
  });

  it('a refusal is not retried behind the user’s back', () => {
    const { live, watches } = setup();
    live.start();
    watches[0].ko({ code: 1 });
    expect(watches).toHaveLength(1);
    expect(live.state.status).toBe('error');
  });
});

describe('LivePosition at rest', () => {
  it('asks again when the phone falls silent because the boat does not move', () => {
    vi.useFakeTimers();
    try {
      let give: PositionCallback = () => undefined;
      const answer = (t: number) => ({ timestamp: t, coords: { latitude: 47.5, longitude: -3, accuracy: 5, speed: 0, heading: null } }) as unknown as GeolocationPosition;
      const getCurrentPosition = vi.fn();
      vi.stubGlobal('navigator', { geolocation: { watchPosition: (ok: PositionCallback) => ((give = ok), 1), clearWatch: vi.fn(), getCurrentPosition } });
      const live = new LivePosition({ announce: vi.fn(), settings: { reducedMotion: () => true } } as never, null);
      live.start();
      give(answer(Date.now()));
      vi.advanceTimersByTime(6000);
      expect(getCurrentPosition).not.toHaveBeenCalled();
      vi.advanceTimersByTime(6000);
      // One question at a time, and never an old answer kept by the phone
      expect(getCurrentPosition).toHaveBeenCalledTimes(1);
      expect(getCurrentPosition.mock.calls[0][2]).toMatchObject({ enableHighAccuracy: true, maximumAge: 0 });
      vi.advanceTimersByTime(1000);
      expect(getCurrentPosition).toHaveBeenCalledTimes(1);
      const now = Date.now();
      getCurrentPosition.mock.calls[0][0](answer(now));
      expect(live.state.fix?.t).toBe(now);
      // An answer older than the position held changes nothing
      vi.advanceTimersByTime(12_000);
      getCurrentPosition.mock.calls[1][0](answer(now - 5000));
      expect(live.state.fix?.t).toBe(now);
      // A question that never gets an answer does not block the next one
      vi.advanceTimersByTime(30_000);
      expect(getCurrentPosition.mock.calls.length).toBeGreaterThan(3);
      live.stop();
      const asked = getCurrentPosition.mock.calls.length;
      vi.advanceTimersByTime(60_000);
      expect(getCurrentPosition).toHaveBeenCalledTimes(asked);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe('position controls', () => {
  const setup = () => {
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { watchPosition: vi.fn(() => 1), clearWatch: vi.fn() } });
    const live = new LivePosition({ announce: vi.fn(), settings: { reducedMotion: () => true } } as never, null);
    const c = createLiveControls({} as never, live);
    document.body.replaceChildren(c.button, c.readout);
    return { live, readout: c.readout, find: (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)! };
  };

  it('offers the anchor tool by name, next to the position', () => {
    const { live, find } = setup();
    live.openAnchor = vi.fn();
    expect(find('Suivre ma position')).not.toBeNull();
    find('Mouillage : chaîne et alarme').click();
    expect(live.openAnchor).toHaveBeenCalled();
  });

  it('the toolbar button never stops an anchor watch', () => {
    const { live, find } = setup();
    find('Suivre ma position').click();
    expect(live.state.status).toBe('locating');
    live.setAnchored(true);
    find('Suivre ma position').click();
    expect(live.state.status).toBe('locating');
  });

  it('stays on screen with an anchor down even when the position is off', () => {
    const { live, readout } = setup();
    expect(readout.hidden).toBe(true);
    live.setAnchored(true);
    expect(readout.hidden).toBe(false);
    live.setAnchored(false);
    expect(readout.hidden).toBe(true);
  });

  it('folds to one line and unfolds', () => {
    const { live, readout } = setup();
    live.start();
    const toggle = readout.querySelector<HTMLButtonElement>('[data-testid="live-toggle"]')!;
    const open = toggle.getAttribute('aria-expanded') === 'true';
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe(String(!open));
    expect(readout.classList.contains('is-collapsed')).toBe(open);
  });
});

describe('freeOffset', () => {
  const view = { left: 0, right: 390, top: 0, bottom: 800 };
  it('moves the boat to the middle of what the panels leave free', () => {
    expect(freeOffset(view, [])).toBe(0);
    // A bottom panel from 400 down: the free part is 0-400, its middle 200 px above the centre
    expect(freeOffset(view, [{ left: 0, right: 390, top: 400, bottom: 800 }])).toBe(-200);
    // A panel on top pushes it down
    expect(freeOffset(view, [{ left: 0, right: 390, top: 0, bottom: 200 }])).toBe(100);
  });
  it('ignores a panel beside the centre and one that is not shown', () => {
    expect(freeOffset(view, [{ left: 0, right: 150, top: 300, bottom: 800 }, { left: 0, right: 0, top: 0, bottom: 0 }])).toBe(0);
  });

  /** Safari on iPhone, seen with a phone that does not move: one position when the watch opens, a second old, then nothing but a timeout, and no answer to a question. */
  function safari(gps: () => boolean, onWatch?: (ko: PositionErrorCallback) => void) {
    const opened: number[] = [];
    let id = 0;
    let failing = false;
    const answer = () => ({ timestamp: Date.now() - 1000, coords: { latitude: 47.5, longitude: -3, accuracy: 5, speed: 0, heading: null } }) as unknown as GeolocationPosition;
    const watchPosition = (ok: PositionCallback, ko: PositionErrorCallback, o: PositionOptions) => {
      opened.push(Date.now());
      const mine = ++id;
      onWatch?.(ko);
      // Opened while the phone is still telling that a question failed: Safari gives this watch nothing
      const ignored = failing;
      setTimeout(() => gps() && !ignored && mine === id && ok(answer()), 300);
      setTimeout(() => mine === id && ko({ code: 3 } as GeolocationPositionError), o.timeout);
      return mine;
    };
    const getCurrentPosition = vi.fn((_ok: PositionCallback, ko: PositionErrorCallback, o: PositionOptions) => void setTimeout(() => {
      failing = true;
      ko({ code: 3 } as GeolocationPositionError);
      failing = false;
    }, o.timeout));
    vi.stubGlobal('navigator', { geolocation: { watchPosition, clearWatch: vi.fn(), getCurrentPosition } });
    const live = new LivePosition({ announce: vi.fn(), settings: { reducedMotion: () => true } } as never, null);
    live.start();
    return { live, opened };
  }

  it('a phone that answers no question while it watches: the watch is opened again, and the position stays recent', () => {
    vi.useFakeTimers();
    try {
      const { live } = safari(() => true);
      vi.advanceTimersByTime(25_000);
      let oldest = 0;
      const errors: (string | null)[] = [];
      live.subscribe((s) => void errors.push(s.error));
      for (let k = 0; k < 600; k++) {
        vi.advanceTimersByTime(1000);
        oldest = Math.max(oldest, Date.now() - live.state.fix!.t);
      }
      // A boat at rest is not a lost GPS
      expect(errors.filter(Boolean)).toEqual([]);
      // « Mouiller ici » asks for a position under 15 s
      expect(oldest).toBeLessThan(15_000);
      live.stop();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('a GPS really lost is not asked so often that the phone never has the time to say so', () => {
    vi.useFakeTimers();
    try {
      let on = true;
      const { live, opened } = safari(() => on);
      vi.advanceTimersByTime(60_000);
      on = false;
      const from = Date.now();
      vi.advanceTimersByTime(300_000);
      const after = opened.filter((t) => t > from);
      expect(after.length).toBeGreaterThan(2);
      for (let k = 1; k < after.length; k++) expect(after[k] - after[k - 1]).toBeGreaterThan(20_000);
      expect(Date.now() - live.state.fix!.t).toBeGreaterThan(280_000);
      expect(live.state.error).toBeTruthy();
      live.stop();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('one « unavailable » just after a good position says nothing; a lasting one does', () => {
    vi.useFakeTimers();
    try {
      let on = true;
      let fail: PositionErrorCallback = () => undefined;
      const { live } = safari(() => on, (ko) => (fail = ko));
      vi.advanceTimersByTime(60_000);
      fail({ code: 2 } as GeolocationPositionError);
      expect(live.state.error).toBeNull();
      on = false;
      vi.advanceTimersByTime(45_000);
      fail({ code: 2 } as GeolocationPositionError);
      expect(live.state.error).toBeTruthy();
      live.stop();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
