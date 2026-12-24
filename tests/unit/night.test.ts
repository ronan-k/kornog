import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paintBars, setNight } from '../../src/ui/night';

const root = document.documentElement;
const veil = () => document.querySelector<HTMLElement>('.night-veil');

beforeEach(() => {
  setNight('nav', false);
  setNight('cockpit', false);
});

describe('the night mode is of the whole screen', () => {
  it('goes on with the view that asks for it, and off with the last one', () => {
    setNight('nav', true);
    expect(root.dataset.night).toBe('on');
    expect(veil()!.hidden).toBe(false);
    setNight('cockpit', true);
    setNight('nav', false);
    expect(root.dataset.night).toBe('on');
    setNight('cockpit', false);
    expect(root.dataset.night).toBeUndefined();
    expect(veil()!.hidden).toBe(true);
    expect(document.querySelectorAll('.night-veil')).toHaveLength(1);
  });
  it('turns the bars of the phone black, and gives their colour back', () => {
    const meta = document.head.appendChild(Object.assign(document.createElement('meta'), { name: 'theme-color', content: '#12354e' }));
    setNight('nav', true);
    setNight('nav', true);
    expect(meta.content).toBe('#000000');
    setNight('nav', false);
    expect(meta.content).toBe('#12354e');
    meta.remove();
  });
  it('the bars of Safari follow what is fixed along the edges: dark at night, the day shown a moment on leaving', () => {
    vi.useFakeTimers();
    const edges = () => [...document.querySelectorAll<HTMLElement>('.night-edge')].map((e) => e.dataset.show);
    setNight('nav', true);
    expect(edges()).toEqual(['night', 'night']);
    setNight('cockpit', true);
    setNight('nav', false);
    expect(edges()).toEqual(['night', 'night']);
    setNight('cockpit', false);
    expect(edges()).toEqual(['day', 'day']);
    vi.advanceTimersByTime(1500);
    expect(edges()).toEqual([]);
    // The race has a night of its own
    root.toggleAttribute('data-race-night', true);
    paintBars();
    expect(edges()).toEqual(['night', 'night']);
    root.toggleAttribute('data-race-night', false);
    paintBars();
    setNight('nav', true);
    vi.advanceTimersByTime(1500);
    expect(edges()).toEqual(['night', 'night']);
    setNight('nav', false);
    vi.advanceTimersByTime(1500);
    vi.useRealTimers();
  });
});
