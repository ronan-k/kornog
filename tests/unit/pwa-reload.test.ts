import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerServiceWorker } from '../../src/pwa';

const FLAG = 'kornog.coi-reload';

function setup(opts: { controller: boolean; isolated?: boolean }) {
  vi.stubEnv('DEV', false);
  vi.stubGlobal('crossOriginIsolated', opts.isolated ?? false);
  const reload = vi.fn();
  vi.stubGlobal('location', { reload });
  const reg = { addEventListener: vi.fn() };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: vi.fn(async () => reg), ready: Promise.resolve(reg), controller: opts.controller ? {} : null }
  });
  registerServiceWorker({ show: vi.fn() } as never);
  window.dispatchEvent(new Event('load'));
  return { reload };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('isolation reload', () => {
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

  it('never reloads when storage is unavailable', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const { reload } = setup({ controller: true });
    await settle();
    expect(reload).not.toHaveBeenCalled();
  });
});
