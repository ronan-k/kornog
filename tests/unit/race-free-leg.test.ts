/** « Bord » without a mark: what is known is shown against the wind, and the missing mark is said. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { fromLocal, MS_PER_KN, polar } from '../../src/race/plane';
import { emptyRace, RACE_KEY } from '../../src/race/store';
import { mountRace, type Race } from '../../src/race/ui-race';
import { LivePosition } from '../../src/tools/position';

const NOW = Date.UTC(2026, 6, 14, 12);
const O = { lat: 47.55, lon: -3 };

let race: Race | null = null;
/** `sail` goes on at 5 knots on a course. */
function mount(source: 'manual' | 'forecast' | null = 'manual', twsKn: number | null = 12) {
  localStorage.setItem(RACE_KEY, JSON.stringify({ ...emptyRace(), wind: source && { twd: 0, twsKn, sigma: 5, source, at: NOW } }));
  const watches = new Map<number, PositionCallback>();
  let id = 0;
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: () => undefined, watchPosition: (ok: PositionCallback) => (watches.set(++id, ok), id), clearWatch: (i: number) => watches.delete(i) } });
  const ctx = { store: { get: () => ({ ...O }), update: () => undefined }, settings: { reducedMotion: () => true }, client: { get: () => new Promise(() => undefined) }, notices: { show: () => undefined, dismiss: () => undefined }, loading: { begin: () => undefined, end: () => undefined }, announce: () => undefined, activeTool: null, map: null } as unknown as AppContext;
  race = mountRace(ctx, new LivePosition(ctx, null), null);
  race.open();
  const $ = (testId: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)].at(-1)!;
  const sail = async (cog: number, seconds = 8) => {
    for (let s = 1; s <= seconds; s++) {
      await vi.advanceTimersByTimeAsync(1000);
      const p = fromLocal(O, polar(cog, s * 5 * MS_PER_KN));
      for (const ok of [...watches.values()]) ok({ timestamp: Date.now(), coords: { latitude: p.lat, longitude: p.lon, accuracy: 4, speed: 5 * MS_PER_KN, heading: cog } } as GeolocationPosition);
    }
    await vi.advanceTimersByTimeAsync(300);
  };
  $('race-tab-leg').click();
  const cell = (id: string) => $(id).closest<HTMLElement>('.race-num')!;
  const text = (id: string) => cell(id).textContent!.replace(/\s/g, ' ');
  const note = () => document.querySelector('.race-leg__say .race-note')!.textContent!.replace(/\s/g, ' ');
  return { $, sail, cell, text, note };
}
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  localStorage.clear();
});
afterEach(() => {
  race?.close();
  race = null;
  vi.clearAllTimers();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('« Bord » without a mark', () => {
  it('close-hauled: speed, wind angle, VMG to the wind and the polar target', async () => {
    const p = mount();
    await p.sail(45);
    expect(p.$('race-leg-mark').textContent).toBe('Pas de marque');
    expect(p.text('race-speed')).toMatch(/^Vitesse fond5,0 ?ndcible \d,\d$/);
    expect(p.text('race-twa')).toMatch(/^Angle au vent45 ?°/);
    // 5 kn x cos 45
    expect(p.text('race-vmg')).toMatch(/^VMG au vent3,5 ?nd/);
    expect(p.text('race-percent')).toMatch(/^De la cible\d+ ?%/);
    expect(p.note()).toBe('Aucun parcours : chiffres par rapport au vent. Posez les marques dans l’onglet Parcours.');
    // Nothing leads to a mark: no empty cells for it
    expect(p.cell('race-to-mark').hidden).toBe(true);
    expect(p.cell('race-layline').hidden).toBe(true);
  });

  it('closer to the wind than any boat sails: no praise, and the wind to check once it lasts', async () => {
    const p = mount('forecast');
    // Long enough for a tack: nothing is said
    await p.sail(12);
    expect(p.text('race-twa')).toMatch(/^Angle au vent prévu12/);
    expect(p.text('race-percent')).toMatch(/^De la cible—/);
    expect(p.cell('race-percent').dataset.tone ?? 'plain').toBe('plain');
    expect(p.note()).toMatch(/^Aucun parcours/);
    await p.sail(12, 20);
    expect(p.note()).toBe('À 12° du vent, on n’avance pas à la voile : au moteur, ou vent à corriger (onglet Vent).');
    await p.sail(45, 20);
    expect(p.note()).toMatch(/^Aucun parcours/);
    expect(p.text('race-percent')).toMatch(/^De la cible\d+ ?%/);
  });

  it('« Effacer la ligne » is there once a line has an end', async () => {
    const p = mount();
    const erase = () => [...document.querySelectorAll<HTMLElement>('.race-view--start button')].find((b) => b.textContent!.includes('Effacer la ligne'))!;
    p.$('race-tab-start').click();
    await p.sail(45);
    expect(erase().hidden).toBe(true);
    p.$('race-ping-pin').click();
    await vi.advanceTimersByTimeAsync(300);
    expect(erase().hidden).toBe(false);
  });

  it('away from the wind the VMG is the downwind one', async () => {
    const p = mount();
    await p.sail(150);
    expect(p.text('race-vmg')).toMatch(/^VMG portant4,3 ?nd/);
    expect(p.text('race-twa')).toMatch(/150/);
  });

  it('a forecast wind is told as such', async () => {
    const p = mount('forecast');
    await p.sail(45);
    expect(p.text('race-twa')).toMatch(/^Angle au vent prévu45/);
    expect(p.note()).toBe('Aucun parcours : chiffres par rapport au vent prévu, non mesuré. Posez les marques dans l’onglet Parcours.');
  });

  it('no strength: angle and VMG, no target; no wind: only the speed, and what to do', async () => {
    const p = mount('manual', null);
    await p.sail(45);
    expect(p.text('race-vmg')).toMatch(/3,5/);
    expect(p.text('race-percent')).toBe('De la cible—');
    expect(p.text('race-speed')).not.toContain('cible');
    race?.close();
    document.body.replaceChildren();
    const q = mount(null);
    await q.sail(45);
    expect(q.text('race-speed')).toMatch(/5,0/);
    expect(q.text('race-twa')).toBe('Angle au vent—');
    expect(q.note()).toBe('Aucun parcours et vent inconnu. Donnez le vent (onglet Vent) pour avoir l’angle et la VMG.');
  });
});
