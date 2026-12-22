/**
 * Online or offline, fed by the browser's events and by what the data requests actually get: a
 * phone can report a connection while nothing comes through. The state never blocks a request.
 */

export type ConnectivityState = 'online' | 'offline';

/** The part of `window` that is listened to. */
export interface ConnectivityEvents {
  addEventListener(type: 'online' | 'offline', listener: () => void): void;
}

type Listener = (state: ConnectivityState) => void;

export class Connectivity {
  private current: ConnectivityState;
  private listeners = new Set<Listener>();

  constructor(
    private nav: Pick<Navigator, 'onLine'>,
    events: ConnectivityEvents
  ) {
    this.current = nav.onLine ? 'online' : 'offline';
    events.addEventListener('online', () => this.set('online'));
    events.addEventListener('offline', () => this.set('offline'));
  }

  get state(): ConnectivityState {
    return this.current;
  }

  /** The browser itself says there is no network, as opposed to a request having failed. */
  get browserOffline(): boolean {
    return !this.nav.onLine;
  }

  /** Hear each change of state. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  reportFailure(): void {
    this.set('offline');
  }

  reportSuccess(): void {
    this.set('online');
  }

  private set(state: ConnectivityState): void {
    if (state === this.current) return;
    this.current = state;
    for (const l of this.listeners) l(state);
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const isTimeout = (reason: unknown): boolean => reason instanceof DOMException && reason.name === 'TimeoutError';

/**
 * A fetch that tells `connectivity` how each request ended. Any HTTP response is a success; a
 * request the caller gave up on says nothing about the network, unless it ran out of time.
 */
export function reportingFetch(connectivity: Pick<Connectivity, 'reportFailure' | 'reportSuccess'>, fetcher: Fetch): Fetch {
  return async (url, init) => {
    let response: Response;
    try {
      response = await fetcher(url, init);
    } catch (e) {
      const signal = init?.signal;
      if (!signal?.aborted || isTimeout(signal.reason)) connectivity.reportFailure();
      throw e;
    }
    connectivity.reportSuccess();
    return response;
  };
}
