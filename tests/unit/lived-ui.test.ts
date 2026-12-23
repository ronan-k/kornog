import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { DEFAULT_UNITS } from '../../src/data/units';
import type { LivedSample } from '../../src/tools/lived';
import { livedOn } from '../../src/tools/lived-apply';
import { LIVED_KEY } from '../../src/tools/lived-store';
import { connectLived, createLivedPanel } from '../../src/tools/lived-ui';
import { boatButton, openBoatPicker } from '../../src/tools/boat-picker';
import { BUILTIN_POLARS, chooseBoat, defaultPrefs, loadPolarPrefs, polarSpeed, savePolarPrefs } from '../../src/tools/polars';

const HOUR = 3_600_000;
const boat = { ...BUILTIN_POLARS[1], id: 'orc:test', label: 'Essai 36', boats: 12 };
const now = Date.now();
/** A sail of `min` minutes on a beam reach in 12 kn from the west, at this share of the polar. */
const sail = (daysAgo: number, share: number, min: number, more: Partial<LivedSample> = {}): LivedSample[] =>
  Array.from({ length: min / 5 }, (_, i) => ({ t: now - daysAgo * 24 * HOUR + i * 300_000, s: 300, kn: polarSpeed(boat, 90, 12) * share, cog: 0, boat: boat.id, wind: { kn: 12, from: 270 }, current: { kn: 0, to: 0 }, ...more }));
const store = (...s: LivedSample[][]) => localStorage.setItem(LIVED_KEY, JSON.stringify({ since: 0, samples: s.flat() }));
const get = vi.fn();
const text = (e: Element) => e.textContent!.replace(/[\u00a0\u202f]/g, ' ');
const offline = async (): Promise<Response> => {
  throw new Error('offline');
};

beforeEach(() => {
  localStorage.clear();
  savePolarPrefs(chooseBoat(defaultPrefs(), boat));
  get.mockReset().mockRejectedValue(new Error('offline'));
  connectLived({ client: { get }, settings: { get: () => ({ units: { ...DEFAULT_UNITS, speed: 'kt' } }) } } as unknown as AppContext);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')); };
});
afterEach(() => document.body.replaceChildren());

const press = (root: Element, t: RegExp) => [...root.querySelectorAll('button')].find((b) => t.test(text(b)))!.click();
const panel = () => {
  const p = createLivedPanel({ announce: () => undefined, onChange: (next) => savePolarPrefs(next) });
  document.body.append(p.root);
  return { p, click: (t: RegExp) => press(p.root, t) };
};
const settle = () => new Promise((r) => setTimeout(r, 5));

