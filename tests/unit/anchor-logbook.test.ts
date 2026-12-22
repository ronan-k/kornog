import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnchorWatch, CONFIRM_FIXES, loadAnchor, saveAnchor, SILENCE_MS, STALE_MS } from '../../src/tools/anchor';
import { anchorLine, createAnchorLogControls } from '../../src/tools/anchor-log-ui';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { gpxFileName, Logbook, MAX_POINTS, segments, toGpx, trackStats } from '../../src/tools/logbook';
import type { Fix, LivePosition, LiveState } from '../../src/tools/position';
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

  it('says it in French', () => {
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
      setWakeLock: vi.fn(),
      subscribe(l: (s: LiveState) => void) {
        listeners.push(l);
        l(live.state);
        return () => undefined;
      }
    } as unknown as LivePosition;
  });
  afterEach(() => vi.useRealTimers());

  it('drops the anchor at the boat, shows the alarm when it drags, and weighs it', () => {
    const el = createAnchorLogControls(ctx, live, null);
    document.body.append(el);
    push({ status: 'active', fix: fixAt(0, 0, T0) });
    const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    q('anchor-drop').click();
    expect(q('anchor-status').textContent).toMatch(/Au mouillage/);
    expect(q('anchor-alarm').hidden).toBe(true);
    vi.setSystemTime(T0 + 5000);
    push({ fix: fixAt(90, 90, T0 + 5000) });
    vi.setSystemTime(T0 + 10_000);
    push({ fix: fixAt(90, 95, T0 + 10_000) });
    expect(q('anchor-alarm').hidden).toBe(false);
    expect(q('anchor-alarm').textContent).toMatch(/Chasse/);
    q('anchor-weigh').click();
    expect(q('anchor-alarm').hidden).toBe(true);
    expect(localStorage.getItem('kornog.anchor')).toBe('null');
    el.remove();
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
    expect(q('anchor-alarm').hidden).toBe(false);
    expect(q('anchor-alarm').textContent).toMatch(/aveugle/);
    push({ status: 'off', fix: null });
    expect(q('anchor-alarm').hidden).toBe(true);
    const banners = document.querySelectorAll<HTMLElement>('[data-testid="anchor-unwatched"]');
    expect(banners[banners.length - 1].hidden).toBe(false);
    expect(banners[banners.length - 1].textContent).toMatch(/non surveillé/);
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
