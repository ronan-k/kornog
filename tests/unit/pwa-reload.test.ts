import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerServiceWorker, watchStaleVersion } from '../../src/pwa';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
const settle = () => new Promise((r) => setTimeout(r, 0));

function setup(controlled: boolean) {
  vi.stubEnv('DEV', false);
  vi.stubGlobal('crossOriginIsolated', false);
  const reload = vi.fn();
  vi.stubGlobal('location', { reload, origin: 'http://localhost' });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('')));
  const claim = new EventTarget();
  const next = Object.assign(new EventTarget(), { state: 'installed' });
  const reg = Object.assign(new EventTarget(), { installing: next });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: vi.fn(async () => reg), ready: Promise.resolve(reg), controller: controlled ? {} : null, addEventListener: claim.addEventListener.bind(claim) }
  });
  const show = vi.fn();
  registerServiceWorker({ show } as never);
  window.dispatchEvent(new Event('load'));
  return { reload, reg, next, show, claim: () => claim.dispatchEvent(new Event('controllerchange')) };
}

describe('service worker registration', () => {
  it('never reloads the page on its own, isolated or not, controlled or not', async () => {
    for (const controlled of [true, false]) {
      const { reload, claim } = setup(controlled);
      await settle();
      claim();
      await settle();
      expect(reload).not.toHaveBeenCalled();
    }
  });

  it('keeps the app files for offline use once the worker is in charge of a first visit', async () => {
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ name: 'http://localhost/assets/a.js' }, { name: 'https://elsewhere.org/assets/b.js' }] as never);
    const { claim } = setup(false);
    await settle();
    expect(fetch).not.toHaveBeenCalled();
    claim();
    const urls = vi.mocked(fetch).mock.calls.map((c) => c[0]);
    expect(urls).toContain('http://localhost/assets/a.js');
    expect(urls).not.toContain('https://elsewhere.org/assets/b.js');
  });

  it('asks a new worker to hold the whole version, on a first visit and after an update', async () => {
    for (const controlled of [false, true]) {
      const { claim } = setup(controlled);
      await settle();
      claim();
      await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.map((c) => c[0])).toContain('./index.html'));
    }
  });

  it('offers a new version, and reloads only when the user says so', async () => {
    const { reload, reg, next, show } = setup(true);
    await settle();
    reg.dispatchEvent(new Event('updatefound'));
    next.dispatchEvent(new Event('statechange'));
    expect(show).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    show.mock.calls[0][0].actions[0].run();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('announces no new version on a first visit, even when the worker takes charge before the page hears of it', async () => {
    const { reg, next, show } = setup(false);
    await settle();
    reg.dispatchEvent(new Event('updatefound'));
    (navigator.serviceWorker as unknown as { controller: unknown }).controller = {};
    next.dispatchEvent(new Event('statechange'));
    expect(show).not.toHaveBeenCalled();
  });

  it('says so when a file of the open version is gone', () => {
    const show = vi.fn();
    watchStaleVersion({ show } as never);
    window.dispatchEvent(new Event('vite:preloadError'));
    expect(show).toHaveBeenCalledTimes(1);
  });
});
