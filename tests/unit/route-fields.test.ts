import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { createRouteFields } from '../../src/tools/route-fields';

const home = { lat: 47.587, lon: -3.029, name: 'La Trinité-sur-Mer' };
const palais = { lat: 47.347, lon: -3.153, name: 'Le Palais' };
const houat = { lat: 47.39, lon: -2.95, name: 'Houat' };
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function make(slots: Parameters<ReturnType<typeof createRouteFields>['set']>[0] = [null, null]) {
  const get = vi.fn(async () => ({ data: { results: [{ name: 'Lorient', latitude: 47.75, longitude: -3.37, admin1: 'Bretagne', country: 'France' }] } }));
  const onChange = vi.fn();
  const ctx = { map: { getCenter: () => ({ lat: 47, lng: -3 }) }, announce: vi.fn(), client: { get } } as unknown as AppContext;
  const f = createRouteFields({ ctx, known: () => ({ canLocate: true, home, favourites: [palais], recent: [] }), onChange, onEditing: vi.fn() });
  f.set(slots);
  document.body.append(f.root);
  const inputs = () => [...f.root.querySelectorAll<HTMLInputElement>('input')];
  const options = () => [...f.root.querySelectorAll<HTMLElement>('[role="option"]')].map((o) => o.textContent);
  const press = (name: string) => [...f.root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name)!.click();
  const key = (i: number, k: string, alt = false) => inputs()[i].dispatchEvent(new KeyboardEvent('keydown', { key: k, altKey: alt, bubbles: true, cancelable: true }));
  const type = async (i: number, text: string) => {
    inputs()[i].focus();
    inputs()[i].value = text;
    inputs()[i].dispatchEvent(new Event('input'));
    await wait(300);
  };
  return { f, get, onChange, inputs, options, press, key, type, names: () => f.slots().map((s) => s?.name ?? null) };
}
afterEach(() => document.body.replaceChildren());

describe('departure and arrival fields', () => {
  it('have names, and suggest my places before anything is typed', () => {
    const t = make();
    expect(t.inputs().map((i) => i.getAttribute('aria-label'))).toEqual(['Départ', 'Arrivée']);
    t.inputs()[0].focus();
    expect(t.options()[0]).toContain('Ma position');
    expect(t.options()[1]).toContain('La Trinité-sur-Mer');
    expect(t.options()[2]).toContain('Le Palais');
    expect(t.options().at(-1)).toContain('Choisir sur la carte');
    expect(t.inputs()[0].getAttribute('aria-expanded')).toBe('true');
    expect(t.get).not.toHaveBeenCalled();
  });

  it('a place typed becomes the arrival, with its name', async () => {
    const t = make([home, null]);
    await t.type(1, 'lorient');
    expect(t.options()[0]).toContain('Bretagne, France');
    t.key(1, 'Enter');
    expect(t.names()).toEqual(['La Trinité-sur-Mer', 'Lorient']);
    expect(t.inputs()[1].value).toBe('Lorient');
    expect(t.onChange).toHaveBeenCalledOnce();
  });

  it('choosing the departure goes on to the empty arrival', () => {
    const t = make();
    t.inputs()[0].focus();
    t.key(0, 'ArrowDown');
    t.key(0, 'ArrowDown');
    t.key(0, 'Enter');
    expect(t.names()).toEqual(['La Trinité-sur-Mer', null]);
    expect(document.activeElement).toBe(t.inputs()[1]);
  });

  it('a tap on the map fills the field being edited, else the first empty one, else adds a step at the end', () => {
    const t = make([null, palais]);
    t.f.tap({ lat: 1, lon: 1 });
    expect(t.f.slots()[0]).toEqual({ lat: 1, lon: 1 });
    t.inputs()[1].focus();
    t.f.tap({ lat: 2, lon: 2 });
    expect(t.f.slots()[1]).toEqual({ lat: 2, lon: 2 });
    t.f.tap({ lat: 3, lon: 3 });
    expect(t.f.slots()).toHaveLength(3);
    expect(t.f.slots()[2]).toEqual({ lat: 3, lon: 3 });
  });

  it('swaps, adds a step before the arrival, moves and removes it', () => {
    const t = make([home, palais]);
    t.press('Inverser le départ et l’arrivée');
    expect(t.names()).toEqual(['Le Palais', 'La Trinité-sur-Mer']);
    t.press('Ajouter une étape');
    expect(t.inputs().map((i) => i.getAttribute('aria-label'))).toEqual(['Départ', 'Étape 1', 'Arrivée']);
    expect(document.activeElement).toBe(t.inputs()[1]);
    t.f.tap(houat);
    expect(t.names()).toEqual(['Le Palais', 'Houat', 'La Trinité-sur-Mer']);
    t.key(1, 'ArrowUp', true);
    expect(t.names()).toEqual(['Houat', 'Le Palais', 'La Trinité-sur-Mer']);
    t.press('Retirer l’étape 1');
    expect(t.names()).toEqual(['Houat', 'La Trinité-sur-Mer']);
  });

  it('a field emptied is a place taken away; text left without a choice is not', async () => {
    const t = make([home, palais]);
    await t.type(0, 'zzz');
    t.inputs()[0].blur();
    await wait(200);
    expect(t.inputs()[0].value).toBe('La Trinité-sur-Mer');
    await t.type(0, '');
    t.inputs()[0].blur();
    await wait(200);
    expect(t.names()).toEqual([null, 'Le Palais']);
  });

  it('says it when the search fails, and keeps my places', async () => {
    const t = make();
    t.get.mockRejectedValue(new Error('offline'));
    await t.type(0, 'palais');
    expect(t.options()[0]).toContain('Le Palais');
    expect(t.f.root.textContent).toContain('La recherche n’a pas abouti');
  });

  it('a refused position is explained, in the field’s place', async () => {
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition: (_ok: unknown, no: (e: unknown) => void) => no({ code: 1, PERMISSION_DENIED: 1 }) } });
    const t = make();
    t.inputs()[0].focus();
    t.key(0, 'Enter');
    await wait();
    expect(t.f.root.querySelector('[role="alert"]')!.textContent).toContain('Localisation refusée');
    expect(t.names()).toEqual([null, null]);
    vi.unstubAllGlobals();
  });

  it('a name found later does not disturb what is being typed', async () => {
    const t = make([{ lat: 1, lon: 1 }, palais]);
    await t.type(1, 'lor');
    t.f.name(0, 'Près de Houat');
    expect(t.inputs()[0].value).toBe('Près de Houat');
    expect(t.inputs()[1].value).toBe('lor');
    expect(document.activeElement).toBe(t.inputs()[1]);
  });

  it('while the position is looked for, a tap on the map is the arrival', async () => {
    let found: (p: unknown) => void = () => undefined;
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition: (ok: (p: unknown) => void) => (found = ok) } });
    const t = make();
    void t.f.locate(0, true);
    t.f.tap(palais);
    expect(t.names()).toEqual([null, 'Le Palais']);
    found({ coords: { latitude: 47.5, longitude: -3 } });
    await wait();
    expect(t.names()).toEqual(['Ma position', 'Le Palais']);
    vi.unstubAllGlobals();
  });
});
