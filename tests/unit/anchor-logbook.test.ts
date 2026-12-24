import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { anchorHealth, AnchorWatch, CONFIRM_FIXES, loadAnchor, saveAnchor, SILENCE_MS, STALE_MS } from '../../src/tools/anchor';
import { anchorLine, createAnchorLogControls, interruptionLine } from '../../src/tools/anchor-log-ui';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { gpxFileName, Logbook, MAX_POINTS, segments, toGpx, trackStats } from '../../src/tools/logbook';
import type { Fix, LivePosition, LiveState } from '../../src/tools/position';
import { storedSamples } from '../../src/tools/lived-store';
import { BUILTIN_POLARS } from '../../src/tools/polars';
import { record } from './lived-helpers';
import type { AppContext } from '../../src/app';

const T0 = Date.UTC(2026, 11, 22, 20, 0);
const HOME = { lat: 47.65, lon: -3.2 };
const fixAt = (bearingDeg: number, m: number, t: number, accuracy = 5): Fix => ({ ...destination(HOME, bearingDeg, m / 1000), t, accuracy, speed: null, heading: null });

class MemStore {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
}

describe('AnchorWatch', () => {
  const anchor = { ...HOME, radiusM: 50, setAt: T0 };

  it('holds inside the circle', () => {
    const w = new AnchorWatch();
    w.set(anchor);
    const s = w.update(fixAt(90, 30, T0 + 1000), T0 + 1000);
    expect(s.status).toBe('holding');
    expect(s.alarm).toBe(false);
    expect(s.distM).toBeCloseTo(30, 0);
  });

  it('confirms dragging only after consecutive fixes outside, then sounds', () => {
    const w = new AnchorWatch();
    w.set(anchor);
    expect(w.update(fixAt(90, 80, T0 + 1000), T0 + 1000).status).toBe('outside');
    expect(w.state.alarm).toBe(false);
    for (let i = 1; i < CONFIRM_FIXES; i++) w.update(fixAt(90, 85, T0 + 2000 + i), T0 + 2000 + i);
    expect(w.state.status).toBe('dragging');
    expect(w.state.alarm).toBe(true);
  });

  it('a single jump outside then back in is not an alarm', () => {
    const w = new AnchorWatch();
    w.set(anchor);
    w.update(fixAt(0, 120, T0 + 1000), T0 + 1000);
    expect(w.update(fixAt(0, 20, T0 + 2000), T0 + 2000).status).toBe('holding');
  });

  it('silencing stops the sound until the boat is back inside', () => {
    const w = new AnchorWatch();
    w.set(anchor);
    w.update(fixAt(90, 80, T0 + 1000), T0 + 1000);
    w.update(fixAt(90, 80, T0 + 2000), T0 + 2000);
    w.silence(T0 + 2500);
    expect(w.update(fixAt(90, 90, T0 + 3000), T0 + 3000).alarm).toBe(false);
    w.update(fixAt(90, 10, T0 + 4000), T0 + 4000);
    w.update(fixAt(90, 80, T0 + 5000), T0 + 5000);
    expect(w.update(fixAt(90, 80, T0 + 6000), T0 + 6000).alarm).toBe(true);
  });

  it('a silenced cause does not mute another one, and the sound comes back after a while', () => {
    const w = new AnchorWatch();
    w.set(anchor);
    w.update(fixAt(90, 80, T0 + 1000), T0 + 1000);
    w.update(fixAt(90, 80, T0 + 2000), T0 + 2000);
    w.silence(T0 + 2000);
    expect(w.tick(T0 + 3000).alarm).toBe(false);
    // Then the GPS goes quiet: a new cause, the alarm sounds again
    expect(w.tick(T0 + 2000 + STALE_MS + 1).status).toBe('no-signal');
    expect(w.state.alarm).toBe(true);
    // Silenced again, still blind five minutes later: it sounds again
    w.silence(T0 + 2000 + STALE_MS + 1);
    expect(w.tick(T0 + 2000 + STALE_MS + 2).alarm).toBe(false);
    expect(w.tick(T0 + 2000 + STALE_MS + 1 + SILENCE_MS).alarm).toBe(true);
  });

  it('a GPS silent for more than a minute is an alarm; resume gives a fresh minute', () => {
    const w = new AnchorWatch();
    w.set(anchor);
    w.update(fixAt(0, 10, T0 + 1000), T0 + 1000);
    expect(w.tick(T0 + 1000 + STALE_MS - 1).status).toBe('holding');
    expect(w.tick(T0 + 2000 + STALE_MS).status).toBe('no-signal');
    expect(w.state.alarm).toBe(true);
    const later = T0 + 10 * STALE_MS;
    w.resume(later);
    expect(w.tick(later + 1000).status).toBe('holding');
  });

  it('flags a fix too imprecise for the circle', () => {
    const w = new AnchorWatch();
    w.set(anchor);
    expect(w.update(fixAt(0, 10, T0 + 1000, 40), T0 + 1000).imprecise).toBe(true);
  });

  it('is stored and read back, and a cleared or broken entry is no anchor', () => {
    const s = new MemStore();
    saveAnchor(s, anchor);
    expect(loadAnchor(s)).toEqual(anchor);
    saveAnchor(s, null);
    expect(loadAnchor(s)).toBeNull();
    s.setItem('kornog.anchor', '{"lat":300,"lon":0,"radiusM":50,"setAt":1}');
    expect(loadAnchor(s)).toBeNull();
  });

  it('remembers a spell without any position, whoever caused it, until it is acknowledged', () => {
    const w = new AnchorWatch();
    w.set(anchor);
    w.update(fixAt(0, 10, T0 + 1000), T0 + 1000);
    // Screen off for 17 minutes: nothing ran, then the boat is still in its circle
    const back = T0 + 1000 + 17 * 60_000;
    expect(w.update(fixAt(0, 12, back), back).status).toBe('holding');
    expect(w.interruption).toEqual({ fromMs: T0 + 1000, toMs: back });
    w.update(fixAt(0, 12, back + 5000), back + 5000);
    expect(w.interruption).toEqual({ fromMs: T0 + 1000, toMs: back });
    w.acknowledge();
    w.update(fixAt(0, 12, back + 9000), back + 9000);
    expect(w.interruption).toBeNull();
  });

  it('a short silence is not an interruption', () => {
    const w = new AnchorWatch();
    w.set(anchor);
    w.update(fixAt(0, 10, T0 + 1000), T0 + 1000);
    w.update(fixAt(0, 10, T0 + STALE_MS), T0 + STALE_MS);
    expect(w.interruption).toBeNull();
  });

  it('knows after a reload since when nothing was watched', () => {
    const s = new MemStore();
    saveAnchor(s, { ...anchor, seenAt: T0 + 60_000 });
    const w = new AnchorWatch();
    w.set(loadAnchor(s)!);
    const later = T0 + 3_600_000;
    w.resume(later);
    expect(w.interruption).toEqual({ fromMs: T0 + 60_000, toMs: later });
  });

  it('claims to watch only with a recent position, sound and a screen kept on', () => {
    const good = { gps: true, fixAgeMs: 2000, sound: true, screenKept: true, imprecise: false, outside: false };
    expect(anchorHealth(good).level).toBe('watching');
    expect(anchorHealth({ ...good, gps: false })).toMatchObject({ level: 'blind', text: expect.stringMatching(/non surveillé/i) });
    expect(anchorHealth({ ...good, fixAgeMs: null }).level).toBe('blind');
    expect(anchorHealth({ ...good, fixAgeMs: STALE_MS + 1 })).toMatchObject({ level: 'blind', text: expect.stringMatching(/GPS perdu depuis 1 min/) });
    expect(anchorHealth({ ...good, sound: false })).toMatchObject({ level: 'limited', text: expect.stringMatching(/sans son/i) });
    expect(anchorHealth({ ...good, screenKept: false })).toMatchObject({ level: 'limited', text: expect.stringMatching(/écran/) });
    expect(anchorHealth({ ...good, imprecise: true }).level).toBe('limited');
    // Silencing the alarm does not make a dragging boat « surveillé »
    expect(anchorHealth({ ...good, outside: true })).toMatchObject({ level: 'dragging', text: expect.stringMatching(/hors du cercle/) });
  });

  it('says it in French', () => {
    expect(interruptionLine({ fromMs: T0, toMs: T0 + 17 * 60_000 })).toMatch(/^Surveillance interrompue de \d\d:\d\d à \d\d:\d\d/);
    expect(anchorLine({ status: 'dragging', distM: 83, accuracyM: 5, alarm: true, imprecise: false }, 50)).toMatch(/Chasse ! 83 m/);
    expect(anchorLine({ status: 'no-signal', distM: 10, accuracyM: 5, alarm: true, imprecise: false }, 50)).toMatch(/aveugle/);
  });
});

