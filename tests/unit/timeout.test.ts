import { afterEach, describe, expect, it, vi } from 'vitest';
import { withTimeout } from '../../src/data/timeout';

afterEach(() => vi.useRealTimers());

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
