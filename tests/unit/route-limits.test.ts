import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { KN_PER_MS } from '../../src/data/units';
import { SettingsStore } from '../../src/state/settings';
import { createLimitFields } from '../../src/tools/route-limits';

function make() {
  const settings = new SettingsStore({ getItem: () => null, setItem: () => undefined });
  settings.update({ units: { ...settings.get().units, speed: 'kt' } });
  const f = createLimitFields({ settings } as unknown as AppContext);
  const field = (label: string) => {
    const l = [...f.root.querySelectorAll('label')].find((x) => x.textContent!.startsWith(label))!;
    return (l.querySelector('input') ?? f.root.querySelector(`#${l.htmlFor}`)) as HTMLInputElement;
  };
  const type = (label: string, v: string) => {
    field(label).value = v;
    field(label).dispatchEvent(new Event('change'));
  };
  return { settings, f, field, type };
}

describe('limits in the route panel', () => {
  it('are the ones of the « Quand sortir ? » tab, said to be the default ones until chosen', () => {
    const { f, field, settings, type } = make();
    expect(field('Vent moyen min').value).toBe('8');
    expect(field('Vent moyen max').value).toBe('20');
    expect(field('Rafales max').value).toBe('25');
    expect(field('Vagues max').value).toBe('2');
    expect(f.root.querySelector('.route__limits-now')!.textContent).toMatch(/^Limites par défaut/);
    type('Rafales max', '17');
    expect(settings.get().window.gustMax * KN_PER_MS).toBeCloseTo(17, 6);
    f.sync();
    expect(f.root.querySelector('.route__limits-now')!.textContent!.replace(/\s/g, ' ')).toBe('Vos limites : vent moyen 8 à 20 nd, rafales 17 nd, vagues 2,0 m, de jour uniquement');
  });
  it('switch the daylight rule', () => {
    const { f, field, settings } = make();
    document.body.append(f.root);
    field('De jour uniquement').click();
    f.root.remove();
    expect(settings.get().window.daylightOnly).toBe(false);
  });
  it('refuse what is not a number and show the limit again', () => {
    const { field, settings, type } = make();
    const before = settings.get().window;
    type('Rafales max', '');
    expect(settings.get().window).toEqual(before);
    expect(field('Rafales max').value).toBe('25');
  });
  it('open on demand with the first field ready', () => {
    const { f, field } = make();
    const fold = document.createElement('details');
    fold.append(f.root);
    document.body.append(fold);
    const focus = vi.spyOn(field('Vent moyen min'), 'focus');
    f.open();
    expect(fold.open).toBe(true);
    expect(focus).toHaveBeenCalled();
    fold.remove();
  });
});