describe('Logbook', () => {
  it('keeps a point every 15 m or every minute, skips imprecise and out-of-order fixes', () => {
    const log = new Logbook(new MemStore());
    log.start();
    expect(log.add(fixAt(0, 0, T0))).toBe(true);
    expect(log.add(fixAt(0, 5, T0 + 5000))).toBe(false); // too close, too soon
    expect(log.add(fixAt(0, 30, T0 + 10_000))).toBe(true); // moved
    expect(log.add(fixAt(0, 31, T0 + 80_000))).toBe(true); // a minute later
    expect(log.add(fixAt(0, 200, T0 + 90_000, 120))).toBe(false); // imprecise
    expect(log.add(fixAt(0, 300, T0 + 1000))).toBe(false); // older than the last point
    expect(log.points).toHaveLength(3);
  });

  it('records nothing when stopped, and survives a reload', () => {
    const store = new MemStore();
    const log = new Logbook(store);
    expect(log.add(fixAt(0, 0, T0))).toBe(false);
    log.start();
    log.add(fixAt(0, 0, T0));
    log.add(fixAt(0, 100, T0 + 60_000));
    log.save();
    const again = new Logbook(store);
    expect(again.recording).toBe(true);
    expect(again.points).toHaveLength(2);
  });

  it('splits on long GPS gaps and counts distance and time inside segments only', () => {
    const pts = [
      { ...HOME, t: T0 },
      { ...destination(HOME, 90, KM_PER_NM), t: T0 + 600_000 },
      { ...destination(HOME, 90, 10 * KM_PER_NM), t: T0 + 4 * 3_600_000 },
      { ...destination(HOME, 90, 11 * KM_PER_NM), t: T0 + 4 * 3_600_000 + 600_000 }
    ];
    expect(segments(pts)).toHaveLength(2);
    const s = trackStats(pts);
    expect(s.distanceKm / KM_PER_NM).toBeCloseTo(2, 2);
    expect(s.durationMs).toBe(1_200_000);
  });

  it('stops by itself when full', () => {
    const log = new Logbook(new MemStore());
    log.points = Array.from({ length: MAX_POINTS - 1 }, (_, i) => ({ ...HOME, t: T0 + i }));
    log.start();
    log.add(fixAt(0, 100, T0 + MAX_POINTS + 120_000));
    expect(log.full).toBe(true);
    expect(log.recording).toBe(false);
  });

  it('exports valid GPX 1.1 with one segment per stretch', () => {
    const gpx = toGpx([{ ...HOME, t: T0 }, { lat: 47.66, lon: -3.21, t: T0 + 60_000 }, { lat: 47.7, lon: -3.3, t: T0 + 7_200_000 }], 'Trace <test> & co');
    const doc = new DOMParser().parseFromString(gpx, 'application/xml');
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(doc.documentElement.getAttribute('version')).toBe('1.1');
    expect(doc.getElementsByTagName('trkseg')).toHaveLength(2);
    expect(doc.getElementsByTagName('trkpt')).toHaveLength(3);
    expect(doc.getElementsByTagName('trkpt')[0].getAttribute('lat')).toBe('47.650000');
    expect(gpx).toContain('Trace &lt;test&gt; &amp; co');
    expect(gpxFileName([{ ...HOME, t: T0 }], T0)).toMatch(/^kornog-trace-2026-12-2\d\.gpx$/);
  });
});

