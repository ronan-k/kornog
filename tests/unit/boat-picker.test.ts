import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadPolarPrefs, profilePolar } from '../../src/tools/polars';
import { routingCaution } from '../../src/tools/route';
import { assumptions } from '../../src/tools/routing/plan';

const wind = [6, 8];
const row = (brand: string, model: string, loa: number, count: number) => [brand, model, loa, 2000, 2004, count, [43, 41], [350, 426], [144, 148], [380, 479], Array.from({ length: 8 }, () => [500, 600])];
const FILE = { v: 1, twa: [52, 60, 75, 90, 110, 120, 135, 150], tws: wind, boats: [row('Beneteau', 'First 31.7', 9.61, 183), row('J/Boats', 'J/109', 10.76, 117), row('J/Boats', 'J/80', 8.03, 131), row('Nitro', 'Nitro 80', 8, 2)] };

const map = new Map<string, string>();
beforeEach(() => {
  map.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) });
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')); };
});
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const settle = () => new Promise((r) => setTimeout(r, 5));
const open = async (get: () => Promise<Response> = async () => new Response(JSON.stringify(FILE))) => {
  const changed = vi.fn();
  // The list is read once per page: each test is a new page
  vi.resetModules();
  const { openBoatPicker } = await import('../../src/tools/boat-picker');
  openBoatPicker({ announce: () => undefined, onChange: changed, get });
  await settle();
  const d = document.querySelector('dialog')!;
  const type = async (q: string) => {
    const i = d.querySelector<HTMLInputElement>('input[type=search]')!;
    i.value = q;
    i.dispatchEvent(new Event('input'));
    await settle();
  };
  const names = () => [...d.querySelectorAll('.boats__name')].filter((n) => !n.closest('[hidden]')).map((n) => n.textContent);
  return { d, type, names, changed };
};

describe('choosing my boat', () => {
  it('finds a model while typing and makes it « Mon bateau », shared through the stored preferences', async () => {
    const { d, type, names, changed } = await open();
    await type('j109');
    expect(names()[0]).toBe('J/109');
    expect(d.textContent).toContain('117 bateaux');
    d.querySelector<HTMLButtonElement>('.boats__results .boats__row')!.click();
    expect(profilePolar(loadPolarPrefs()).label).toBe('J/109');
    expect(changed).toHaveBeenCalledOnce();
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('puts the last boat used on top, the generic ones and the file at the bottom', async () => {
    const first = await open();
    await first.type('j80');
    first.d.querySelector<HTMLButtonElement>('.boats__results .boats__row')!.click();
    const { d } = await open();
    const text = d.textContent!;
    expect(text.indexOf('Derniers bateaux')).toBeGreaterThan(-1);
    expect(text.indexOf('Derniers bateaux')).toBeLessThan(text.indexOf('Beneteau'));
    expect(text.indexOf('Beneteau')).toBeLessThan(text.indexOf('Croiseur 36 pieds'));
    expect(text.indexOf('Croiseur 36 pieds')).toBeLessThan(text.indexOf('Importer un fichier'));
    expect(d.querySelector('[aria-pressed="true"]')!.textContent).toContain('J/80');
  });

  it('shows the common builders first and folds the others away, so the end of the list stays near', async () => {
    const many = { ...FILE, boats: [...FILE.boats, ...Array.from({ length: 30 }, (_, i) => row(`Chantier ${String(i).padStart(2, '0')}`, `C${i}`, 9, 3))] };
    const { d } = await open(async () => new Response(JSON.stringify(many)));
    const common = [...d.querySelectorAll('.boats__brands > .boats__brand > summary')].map((s) => s.textContent);
    expect(common.some((t) => t!.startsWith('J/Boats'))).toBe(true);
    expect(common.length).toBeLessThanOrEqual(16);
    expect(d.textContent).toContain('Autres chantiers');
  });

  it('says when a model rests on very few boats, and when nothing is found', async () => {
    const { d, type } = await open();
    await type('nitro');
    expect(d.textContent).toContain('2 bateaux seulement');
    await type('caparos');
    expect(d.textContent).toContain('Aucun modèle trouvé pour « caparos »');
  });

  it('keeps the known boats usable when the list cannot be read', async () => {
    const { d, changed } = await open(async () => { throw new Error('offline'); });
    expect(d.textContent).toContain('La liste des modèles n’a pas pu être lue');
    [...d.querySelectorAll<HTMLButtonElement>('.boats__row')].find((b) => b.textContent!.includes('Croiseur 30 pieds'))!.click();
    expect(changed).toHaveBeenCalled();
    expect(loadPolarPrefs().profile).toBe('croiseur-30');
  });

  it('sets the efficiency by the crew and says whose speeds these are', async () => {
    const { d } = await open();
    const race = [...d.querySelectorAll<HTMLInputElement>('input[type=radio]')].find((i) => i.value === 'race')!;
    race.click();
    expect(loadPolarPrefs().efficiency).toBeCloseTo(0.95, 5);
    expect(d.textContent).toContain('ORC');
    expect(d.textContent).toContain('bien mené');
  });

  it('the file button speaks the language of the page', async () => {
    const { d } = await open();
    const input = d.querySelector<HTMLInputElement>('input[type=file]')!;
    expect(input.classList.contains('sr-only') || input.hidden).toBe(true);
    expect([...d.querySelectorAll('button')].some((b) => b.textContent!.includes('Importer un fichier'))).toBe(true);
  });
});

describe('what is said of the polar', () => {
  it('a boat chosen by model is neither generic nor imported', () => {
    expect(routingCaution('model')).toContain('polaire ORC du modèle');
    expect(routingCaution('model')).not.toContain('génériques');
    expect(routingCaution(false)).toContain('polaires génériques');
  });

  it('the assumptions name the certificates', () => {
    const prefs = loadPolarPrefs();
    const rows = assumptions({ units: { speed: 'kt' } as never, calc: 'polar', profileLabel: 'J/109', imported: false, modelBoats: 117, edited: false, settings: prefs, marginPct: 0, stepMin: 60, fetchedAt: 0, stale: false, coast: { status: 'avoided' } } as never);
    expect(rows.find((r) => r.label === 'Polaire')!.value).toContain('médiane des certificats ORC de 117 bateaux');
  });
});
