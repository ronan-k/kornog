import { afterEach, describe, expect, it, vi } from 'vitest';
import { settledWithin, withTimeout } from '../../src/data/timeout';

afterEach(() => vi.useRealTimers());

describe('settledWithin', () => {
  it('goes on when the work ends, well or badly, or when it takes too long', async () => {
    vi.useFakeTimers();
    await settledWithin(Promise.resolve(), 2000);
    await settledWithin(Promise.reject(new Error('no storage')), 2000);
    expect(vi.getTimerCount()).toBe(0);
    const done = vi.fn();
    void settledWithin(new Promise(() => {}), 2000).then(done);
    await vi.advanceTimersByTimeAsync(1999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalled();
  });
});

describe('withTimeout', () => {
  it('aborts after the delay without a caller signal', () => {
    vi.useFakeTimers();
    const s = withTimeout(undefined, 1000);
    expect(s.aborted).toBe(false);
    vi.advanceTimersByTime(1001);
    expect(s.aborted).toBe(true);
  });

  it('aborts as soon as the caller signal aborts', () => {
    const ctl = new AbortController();
    const s = withTimeout(ctl.signal, 60_000);
    expect(s.aborted).toBe(false);
    ctl.abort();
    expect(s.aborted).toBe(true);
  });

  it('is already aborted when the caller signal is', () => {
    const ctl = new AbortController();
    ctl.abort();
    expect(withTimeout(ctl.signal, 60_000).aborted).toBe(true);
  });

  it('works without AbortSignal.any (fallback)', () => {
    vi.useFakeTimers();
    const orig = (AbortSignal as { any?: unknown }).any;
    (AbortSignal as { any?: unknown }).any = undefined;
    try {
      const ctl = new AbortController();
      const s = withTimeout(ctl.signal, 500);
      vi.advanceTimersByTime(501);
      expect(s.aborted).toBe(true);
      const ctl2 = new AbortController();
      const s2 = withTimeout(ctl2.signal, 60_000);
      ctl2.abort();
      expect(s2.aborted).toBe(true);
    } finally {
      (AbortSignal as { any?: unknown }).any = orig;
    }
  });
});
