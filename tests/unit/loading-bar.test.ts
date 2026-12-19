import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoadingBar, LoadingTracker } from '../../src/ui/loading-bar';

describe('LoadingTracker', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('counts nested begins per key and goes idle only when every one ended', () => {
    const t = new LoadingTracker();
    t.begin('map-a');
    t.begin('map-a');
    t.begin('iso-a');
    expect(t.pending).toBe(3);
    t.end('map-a');
    expect(t.isPending('map-a')).toBe(true);
    t.end('map-a');
    t.end('iso-a');
    expect(t.snapshot()).toEqual({ active: false, done: 3, total: 3, error: false });
  });

  it('ignores extra ends and unknown keys', () => {
    const t = new LoadingTracker();
    t.end('nothing');
    t.begin('a');
    t.end('a');
    t.end('a');
    expect(t.pending).toBe(0);
    expect(t.snapshot().done).toBe(1);
  });

  it('reports N of M for the current session and starts over after idle', () => {
    const t = new LoadingTracker();
    const seen: string[] = [];
    t.subscribe((s) => seen.push(`${s.done}/${s.total}${s.active ? '' : ' idle'}`));
    t.begin('a');
    t.begin('b');
    t.end('a');
    t.end('b');
    t.begin('c');
    expect(seen).toEqual(['0/1', '0/2', '1/2', '2/2 idle', '0/1']);
  });

  it('flags a failure for the session and clears it on the next session', () => {
    const t = new LoadingTracker();
    t.begin('a');
    t.fail('a');
    expect(t.snapshot()).toMatchObject({ active: false, error: true });
    t.begin('a');
    expect(t.snapshot().error).toBe(false);
  });

  it('track() ends the key whether the work resolves or throws', async () => {
    const t = new LoadingTracker();
    await t.track('ok', async () => 1);
    await expect(t.track('ko', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(t.pending).toBe(0);
    expect(t.snapshot().error).toBe(true);
  });

  it('clears a stuck key after the safety timeout and warns', () => {
    const warn = vi.fn();
    const t = new LoadingTracker({ safetyMs: 60_000, warn });
    t.begin('stuck');
    t.begin('stuck');
    vi.advanceTimersByTime(59_999);
    expect(t.pending).toBe(2);
    vi.advanceTimersByTime(1);
    expect(t.pending).toBe(0);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain('stuck');
  });

  it('restarts the safety timeout on each begin of the same key', () => {
    const t = new LoadingTracker({ safetyMs: 1000, warn: () => undefined });
    t.begin('k');
    vi.advanceTimersByTime(800);
    t.begin('k');
    vi.advanceTimersByTime(800);
    expect(t.pending).toBe(2);
  });
});

describe('LoadingBar', () => {
  let tracker: LoadingTracker;
  let map: HTMLElement;
  let bar: LoadingBar;
  beforeEach(() => {
    vi.useFakeTimers();
    tracker = new LoadingTracker();
    map = document.createElement('main');
    bar = new LoadingBar(tracker, map);
  });
  afterEach(() => vi.useRealTimers());

  it('is a labelled progressbar, hidden while idle', () => {
    expect(bar.el.getAttribute('role')).toBe('progressbar');
    expect(bar.el.getAttribute('aria-label')).toBe('Chargement de la carte');
    expect(bar.el.hidden).toBe(true);
  });

  it('never flashes for a load shorter than the show delay', () => {
    tracker.begin('map-a');
    expect(map.getAttribute('aria-busy')).toBe('true');
    vi.advanceTimersByTime(100);
    tracker.end('map-a');
    vi.advanceTimersByTime(2000);
    expect(bar.el.hidden).toBe(true);
    expect(map.hasAttribute('aria-busy')).toBe(false);
  });

  it('shows after the delay, indeterminate, then fills to 100 % and fades out', () => {
    tracker.begin('map-a');
    vi.advanceTimersByTime(150);
    expect(bar.el.hidden).toBe(false);
    expect(bar.el.dataset.mode).toBe('indeterminate');
    expect(bar.el.hasAttribute('aria-valuenow')).toBe(false);
    tracker.end('map-a');
    expect(bar.el.getAttribute('aria-valuenow')).toBe('100');
    expect(bar.el.dataset.state).toBe('done');
    vi.advanceTimersByTime(2000);
    expect(bar.el.hidden).toBe(true);
  });

  it('turns determinate when several parts load (N of M)', () => {
    tracker.begin('map-a');
    tracker.begin('iso-a');
    vi.advanceTimersByTime(200);
    tracker.end('iso-a');
    expect(bar.el.dataset.mode).toBe('determinate');
    expect(bar.el.getAttribute('aria-valuenow')).toBe('50');
    expect(bar.el.getAttribute('aria-valuetext')).toBe('1 sur 2 éléments chargés');
  });

  it('turns to the danger state on failure, then hides', () => {
    tracker.begin('map-a');
    vi.advanceTimersByTime(200);
    tracker.fail('map-a');
    expect(bar.el.dataset.state).toBe('error');
    vi.advanceTimersByTime(1000);
    expect(bar.el.hidden).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(bar.el.hidden).toBe(true);
  });

  it('announces only loads longer than a second, and their end', () => {
    const live = bar.nodes[1];
    tracker.begin('map-a');
    vi.advanceTimersByTime(500);
    tracker.end('map-a');
    vi.advanceTimersByTime(3000);
    expect(live.textContent).toBe('');

    tracker.begin('map-a');
    vi.advanceTimersByTime(1100);
    expect(live.textContent).toBe('Chargement de la carte…');
    tracker.end('map-a');
    vi.advanceTimersByTime(100);
    expect(live.textContent).toBe('Carte chargée.');
  });

  it('takes the bar back when a new load starts while it fades', () => {
    tracker.begin('a');
    vi.advanceTimersByTime(200);
    tracker.end('a');
    tracker.begin('b');
    expect(bar.el.hidden).toBe(false);
    expect(bar.el.dataset.state).toBe('loading');
    vi.advanceTimersByTime(5000);
    expect(bar.el.hidden).toBe(false);
    tracker.end('b');
    vi.advanceTimersByTime(2000);
    expect(bar.el.hidden).toBe(true);
  });
});
