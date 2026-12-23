// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StartNote, StillShownNote } from '../../src/ui/start-note';

describe('StartNote', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('stays out of the way of a fast start', () => {
    const n = new StartNote();
    vi.advanceTimersByTime(300);
    expect(n.el.hidden).toBe(true);
    n.done();
    vi.advanceTimersByTime(60_000);
    expect(n.el.hidden).toBe(true);
  });

  it('says what is loading, then what already works when it is slow', () => {
    const n = new StartNote();
    vi.advanceTimersByTime(600);
    expect(n.el.hidden).toBe(false);
    expect(n.el.textContent).toBe('Chargement du fond de carte…');
    n.say('Chargement du vent…');
    expect(n.el.textContent).toBe('Chargement du vent…');
    vi.advanceTimersByTime(8000);
    expect(n.el.textContent).toBe('Chargement du vent… C’est plus long que d’habitude : vous pouvez déjà chercher un lieu.');
    n.done();
    expect(n.el.isConnected).toBe(false);
  });
});

describe('StillShownNote', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const at = (kind: string, hour: number, layer = 'wind', label = 'Vent') => ({ kind, layer: { id: layer, label }, model: { id: 'gfs' }, steps: [{ time: new Date(hour * 3_600_000) }], stepIndex: 0 }) as never;

  it('says that the hour before is still on screen, only when the new one is slow', () => {
    const n = new StillShownNote();
    n.update(at('ready', 9));
    n.update(at('loading', 12));
    vi.advanceTimersByTime(500);
    expect(n.el.hidden).toBe(true);
    // Another step meanwhile does not start the wait again
    n.update(at('loading', 15));
    vi.advanceTimersByTime(500);
    expect(n.el.hidden).toBe(false);
    expect(n.el.textContent).toBe('Encore à l’écran : l’heure précédente');
    n.update(at('ready', 15));
    expect(n.el.hidden).toBe(true);
  });

  it('names the layer left on screen, and stays when the new one failed', () => {
    const n = new StillShownNote();
    n.update(at('ready', 9));
    n.update(at('loading', 9, 'temp', 'Température'));
    vi.advanceTimersByTime(1000);
    n.update(at('error', 9, 'temp', 'Température'));
    expect(n.el.hidden).toBe(false);
    expect(n.el.textContent).toBe('Encore à l’écran : Vent');
  });

  it('says nothing at the start, back on the hour shown, or when the map was emptied', () => {
    const n = new StillShownNote();
    n.update(at('loading', 9));
    vi.advanceTimersByTime(5000);
    n.update(at('ready', 9));
    n.update(at('loading', 9));
    vi.advanceTimersByTime(5000);
    expect(n.el.hidden).toBe(true);
    n.update(at('unavailable', 12));
    n.update(at('loading', 15));
    vi.advanceTimersByTime(5000);
    expect(n.el.hidden).toBe(true);
  });
});
