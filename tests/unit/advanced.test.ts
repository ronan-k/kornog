import { afterEach, describe, expect, it, vi } from 'vitest';
import { advancedFold, differing } from '../../src/ui/advanced';
import { h } from '../../src/ui/dom';

const words = (e: Element | null) => (e?.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ');

describe('« Réglages avancés »', () => {
  afterEach(() => document.body.replaceChildren());

  it('is one closed fold, silent while everything is by default', () => {
    const fold = advancedFold({ changed: () => 0, reset: () => undefined }, h('input'));
    expect(fold.root.open).toBe(false);
    expect(words(fold.root.querySelector('summary'))).toBe('Réglages avancés');
    expect(fold.root.querySelector<HTMLElement>('.advanced__reset')!.hidden).toBe(true);
  });

  it('says on the closed fold how many settings were changed, and goes back to the defaults', () => {
    let changed = 2;
    const fold = advancedFold({ changed: () => changed, reset: () => (changed = 0) }, h('input'));
    document.body.append(fold.root);
    expect(words(fold.root.querySelector('summary'))).toBe('Réglages avancés · 2 modifiés');
    changed = 1;
    fold.sync();
    expect(words(fold.root.querySelector('summary'))).toBe('Réglages avancés · 1 modifié');
    fold.root.open = true;
    const back = fold.root.querySelector<HTMLButtonElement>('.advanced__reset')!;
    expect(back.hidden).toBe(false);
    back.click();
    expect(words(fold.root.querySelector('summary'))).toBe('Réglages avancés');
    // The button is gone: the keyboard stays in the fold
    expect(document.activeElement).toBe(fold.root.querySelector('summary'));
  });

  it('counts again after any change made inside, once the change is made', () => {
    let on = false;
    const box = h('input', { type: 'checkbox', onchange: () => (on = box.checked) });
    const fold = advancedFold({ changed: () => Number(on), reset: () => undefined }, box);
    document.body.append(fold.root);
    box.click();
    expect(words(fold.root.querySelector('summary'))).toBe('Réglages avancés · 1 modifié');
  });

  it('opens on the setting asked for', () => {
    const input = h('input');
    const fold = advancedFold({}, h('label', null, input));
    document.body.append(fold.root);
    const seen = (input.scrollIntoView = vi.fn());
    fold.open(input);
    expect(fold.root.open).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(seen).toHaveBeenCalled();
  });
});

describe('the settings that differ from the defaults', () => {
  it('are counted among the keys asked, a rounding apart', () => {
    expect(differing({ a: 1, b: true, c: 'x' }, { a: 1.001, b: false, c: 'y' }, ['a', 'b'])).toBe(1);
    expect(differing({ a: null }, { a: 0 }, ['a'])).toBe(1);
  });
});
