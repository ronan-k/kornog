// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapStatus } from '../../src/layers/controller';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { Timeline } from '../../src/timeline/timeline';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** Midnight in Paris is an hour before: the hours below are those of the device. */
const T0 = new Date(2026, 11, 24, 1).getTime();

function mount(everyH: number, time: string | null = null) {
  const steps = Array.from({ length: 5 }, (_, i) => ({ time: new Date(T0 + i * everyH * HOUR), run: new Date(T0) }));
  let listener: (s: MapStatus) => void = () => undefined;
  const store = new Store({ ...DEFAULT_STATE, time });
  const timeline = new Timeline({ store, announce: () => undefined, playing: false } as never, { subscribe: (l: (s: MapStatus) => void) => void (listener = l) } as never);
  const text = (s: string) => timeline.el.querySelector(s)!.textContent!;
  return {
    show: (index: number) => listener({ kind: 'ready', chosen: { short: 'ECMWF' }, steps, stepIndex: index, timeline: steps, timelineIndex: index } as unknown as MapStatus),
    time: () => text('.timeline__time'),
    sub: () => [text('.timeline__rel'), text('.timeline__step')].filter(Boolean).join(' · '),
    spoken: () => timeline.el.querySelector('.timeline__ruler')!.getAttribute('aria-valuetext')
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined }));
  vi.stubGlobal('ResizeObserver', class { observe() {} });
});
afterEach(() => vi.useRealTimers());

describe('the timeline at the present hour', () => {
  it('reads as the tile of the port does', () => {
    vi.setSystemTime(T0 + 70 * MIN);
    const t = mount(1);
    t.show(1);
    expect(t.time()).toBe('Maintenant, 2 h');
    expect(t.sub()).toBe('');
    expect(t.spoken()).toContain('Maintenant, 2 h');
  });
  it('with a map every three hours: now is still now, and the hour of the map is told as such', () => {
    vi.setSystemTime(T0 + 70 * MIN);
    const t = mount(3);
    t.show(0);
    expect(t.time()).toBe('Maintenant');
    expect(t.sub()).toBe('carte de 1 h · une toutes les 3 h');
  });
  it('does not call « now » a map that is no longer the nearest, even with nothing new to show', () => {
    vi.setSystemTime(T0 + 5 * MIN);
    const t = mount(1);
    t.show(0);
    expect(t.time()).toBe('Maintenant, 1 h');
    vi.advanceTimersByTime(3 * HOUR);
    expect(t.time()).toBe('Jeudi 24 décembre à 01:00');
    expect(t.sub()).toBe('il y a 3 h');
  });
  it('gives the date of an hour chosen by hand', () => {
    vi.setSystemTime(T0);
    const t = mount(3, new Date(T0 + 3 * HOUR).toISOString());
    t.show(1);
    expect(t.time()).toBe('Jeudi 24 décembre à 04:00');
    expect(t.sub()).toBe('dans 3 h · une carte toutes les 3 h');
  });
});
