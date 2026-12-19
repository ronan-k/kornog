import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debounced } from '../../src/ui/dom';

describe('debounced', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs once with the last arguments after the quiet period', () => {
    const fn = vi.fn();
    const d = debounced(fn, 150);
    d('a');
    vi.advanceTimersByTime(100);
    d('b');
    vi.advanceTimersByTime(149);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith('b');
  });

  it('flush runs the pending call immediately and only once', () => {
    const fn = vi.fn();
    const d = debounced(fn, 150);
    d(1);
    d.flush();
    expect(fn).toHaveBeenCalledWith(1);
    vi.advanceTimersByTime(500);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('flush without a pending call does nothing; cancel drops the pending call', () => {
    const fn = vi.fn();
    const d = debounced(fn, 150);
    d.flush();
    expect(fn).not.toHaveBeenCalled();
    d(1);
    d.cancel();
    vi.advanceTimersByTime(500);
    expect(fn).not.toHaveBeenCalled();
  });
});
