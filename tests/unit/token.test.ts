import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { token } from '../../src/ui/dom';

const root = document.documentElement;
let sheet: HTMLStyleElement;
beforeEach(() => {
  sheet = document.head.appendChild(document.createElement('style'));
  sheet.textContent = ":root { --test-ink: navy; } :root[data-theme='dark'] { --test-ink: white; } :root[data-night='on'] { --test-ink: red; }";
});
afterEach(() => {
  vi.restoreAllMocks();
  sheet.remove();
  delete root.dataset.theme;
  delete root.dataset.night;
  root.removeAttribute('style');
});

describe('a colour read from the style sheet', () => {
  it('is asked of the browser once, however many charts draw with it', () => {
    token('--test-ink');
    const ask = vi.spyOn(window, 'getComputedStyle');
    for (let i = 0; i < 5; i++) expect(token('--test-ink')).toBe('navy');
    expect(ask).not.toHaveBeenCalled();
  });

  it('follows the theme and the night mode at once', () => {
    expect(token('--test-ink')).toBe('navy');
    root.dataset.theme = 'dark';
    expect(token('--test-ink')).toBe('white');
    root.dataset.night = 'on';
    expect(token('--test-ink')).toBe('red');
    delete root.dataset.night;
    delete root.dataset.theme;
    expect(token('--test-ink')).toBe('navy');
  });

  it('follows a value set on the page itself', () => {
    expect(token('--test-ink')).toBe('navy');
    root.style.setProperty('--test-ink', 'green');
    expect(token('--test-ink')).toBe('green');
  });

  it('is asked again while the style sheet has not come', () => {
    expect(token('--test-late')).toBe('');
    expect(token('--test-late', '--test-ink')).toBe('navy');
    sheet.textContent += ':root { --test-late: teal; }';
    expect(token('--test-late')).toBe('teal');
    expect(token('--test-late', '--test-ink')).toBe('teal');
  });
});
