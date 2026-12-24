// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapStatus } from '../../src/layers/controller';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { offlineSpans, Timeline } from '../../src/timeline/timeline';

const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-19T00:00:00Z');
const steps = Array.from({ length: 7 }, (_, i) => ({ time: new Date(T0 + i * HOUR), run: new Date(T0) }));
const times = (...hours: number[]) => hours.map((h) => T0 + h * HOUR);
const status = (patch: Partial<MapStatus>) => ({ kind: 'ready', chosen: { short: 'ECMWF' }, steps, stepIndex: 1, timeline: steps, timelineIndex: 1, ...patch }) as unknown as MapStatus;

function mount() {
  let listener: (s: MapStatus) => void = () => undefined;
  const ctx = { store: new Store({ ...DEFAULT_STATE }), announce: () => undefined, playing: false };
  const timeline = new Timeline(ctx as never, { subscribe: (l: (s: MapStatus) => void) => void (listener = l) } as never);
  const ruler = timeline.el.querySelector('.timeline__ruler')!;
  Object.defineProperty(ruler, 'clientWidth', { value: 600, configurable: true });
  Object.defineProperty(ruler, 'clientHeight', { value: 52 });
  return {
    el: timeline.el,
    emit: (patch: Partial<MapStatus>) => listener(status(patch)),
    bands: () => [...timeline.el.querySelectorAll('.tl-offline')].map((r) => [Number(r.getAttribute('x')), Number(r.getAttribute('width'))]),
    run: () => timeline.el.querySelector('.timeline__run')!.textContent
  };
}

describe('Timeline offline', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined }));
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
      }
    );
  });

  it('spans join adjoining stored steps and leave a gap over a missing one', () => {
    expect(offlineSpans(steps, times(0, 1, 2, 4, 5))).toEqual([
      [T0, T0 + 2.5 * HOUR],
      [T0 + 3.5 * HOUR, T0 + 5.5 * HOUR]
    ]);
    expect(offlineSpans(steps, [])).toEqual([]);
  });

  it('draws the band over the stored steps only, and removes it online', () => {
    const t = mount();
    t.emit({ offline: { savedAt: T0, steps: times(0, 1, 2, 4, 5) } });
    expect(t.bands()).toEqual([
      [0, 250],
      [350, 200]
    ]);
    t.emit({ offline: undefined });
    expect(t.bands()).toEqual([]);
  });

  it('adds the download time and the class only while status.offline is set', () => {
    const t = mount();
    t.emit({});
    expect(t.run()).not.toContain('téléchargée');
    expect(t.el.classList.contains('is-offline')).toBe(false);
    t.emit({ offline: { savedAt: T0, steps: times(1) } });
    expect(t.run()).toMatch(/^prévision du .+ UTC · téléchargée le .+/);
    expect(t.el.classList.contains('is-offline')).toBe(true);
    t.emit({});
    expect(t.run()).not.toContain('téléchargée');
    expect(t.el.classList.contains('is-offline')).toBe(false);
  });

  it('gives no download time to a shown step that is not stored', () => {
    const t = mount();
    t.emit({ kind: 'unavailable', stepIndex: 6, timelineIndex: 6, offline: { savedAt: T0, steps: times(0, 1) } });
    expect(t.run()).not.toContain('téléchargée');
    expect(t.bands()).toHaveLength(1);
  });

  it('moves the thumb without measuring the ruler again: a measure in the middle of a drag holds the page', () => {
    const t = mount();
    const ruler = t.el.querySelector<HTMLElement>('.timeline__ruler')!;
    t.emit({});
    const measured = vi.fn(() => 600);
    Object.defineProperty(ruler, 'clientWidth', { configurable: true, get: measured });
    const at = () => t.el.querySelector('.tl-thumb-line')!.getAttribute('x1');
    expect(at()).toBe('100');
    for (let i = 0; i < 3; i++) ruler.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(at()).toBe('400');
    expect(measured).not.toHaveBeenCalled();
  });
});
