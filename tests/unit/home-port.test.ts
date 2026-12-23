import { describe, expect, it, vi } from 'vitest';
import { HomePort } from '../../src/state/home';

const memory = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const brest = { name: 'Brest', lat: 48.38, lon: -4.49 };

describe('home port', () => {
  it('is there at the next opening', () => {
    const s = memory();
    new HomePort(s).set({ ...brest, region: 'Bretagne, France' });
    expect(new HomePort(s).get()).toEqual({ ...brest, region: 'Bretagne, France' });
  });
  it('can be removed, and stays removed', () => {
    const s = memory();
    const h = new HomePort(s);
    h.set(brest);
    h.set(null);
    expect(h.get()).toBeNull();
    expect(new HomePort(s).get()).toBeNull();
  });
  it('recognises its own place, and only it', () => {
    const h = new HomePort(memory());
    h.set(brest);
    expect(h.is(48.38, -4.49)).toBe(true);
    expect(h.is(48.39, -4.49)).toBe(false);
  });
  it.each(['{', '[]', '{"name":"Brest","lat":148,"lon":-4}', '{"name":" ","lat":48,"lon":-4}', '{"name":"Brest","lat":"48","lon":-4}'])('ignores what cannot be a place: %s', (raw) => {
    expect(new HomePort(memory({ 'kornog.home.v1': raw })).get()).toBeNull();
  });
  it('tells who shows it, and works for this visit when nothing can be stored', () => {
    const h = new HomePort({ getItem: () => null, setItem: () => { throw new Error('full'); } });
    const seen = vi.fn();
    h.subscribe(seen);
    h.set(brest);
    expect(seen).toHaveBeenCalledOnce();
    expect(h.get()?.name).toBe('Brest');
  });
});
