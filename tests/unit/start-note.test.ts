// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StartNote } from '../../src/ui/start-note';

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
    expect(n.el.textContent).toBe('Chargement du vent… Connexion lente : vous pouvez déjà chercher un lieu.');
    n.done();
    expect(n.el.isConnected).toBe(false);
  });
});