describe('the measured speed in « Mon bateau »', () => {
  it('says the figure, its sample and its limits, and applies it and comes back in one tap each', () => {
    store(sail(9, 0.86, 45), sail(6, 0.86, 45), sail(3, 0.86, 40));
    const { p, click } = panel();
    expect(text(p.root)).toContain('Au travers, 8 à 14 nd : 86 % du certificat');
    expect(text(p.root)).toContain('3 sorties, 2 h 10');
    expect(text(p.root)).toContain('vent prévu');
    click(/Appliquer à tous les calculs/);
    expect(livedOn(loadPolarPrefs())).toBe(true);
    expect(text(p.root)).toContain('Appliquée à tous les calculs');
    click(/Revenir/);
    expect(livedOn(loadPolarPrefs())).toBe(false);
    expect(loadPolarPrefs().efficiency).toBe(0.85);
  });

  it('says what is missing instead of a figure, and offers nothing to apply', () => {
    store(sail(6, 0.86, 30), sail(3, 0.86, 10));
    const { p } = panel();
    expect(text(p.root)).toContain('Au travers, 8 à 14 nd : encore 1 sortie et 20 min');
    expect(text(p.root)).not.toContain('% du certificat');
    expect(text(p.root)).not.toContain('Appliquer');
  });

  it('asks before counting on more than the certificate', () => {
    store(sail(9, 1.07, 45), sail(6, 1.07, 45), sail(3, 1.07, 40));
    const { p, click } = panel();
    click(/Appliquer/);
    expect(livedOn(loadPolarPrefs())).toBe(false);
    expect(text(p.root)).toContain('plus vite que le certificat');
    click(/Rester à 100 %/);
    expect(loadPolarPrefs().lived!.cells[1][0]).toBe(1);
    click(/Revenir/);
    click(/Appliquer/);
    click(/Compter 107 %/);
    expect(loadPolarPrefs().lived!.cells[1][0]).toBe(1.07);
  });

  it('offers to update once new sails have moved the figure', () => {
    store(sail(9, 0.86, 45), sail(6, 0.86, 45), sail(3, 0.86, 40));
    panel().click(/Appliquer/);
    store(sail(9, 0.8, 45), sail(6, 0.8, 45), sail(3, 0.8, 40));
    const { p, click } = panel();
    click(/Mettre à jour/);
    expect(loadPolarPrefs().lived!.cells[1][0]).toBe(0.8);
    expect(text(p.root)).not.toContain('Mettre à jour');
    expect(loadPolarPrefs().lived!.before.efficiency).toBe(0.85);
  });

  it('does not mix boats, and says so', () => {
    store(sail(9, 0.86, 45), sail(6, 0.86, 45), sail(3, 0.86, 40, { boat: 'sport-25' }), sail(2, 0.86, 40, { boat: null }));
    const { p } = panel();
    expect(text(p.root)).toContain('3 sorties, 2 h 10');
    expect(text(p.root)).toContain('1 sortie avec un autre bateau');
    // A sail recorded before any boat was chosen moves the figure: told beside it, not in the fold
    expect(text(p.root.querySelector('.lived__unsure')!)).toContain('1 sortie enregistrée sans bateau choisi');
  });

  it('says when the stream was unknown and when the sails disagree', () => {
    store(sail(9, 0.7, 45, { current: null }), sail(6, 0.86, 45, { current: null }), sail(3, 0.95, 40));
    const { p } = panel();
    expect(text(p.root)).toContain('courant inconnu');
    expect(text(p.root)).toContain('de 70 à 95 % selon les sorties');
  });

  it('says that the wind could not be read, and tries again on request', async () => {
    store(sail(9, 0.86, 45, { wind: undefined, current: undefined, near: [47.3, -3.4] }));
    const { p, click } = panel();
    await settle();
    expect(text(p.root)).toContain('il faut une connexion');
    const calls = get.mock.calls.length;
    click(/Réessayer/);
    await settle();
    expect(get.mock.calls.length).toBeGreaterThan(calls);
  });

  it('tells a newcomer how to get there, in one sentence', () => {
    const { p } = panel();
    expect(text(p.root)).toContain('Journal de bord');
    expect(p.root.querySelectorAll('button')).toHaveLength(0);
  });

  it('gives way to the crew chosen in the picker, and shows on the boat button', () => {
    store(sail(9, 0.86, 45), sail(6, 0.86, 45), sail(3, 0.86, 40));
    const b = boatButton({ announce: () => undefined, onChange: () => undefined, get: offline });
    document.body.append(b.root);
    openBoatPicker({ announce: () => undefined, onChange: () => b.refresh(), get: offline });
    const d = document.querySelector('dialog')!;
    press(d, /Appliquer/);
    expect(text(b.root)).toContain('vitesse mesurée');
    expect(d.querySelectorAll('.boats__crew input:checked')).toHaveLength(0);
    const cruise = d.querySelector<HTMLInputElement>('.boats__crew input[value=cruise]')!;
    cruise.checked = true;
    cruise.dispatchEvent(new Event('change'));
    expect(livedOn(loadPolarPrefs())).toBe(false);
    expect(loadPolarPrefs().efficiency).toBe(0.75);
    expect(text(d)).toContain('Appliquer à tous les calculs');
  });
});
