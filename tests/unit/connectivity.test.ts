import { afterEach, describe, expect, it, vi } from 'vitest';
import { withTimeout } from '../../src/data/timeout';
import { Connectivity, reportingFetch } from '../../src/offline/connectivity';
import type { ConnectivityState } from '../../src/offline/connectivity';

function setup(onLine = true) {
  const nav = { onLine };
  const events = new EventTarget();
  const connectivity = new Connectivity(nav, events);
  const seen: ConnectivityState[] = [];
  const off = connectivity.subscribe((s) => seen.push(s));
  const emit = (type: 'online' | 'offline') => {
    nav.onLine = type === 'online';
    events.dispatchEvent(new Event(type));
  };
  return { connectivity, seen, off, emit };
}

/** A request that only ends when its signal aborts. */
const hang = (_url: string, init?: RequestInit) =>
  new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));

describe('Connectivity', () => {
  it('starts from navigator.onLine', () => {
    expect(setup(true).connectivity.state).toBe('online');
    expect(setup(false).connectivity.state).toBe('offline');
  });

  it('follows the offline and online events and tells subscribers each change once', () => {
    const { connectivity, seen, off, emit } = setup();
    emit('offline');
    emit('offline');
    expect(connectivity.state).toBe('offline');
    expect(connectivity.browserOffline).toBe(true);
    emit('online');
    expect(connectivity.state).toBe('online');
    expect(seen).toEqual(['offline', 'online']);
    off();
    emit('offline');
    expect(seen).toEqual(['offline', 'online']);
  });

  it('goes offline on a reported failure although the browser says online, and back on success', () => {
    const { connectivity, seen } = setup();
    connectivity.reportFailure();
    connectivity.reportFailure();
    expect(connectivity.state).toBe('offline');
    expect(connectivity.browserOffline).toBe(false);
    connectivity.reportSuccess();
    expect(connectivity.state).toBe('online');
    expect(seen).toEqual(['offline', 'online']);
  });
});

describe('a confirmed outage', () => {
  it('takes two failures in a row, or the browser saying so', () => {
    const { connectivity, emit } = setup();
    const heard = vi.fn();
    connectivity.onConfirmed(heard);
    connectivity.reportFailure();
    expect(connectivity.confirmedOffline).toBe(false);
    connectivity.reportSuccess();
    connectivity.reportFailure();
    expect(connectivity.confirmedOffline).toBe(false);
    connectivity.reportFailure();
    expect(connectivity.confirmedOffline).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
    connectivity.reportSuccess();
    connectivity.reportFailure();
    emit('offline');
    expect(connectivity.confirmedOffline).toBe(true);
    expect(heard).toHaveBeenCalledTimes(2);
    emit('online');
    expect(connectivity.confirmedOffline).toBe(false);
  });
});

describe('reportingFetch', () => {
  afterEach(() => vi.useRealTimers());
  const spy = () => ({ reportFailure: vi.fn(), reportSuccess: vi.fn() });

  it('reports a rejection as a failure and passes the error on', async () => {
    const c = spy();
    const error = new TypeError('Failed to fetch');
    await expect(reportingFetch(c, () => Promise.reject(error))('u')).rejects.toBe(error);
    expect(c.reportFailure).toHaveBeenCalledTimes(1);
    expect(c.reportSuccess).not.toHaveBeenCalled();
  });

  it('reports any HTTP response as a success', async () => {
    const c = spy();
    const response = new Response('', { status: 404 });
    expect(await reportingFetch(c, () => Promise.resolve(response))('u')).toBe(response);
    expect(c.reportSuccess).toHaveBeenCalledTimes(1);
    expect(c.reportFailure).not.toHaveBeenCalled();
  });

  it('reports nothing when the caller aborted', async () => {
    const c = spy();
    const ctl = new AbortController();
    const p = reportingFetch(c, hang)('u', { signal: withTimeout(ctl.signal, 60_000) });
    ctl.abort();
    await expect(p).rejects.toThrow();
    expect(c.reportFailure).not.toHaveBeenCalled();
    expect(c.reportSuccess).not.toHaveBeenCalled();
  });

  it('reports the timeout of withTimeout as a failure', async () => {
    vi.useFakeTimers();
    const c = spy();
    const p = reportingFetch(c, hang)('u', { signal: withTimeout(undefined, 1000) });
    const rejected = expect(p).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1001);
    await rejected;
    expect(c.reportFailure).toHaveBeenCalledTimes(1);
  });
});
