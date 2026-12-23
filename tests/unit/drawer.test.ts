import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_STATE, Store } from '../../src/state/store';
import { CATEGORY_LABELS, CATEGORY_ORDER } from '../../src/layers/registry';
import { LayerDrawer } from '../../src/ui/drawer';

function build(patch = {}) {
  const store = new Store({ ...DEFAULT_STATE, ...patch });
  const drawer = new LayerDrawer({ store, announce: () => undefined } as never);
  document.body.replaceChildren(drawer.rail, drawer.drawer, drawer.mobileButton);
  return { store, drawer };
}
const chips = () => [...document.querySelectorAll<HTMLButtonElement>('.drawer__chips button')];
const row = (text: string) => [...document.querySelectorAll<HTMLElement>('.drawer .switch, .drawer .drawer__field')].find((e) => e.textContent!.includes(text))!;

describe('layer drawer', () => {
  beforeEach(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined })) as never;
  });

  it('offers every category in the drawer itself, the chart first', () => {
    build();
    expect(chips().map((c) => c.textContent)).toEqual(CATEGORY_ORDER.map((c) => CATEGORY_LABELS[c]));
    expect(chips()[0].textContent).toBe('Carte');
  });

  it('keeps the drawer open on a category and marks it', () => {
    const { store, drawer } = build();
    drawer.setOpen(true);
    chips().find((c) => c.textContent === 'Mer')!.click();
    expect(drawer.drawer.hidden).toBe(false);
    expect(store.get().layer).toBe('waves');
    expect(chips().filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => c.textContent)).toEqual(['Mer']);
  });

  it('follows a layer changed from elsewhere', async () => {
    const { store } = build();
    store.update({ layer: 'chart' });
    await Promise.resolve();
    expect(document.querySelector('.drawer__title')!.textContent).toBe('Carte');
  });

  it('shows the chart’s own options in the chart and the weather ones elsewhere', async () => {
    const { store } = build({ layer: 'chart' });
    expect(row('Profondeurs').hidden).toBe(false);
    for (const w of ['Particules', 'Isolignes']) expect(row(w).hidden).toBe(true);
    store.update({ layer: 'wind' });
    await Promise.resolve();
    expect(row('Profondeurs').hidden).toBe(true);
    expect(row('Particules').hidden).toBe(false);
  });

  it('switches the seamarks of the view shown', () => {
    const { store } = build({ layer: 'chart' });
    const box = row('Balises').querySelector('input')!;
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(store.get()).toMatchObject({ chartSeamarks: false, seamarks: true });
  });
});
