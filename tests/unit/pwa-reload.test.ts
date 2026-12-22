import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerServiceWorker } from '../../src/pwa';

const FLAG = 'kornog.coi-reload';

function setup(opts: { controller: boolean; isolated?: boolean }) {
  vi.stubEnv('DEV', false);
  vi.stubGlobal('crossOriginIsolated', opts.isolated ?? false);
  const reload = vi.fn();
  vi.stubGlobal('location', { reload });
  const reg = { addEventListener: vi.fn() };
  const claim = new EventTarget();
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: vi.fn(async () => reg), ready: Promise.resolve(reg), controller: opts.controller ? {} : null, addEventListener: claim.addEventListener.bind(claim) }
  });
  registerServiceWorker({ show: vi.fn() } as never);
  window.dispatchEvent(new Event('load'));
  return { reload, reg, claim: () => claim.dispatchEvent(new Event('controllerchange')) };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('isolation reload', () => {
  it('never reloads in Safari, which cannot become isolated this way', async () => {
    vi.stubGlobal('GestureEvent', class {});
    const { reload } = setup({ controller: true });
    await settle();
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads once when a worker controls a non-isolated page, and records it', async () => {
    const { reload } = setup({ controller: true });
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(FLAG)).toBe('1');
  });

  it('does not reload in a later session when the page is still not isolated', async () => {
    localStorage.setItem(FLAG, '1');
    sessionStorage.clear();
    const { reload } = setup({ controller: true });
    await settle();
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload when there is no controller yet', async () => {
    const { reload } = setup({ controller: false });
    await settle();
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads when the worker claims the page after it became ready', async () => {
    const { reload, claim } = setup({ controller: false });
    await settle();
    claim();
    claim();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('still listens for updates, without reloading, when the flag cannot be written', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const { reload, reg } = setup({ controller: true });
    await settle();
    expect(reload).not.toHaveBeenCalled();
    expect(reg.addEventListener).toHaveBeenCalledWith('updatefound', expect.any(Function));
  });

  it('never reloads when storage is unavailable', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const { reload } = setup({ controller: true });
    await settle();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('registration time', () => {
  const ready = (value: DocumentReadyState) => vi.spyOn(document, 'readyState', 'get').mockReturnValue(value);

  it('registers at once when the page had already loaded', async () => {
    ready('complete');
    vi.stubEnv('DEV', false);
    const register = vi.fn(async () => ({ addEventListener: vi.fn() }));
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register, ready: Promise.resolve(), controller: null, addEventListener: vi.fn() } });
    registerServiceWorker({ show: vi.fn() } as never);
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('waits for load while the page is still loading', () => {
    ready('loading');
    vi.stubEnv('DEV', false);
    const register = vi.fn(async () => ({ addEventListener: vi.fn() }));
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register, ready: Promise.resolve(), controller: null, addEventListener: vi.fn() } });
    registerServiceWorker({ show: vi.fn() } as never);
    expect(register).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('load'));
    expect(register).toHaveBeenCalledTimes(1);
  });
});
