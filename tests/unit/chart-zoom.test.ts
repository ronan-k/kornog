import { describe, expect, it, vi } from 'vitest';
import { attachGestures, createZoomBar } from '../../src/panels/chart-zoom';
import { baseOptions } from '../../src/panels/charts';
import { TimeWindow } from '../../src/panels/time-window';

const H = 3600;
const T0 = Date.parse('2026-12-21T23:00:00Z') / 1000;
const win = () => {
  const w = new TimeWindow('48h', () => T0 + 10 * H);
  w.include(T0, T0 + 240 * H, 'Europe/Paris');
  return w;
};
function plot(w: TimeWindow) {
  const over = document.createElement('div');
  Object.defineProperty(over, 'clientWidth', { value: 480 });
  over.setPointerCapture = vi.fn();
  document.body.append(over);
  attachGestures(over, w);
  const fire = (type: string, init: Record<string, unknown>) => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(e, { pointerId: 1, pointerType: 'touch', button: 0, clientX: 0, clientY: 0, deltaX: 0, deltaY: 0, ctrlKey: false, metaKey: false, ...init });
    over.dispatchEvent(e);
    return e;
  };
  return { over, fire };
}

describe('gestures on a chart', () => {
  it('leaves vertical swipes to the page', () => {
    const w = win();
    const before = w.span;
    const { over, fire } = plot(w);
    expect(over.style.touchAction).toBe('pan-y');
    fire('pointerdown', { clientX: 200, clientY: 100 });
    fire('pointermove', { clientX: 205, clientY: 40 });
    expect(w.span).toBe(before);
  });
  it('a sideways swipe moves through time, content following the finger', () => {
    const w = win();
    w.pan(48 * H);
    const from = w.span!.min;
    const { fire } = plot(w);
    fire('pointerdown', { clientX: 200 });
    fire('pointermove', { clientX: 320 });
    // 120 px of 480 px, 48 h on screen: 12 h back
    expect(w.span!.min).toBeCloseTo(from - 12 * H, 3);
  });
  it('two fingers zoom', () => {
    const w = win();
    const { fire } = plot(w);
    fire('pointerdown', { pointerId: 1, clientX: 200 });
    fire('pointerdown', { pointerId: 2, clientX: 280 });
    fire('pointermove', { pointerId: 2, clientX: 360 });
    expect(w.span!.max - w.span!.min).toBeCloseTo(24 * H, 3);
  });
  it('a plain wheel scrolls the page until the chart is clicked; with Ctrl it zooms at once', () => {
    const w = win();
    const { fire } = plot(w);
    expect(fire('wheel', { deltaY: 100 }).defaultPrevented).toBe(false);
    expect(w.preset).toBe('48h');
    expect(fire('wheel', { deltaY: -100, ctrlKey: true }).defaultPrevented).toBe(true);
    const after = w.span!.max - w.span!.min;
    expect(after).toBeLessThan(48 * H);
    fire('pointerdown', { pointerType: 'mouse' });
    fire('pointerup', { pointerType: 'mouse' });
    expect(fire('wheel', { deltaY: -100 }).defaultPrevented).toBe(true);
    expect(w.span!.max - w.span!.min).toBeLessThan(after);
    fire('pointerleave', { pointerType: 'mouse' });
    expect(fire('wheel', { deltaY: -100 }).defaultPrevented).toBe(false);
  });
  it('a sideways wheel (trackpad) pans', () => {
    const w = win();
    const from = w.span!.min;
    const { fire } = plot(w);
    expect(fire('wheel', { deltaX: 48, deltaY: 2 }).defaultPrevented).toBe(true);
    expect(w.span!.min - from).toBeCloseTo(4.8 * H, 3);
  });
});

describe('zoom bar', () => {
  it('has the three presets and the two zoom buttons, and shows what is on', () => {
    const w = win();
    const bar = createZoomBar(w);
    const button = (name: string) => [...bar.el.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name)!;
    expect(button('48 h').getAttribute('aria-pressed')).toBe('true');
    button('Aujourd’hui').click();
    expect(w.span!.max - w.span!.min).toBe(24 * H);
    expect(button('Aujourd’hui').getAttribute('aria-pressed')).toBe('true');
    button('Zoomer').click();
    expect(button('Aujourd’hui').getAttribute('aria-pressed')).toBe('false');
    button('Tout').click();
    expect(w.span).toEqual(w.full);
    expect(button('Dézoomer').getAttribute('aria-disabled')).toBe('true');
    bar.el.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    expect(w.preset).toBeNull();
    bar.destroy();
  });
});

describe('y axis', () => {
  const range = (o: ReturnType<typeof baseOptions>, lo: number | null, hi: number | null) => (o.scales!.y!.range as unknown as (u: unknown, a: number | null, b: number | null) => [number, number])(null, lo, hi);
  const zone = { tz: 'UTC', offset: 0 };
  it('does not blow up a calm wind: at least the given height', () => {
    const o = baseOptions({ zone, width: 300, height: 100, yRange: [0, null], minSpan: 15 });
    expect(range(o, 1, 4)).toEqual([0, 15]);
    expect(range(o, 1, 40)[1]).toBeGreaterThan(40);
  });
  it('keeps a flat pressure flat, centred', () => {
    const o = baseOptions({ zone, width: 300, height: 100, minSpan: 10 });
    const [lo, hi] = range(o, 1014, 1016);
    expect(hi - lo).toBeCloseTo(10, 6);
    expect((hi + lo) / 2).toBeCloseTo(1015, 6);
  });
});