describe('anchor and logbook controls', () => {
  let listeners: ((s: LiveState) => void)[];
  let live: LivePosition;
  const ctx = { announce: vi.fn() } as unknown as AppContext;
  const push = (patch: Partial<LiveState>) => {
    live.state = { ...live.state, ...patch };
    for (const l of listeners) l(live.state);
  };

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'Date'] });
    vi.setSystemTime(T0);
    listeners = [];
    live = {
      state: { status: 'off', fix: null, motion: null, error: null, following: false, wakeLock: false },
      wakeLockSupported: false,
      anchored: false,
      openAnchor: null,
      setAnchored: vi.fn((on: boolean) => ((live as { anchored: boolean }).anchored = on)),
      setWakeLock: vi.fn(),
      start: vi.fn(() => push({ status: 'locating' })),
      stop: vi.fn(() => push({ status: 'off', fix: null })),
      subscribe(l: (s: LiveState) => void) {
        listeners.push(l);
        l(live.state);
        return () => undefined;
      }
    } as unknown as LivePosition;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });
  /** The alarm lives outside the readout, above full-screen views. */
  const alarm = () => document.querySelector<HTMLElement>('[data-testid="anchor-alarm"]')!;
  const byId = (el: HTMLElement) => (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
  const audio = () => {
    const made: { state: string; onstatechange: (() => void) | null }[] = [];
    vi.stubGlobal(
      'AudioContext',
      class {
        state = 'running';
        onstatechange: (() => void) | null = null;
        currentTime = 0;
        destination = {};
        constructor() {
          made.push(this);
        }
        resume = async () => undefined;
        createOscillator = () => ({ frequency: {}, connect: (x: unknown) => x, start() {}, stop() {} });
        createGain = () => ({ gain: {}, connect: (x: unknown) => x });
      }
    );
    return made;
  };
  const hide = (v: 'hidden' | 'visible') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: v });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('keeps the chain and the depth through the watch and a reload, always in sight', () => {
    saveAnchor(localStorage, { ...HOME, radiusM: 43, setAt: T0, line: { outM: 32, depthM: 4.2, readAt: T0 } });
    expect(loadAnchor(localStorage)!.line).toEqual({ outM: 32, depthM: 4.2, readAt: T0 });
    const el = createAnchorLogControls(ctx, live, null);
    document.body.append(el);
    const q = byId(el);
    expect(q('anchor-line').closest('[data-testid="anchor-health"]')).not.toBeNull();
    expect(q('anchor-line').textContent).toMatch(/^32 m filés, 4,2 m d’eau à \d\d:\d\d$/);
    // A circle that is not in the list is offered as it is
    expect((el.querySelector('.anchor__radius') as HTMLSelectElement).value).toBe('43');
  });

  it('an alarm closes the chain window, which would hide it', () => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    const full = { announce: vi.fn(), store: { get: () => ({ point: null }) }, settings: { get: () => ({ units: {} }) }, client: { get: () => new Promise(() => undefined) } } as unknown as AppContext;
    const el = createAnchorLogControls(full, live, null);
    document.body.append(el);
    push({ status: 'active', fix: fixAt(0, 0, T0) });
    byId(el)('anchor-drop').click();
    byId(el)('anchor-scope').click();
    const dialog = document.querySelector<HTMLDialogElement>('[data-testid="scope"]')!;
    expect(dialog.open).toBe(true);
    push({ fix: fixAt(90, 90, T0) });
    push({ fix: fixAt(90, 95, T0) });
    expect(alarm().hidden).toBe(false);
    expect(dialog.open).toBe(false);
  });

  it('an anchor without a calculation says nothing of the chain', () => {
    saveAnchor(localStorage, { ...HOME, radiusM: 50, setAt: T0 });
    const el = createAnchorLogControls(ctx, live, null);
    expect(byId(el)('anchor-line').hidden).toBe(true);
  });

  it('keeps the measured speeds when recording stops, with the boat of the day, and when the track is deleted', () => {
    const points = record({ polar: BUILTIN_POLARS[2], share: 0.8, wind: { kn: 12, from: 270 }, t0: T0 - 3_600_000, legs: [{ twa: 95, min: 50 }] });
    localStorage.setItem('kornog.logbook', JSON.stringify({ recording: true, points: points.map((p) => [p.lat, p.lon, p.t]) }));
    localStorage.setItem('kornog.polar.v1', JSON.stringify({ profile: 'sport-25' }));
    const el = createAnchorLogControls(ctx, live, null);
    byId(el)('log-record').click();
    const kept = storedSamples(localStorage);
    expect(kept.length).toBeGreaterThan(3);
    expect(kept.every((s) => s.boat === 'sport-25')).toBe(true);
    vi.stubGlobal('confirm', () => true);
    byId(el)('log-clear').click();
    vi.unstubAllGlobals();
    expect(new Logbook(localStorage).points).toEqual([]);
    expect(storedSamples(localStorage)).toEqual(kept);
  });

  it('drops the anchor at the boat, shows the alarm when it drags, and weighs it', () => {
    const el = createAnchorLogControls(ctx, live, null);
    document.body.append(el);
    push({ status: 'active', fix: fixAt(0, 0, T0) });
    const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    q('anchor-drop').click();
    expect(q('anchor-status').textContent).toMatch(/Au mouillage/);
    expect(alarm().hidden).toBe(true);
    vi.setSystemTime(T0 + 5000);
    push({ fix: fixAt(90, 90, T0 + 5000) });
    vi.setSystemTime(T0 + 10_000);
    push({ fix: fixAt(90, 95, T0 + 10_000) });
    expect(alarm().hidden).toBe(false);
    expect(alarm().textContent).toMatch(/Chasse/);
    alarm().querySelector('button')!.click();
    expect(alarm().hidden).toBe(true);
    expect(q('anchor-health').dataset.level).toBe('dragging');
    q('anchor-weigh').click();
    expect(alarm().hidden).toBe(true);
    expect(localStorage.getItem('kornog.anchor')).toBe('null');
    el.remove();
  });

  describe('the map when the alarm sounds', () => {
    const framing = { active: false, show: vi.fn(() => void (framing.active = true)), keep: vi.fn(), end: vi.fn(() => void (framing.active = false)) };
    const follow = vi.fn((on: boolean) => push({ following: on }));
    const drag = () => {
      Object.assign(live, { framing, setFollowing: follow });
      framing.active = false;
      for (const f of [framing.show, framing.keep, framing.end, follow]) f.mockClear();
      const el = createAnchorLogControls(ctx, live, null);
      push({ status: 'active', fix: fixAt(0, 0, T0), following: true });
      byId(el)('anchor-drop').click();
      push({ fix: fixAt(90, 90, T0 + 5000) });
      expect(framing.show).not.toHaveBeenCalled();
      push({ fix: fixAt(90, 95, T0 + 6000) });
      return el;
    };
    afterEach(() => {
      delete document.documentElement.dataset.navigating;
      Object.assign(live, { framing: undefined });
    });

    it('frames the circle and the boat, once, and follows them until weighed', () => {
      const el = drag();
      expect(follow).toHaveBeenLastCalledWith(false);
      expect(framing.show).toHaveBeenCalledTimes(1);
      const places = (framing.show.mock.calls as unknown as [{ lat: number; lon: number }[]][])[0][0];
      expect(places.at(-1)).toMatchObject({ lat: fixAt(90, 95, T0).lat, lon: fixAt(90, 95, T0).lon });
      expect(Math.max(...places.map((p) => p.lat))).toBeGreaterThan(HOME.lat);
      expect(Math.min(...places.map((p) => p.lat))).toBeLessThan(HOME.lat);
      push({ fix: fixAt(90, 120, T0 + 7000) });
      expect(framing.show).toHaveBeenCalledTimes(1);
      expect(framing.keep).toHaveBeenCalled();
      byId(el)('anchor-weigh').click();
      expect(framing.end).toHaveBeenCalled();
      expect(follow).toHaveBeenLastCalledWith(true);
    });

    it('lets go when « Suivre » is pressed', () => {
      drag();
      push({ following: true });
      expect(framing.end).toHaveBeenCalled();
      framing.keep.mockClear();
      push({ fix: fixAt(90, 130, T0 + 8000) });
      expect(framing.keep).not.toHaveBeenCalled();
    });

    it('leaves it to the navigation', () => {
      document.documentElement.dataset.navigating = 'on';
      drag();
      expect(framing.show).not.toHaveBeenCalled();
    });
  });

  it('keeps alarming when the GPS errors, and shows an unwatched banner when position is stopped', () => {
    const el = createAnchorLogControls(ctx, live, null);
    push({ status: 'active', fix: fixAt(0, 0, T0) });
    const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    q('anchor-drop').click();
    // Timeout / unavailable: status error, no more fixes; the 5 s ticker notices the silence
    push({ status: 'error', error: 'x' });
    vi.setSystemTime(T0 + STALE_MS + 6000);
    vi.advanceTimersByTime(STALE_MS + 6000);
    expect(alarm().hidden).toBe(false);
    expect(alarm().textContent).toMatch(/aveugle/);
    push({ status: 'off', fix: null });
    expect(alarm().hidden).toBe(true);
    expect(q('anchor-health').dataset.level).toBe('blind');
    expect(q('anchor-health').textContent).toMatch(/non surveillé/i);
  });

  it('a position too old to anchor on is said until a recent one comes', () => {
    audio();
    const el = createAnchorLogControls(ctx, live, null);
    push({ status: 'active', fix: fixAt(0, 0, Date.now() - 40_000) });
    const q = byId(el);
    q('anchor-drop').click();
    expect(live.anchored).toBe(false);
    expect(q('anchor-status').textContent).toMatch(/Position trop ancienne/);
    push({ status: 'active', fix: fixAt(0, 0, Date.now()) });
    expect(q('anchor-status').textContent).not.toMatch(/trop ancienne/);
  });

  it('says « surveillé » only while it really watches with sound', () => {
    const made = audio();
    const el = createAnchorLogControls(ctx, live, null);
    live.state.wakeLock = true;
    push({ status: 'active', fix: fixAt(0, 0, T0) });
    const q = byId(el);
    expect(q('anchor-health').hidden).toBe(true);
    q('anchor-drop').click();
    expect(live.anchored).toBe(true);
    expect(q('anchor-health').dataset.level).toBe('watching');
    // A phone call takes the sound away
    made[0].state = 'interrupted';
    made[0].onstatechange?.();
    expect(q('anchor-health').dataset.level).toBe('limited');
    expect(q('anchor-health').textContent).toMatch(/sans son/i);
    made[0].state = 'running';
    made[0].onstatechange?.();
    // The system releases the screen lock
    push({ wakeLock: false });
    expect(q('anchor-health').textContent).toMatch(/écran/);
    q('anchor-weigh').click();
    expect(live.anchored).toBe(false);
    expect(q('anchor-health').hidden).toBe(true);
  });

  it('back from the background: tells the gap at once, without the siren, and keeps it until read', () => {
    audio();
    const el = createAnchorLogControls(ctx, live, null);
    live.state.wakeLock = true;
    push({ status: 'active', fix: fixAt(0, 0, T0) });
    const q = byId(el);
    q('anchor-drop').click();
    hide('hidden');
    // The page is frozen: the clock moves, no timer runs
    const back = T0 + 20 * 60_000;
    vi.setSystemTime(back);
    hide('visible');
    vi.advanceTimersByTime(5000);
    expect(alarm().hidden).toBe(true);
    expect(q('anchor-health').dataset.level).toBe('blind');
    expect(q('anchor-gap').hidden).toBe(false);
    expect(q('anchor-gap').textContent).toMatch(/Surveillance interrompue de/);
    push({ fix: fixAt(0, 5, back + 6000) });
    expect(q('anchor-health').dataset.level).toBe('watching');
    expect(q('anchor-gap').hidden).toBe(false);
    q('anchor-gap').querySelector('button')!.click();
    expect(q('anchor-gap').hidden).toBe(true);
    // No position comes back: the alarm sounds after its minute
    vi.setSystemTime(back + 6000 + STALE_MS + 1000);
    vi.advanceTimersByTime(5000);
    expect(alarm().hidden).toBe(false);
  });

  it('after a reload with an anchor down: says it is not watched and resumes in one tap', () => {
    audio();
    saveAnchor(localStorage, { ...HOME, radiusM: 50, setAt: T0 - 3_600_000, seenAt: T0 - 1_800_000 });
    const el = createAnchorLogControls(ctx, live, null);
    const q = byId(el);
    expect(live.anchored).toBe(true);
    expect(q('anchor-health').dataset.level).toBe('blind');
    q('anchor-resume').click();
    expect(live.start).toHaveBeenCalled();
    expect(q('anchor-gap').textContent).toMatch(/Surveillance interrompue/);
    push({ status: 'active', fix: fixAt(0, 5, T0), wakeLock: true });
    expect(q('anchor-health').dataset.level).toBe('watching');
    expect(q('anchor-resume').hidden).toBe(true);
  });

  it('a refused position with an anchor down is « non surveillé » at once', () => {
    audio();
    const el = createAnchorLogControls(ctx, live, null);
    push({ status: 'active', fix: fixAt(0, 0, T0) });
    byId(el)('anchor-drop').click();
    push({ status: 'error', error: 'refus', fix: null });
    expect(byId(el)('anchor-health').dataset.level).toBe('blind');
  });

  it('« Mouiller ici » on an old position says why nothing was dropped', () => {
    const el = createAnchorLogControls(ctx, live, null);
    push({ status: 'active', fix: fixAt(0, 0, T0) });
    vi.setSystemTime(T0 + 40_000);
    byId(el)('anchor-drop').click();
    expect(localStorage.getItem('kornog.anchor')).toBeNull();
    expect(byId(el)('anchor-status').textContent).toMatch(/trop ancienne/);
  });

  it('records the track while asked and offers the export', () => {
    const el = createAnchorLogControls(ctx, live, null);
    push({ status: 'active', fix: fixAt(0, 0, T0) });
    const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    expect(q('log-export').hidden).toBe(true);
    q('log-record').click();
    push({ fix: fixAt(0, 500, T0 + 120_000) });
    expect(q('log-status').textContent).toMatch(/Enregistrement en cours.*2 points/);
    expect(q('log-export').hidden).toBe(false);
    q('log-record').click();
    expect(q('log-status').textContent).toMatch(/Trace enregistrée/);
  });
});
