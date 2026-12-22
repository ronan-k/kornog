import { describe, expect, it } from 'vitest';
import { DEFAULT_WINDOW_LIMITS } from '../../src/panels/window';
import { SettingsStore } from '../../src/state/settings';

function memory(initial?: string) {
  const data = new Map<string, string>();
  if (initial) data.set('kornog.settings.v1', initial);
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

describe('window limits in settings', () => {
  it('start from the defaults', () => {
    expect(new SettingsStore(memory()).get().window).toEqual(DEFAULT_WINDOW_LIMITS);
  });

  it('persist a change and come back after a reload', () => {
    const mem = memory();
    new SettingsStore(mem).update({ window: { ...DEFAULT_WINDOW_LIMITS, gustMax: 9, daylightOnly: false } });
    const again = new SettingsStore(mem).get().window;
    expect(again.gustMax).toBe(9);
    expect(again.daylightOnly).toBe(false);
  });

  it('fill in limits missing from older saved settings, and ignore junk values', () => {
    const w = new SettingsStore(memory(JSON.stringify({ window: { windMin: 3, waveMax: 'beaucoup', durationH: -2 } }))).get().window;
    expect(w.windMin).toBe(3);
    expect(w.waveMax).toBe(DEFAULT_WINDOW_LIMITS.waveMax);
    expect(w.durationH).toBe(DEFAULT_WINDOW_LIMITS.durationH);
    expect(w.gustMax).toBe(DEFAULT_WINDOW_LIMITS.gustMax);
  });
});

describe('limits chosen or not', () => {
  const store = (raw: object | null) => new SettingsStore({ getItem: () => (raw ? JSON.stringify(raw) : null), setItem: () => undefined });
  it('are not chosen on a first visit, and are once the sailor picks any, the standard ones included', () => {
    const s = store(null);
    expect(s.get().windowChosen).toBe(false);
    s.update({ theme: 'dark' });
    expect(s.get().windowChosen).toBe(false);
    s.update({ window: s.get().window });
    expect(s.get().windowChosen).toBe(true);
  });
  it('count as chosen when an earlier version stored other values', () => {
    expect(store({ window: { ...store(null).get().window, gustMax: 9 } }).get().windowChosen).toBe(true);
    expect(store({ window: store(null).get().window }).get().windowChosen).toBe(false);
  });
});
