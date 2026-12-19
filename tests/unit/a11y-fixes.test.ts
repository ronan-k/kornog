import { describe, expect, it } from 'vitest';
import { markScrollRegions } from '../../src/panels/point-panel';
import { formatStepTime } from '../../src/timeline/timeline';

describe('timeline readout', () => {
  const t = new Date('2026-12-19T18:00:00Z');
  it('is short on narrow screens', () => {
    const s = formatStepTime(t, true);
    expect(s).toMatch(/^sam\. 19 déc\.? \d{2}:\d{2}$/);
    expect(s.length).toBeLessThan(22);
  });
  it('is the full date on wide screens, capitalised', () => {
    expect(formatStepTime(t, false)).toMatch(/^Samedi 19 décembre à \d{2}:\d{2}$/);
  });
});

describe('scrollable table regions', () => {
  it('names and focuses each scroll box, once', () => {
    const root = document.createElement('div');
    root.innerHTML = `<section><h3 class="chart__title">Bulletin pour la voile</h3><div class="chart__table-scroll"><table></table></div></section>`;
    markScrollRegions(root);
    markScrollRegions(root);
    const box = root.querySelector<HTMLElement>('.chart__table-scroll')!;
    expect(box.getAttribute('role')).toBe('region');
    expect(box.getAttribute('aria-label')).toBe('Bulletin pour la voile, défilement horizontal');
    expect(box.tabIndex).toBe(0);
  });
});
