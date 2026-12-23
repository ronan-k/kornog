// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UNITS, type UnitPrefs } from '../../src/data/units';
import { createSillCard, sillLine } from '../../src/panels/sill-view';
import { loadSill, saveSill } from '../../src/tools/sill';

const MALO = { lat: 48.64, lon: -2.03 };
const ZONE = 'Europe/Paris';
/** Wednesday 23 December 2026, 11:00 in Paris: springs, low water around 13:00, high around 18:40. */
const NOW = Date.parse('2026-12-23T10:00:00Z');
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const ctx = (units: UnitPrefs = DEFAULT_UNITS) => ({ settings: { get: () => ({ units }) }, announce: vi.fn() }) as never;
const card = (place = MALO, units?: UnitPrefs) => {
  const c = createSillCard(ctx(units), place);
  c.draw(ZONE);
  document.body.replaceChildren(c.el);
  return c.el;
};
const input = (el: HTMLElement, name: string) => el.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const fill = (el: HTMLElement, values: Record<string, string>) => {
  for (const [k, v] of Object.entries(values)) input(el, k).value = v;
  el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  localStorage.clear();
});
afterEach(() => void vi.useRealTimers());

describe('the sill in the tide tab', () => {
  it('starts as one closed fold, with the draught of the anchor tool offered and its store untouched', () => {
    const stored = JSON.stringify({ draught: '1,8', bow: '1,2' });
    localStorage.setItem('kornog.anchor-boat.v1', stored);
    const el = card();
    expect(el.querySelector('details')!.open).toBe(false);
    expect(text(el.querySelector('summary'))).toBe('Passer un seuil ou flotter à l’échouage : à quelle heure ?');
    expect(input(el, 'draught').value).toBe('1,8');
    expect(text(el.querySelector('form'))).toMatch(/reprise de l’outil Mouillage/);
    expect(input(el, 'sill').value).toBe('');
    fill(el, { sill: '4', draught: '2', margin: '0,5' });
    expect(localStorage.getItem('kornog.anchor-boat.v1')).toBe(stored);
  });

  it('says when, for today then the days shown, what is counted and what is not known', () => {
    const el = card();
    fill(el, { sill: '4', draught: '1,8', margin: '0,5' });
    expect(loadSill(MALO.lat, MALO.lon)).toEqual({ sill: 4, draught: 1.8, margin: 0.5 });
    expect(text(el.querySelector('.sill__answer'))).toMatch(/^Vous passez de 1[5-7]:\d\d à 2[0-2]:\d\d\.$/);
    const days = [...el.querySelectorAll('.sill__days li')].map(text);
    expect(days[0]).toMatch(/^jeu\. 24 0\d:\d\d à \d\d:\d\d, 1\d:\d\d à 2\d:\d\d$/);
    expect(days[1]).toMatch(/^ven\. 25 /);
    expect(days).toHaveLength(2);
    expect(text(el)).toMatch(/Ces heures comptent déjà l’erreur de la marée du port : 30 cm et \d+ min\./);
    expect(text(el)).toMatch(/annuaire des marées du Shom/);
    expect(text(el)).toMatch(/Kornog ne connaît ni les portes ni les heures d’écluse/);
    expect(el.querySelector('details')!.open).toBe(false);
    expect(document.activeElement).toBe(el.querySelector('h3'));
  });

  it('says until when while the way is open, and names the next day', () => {
    vi.setSystemTime(Date.parse('2026-12-23T18:00:00Z'));
    saveSill(MALO.lat, MALO.lon, { sill: 4, draught: 1.8, margin: 0.5 });
    expect(text(card().querySelector('.sill__answer'))).toMatch(/^Vous passez jusqu’à 2[0-2]:\d\d\.$/);
    vi.setSystemTime(Date.parse('2026-12-23T22:30:00Z'));
    expect(text(card().querySelector('.sill__answer'))).toMatch(/^Vous passez demain de 0\d:\d\d à \d\d:\d\d\.$/);
  });

  it('never and always are said in full, with the figures', () => {
    saveSill(MALO.lat, MALO.lon, { sill: 12, draught: 2, margin: 0.5 });
    expect(text(card().querySelector('.sill__answer'))).toMatch(/^Vous ne passez pas d’ici ven\. 25 au soir : il faut 14,5 m d’eau au-dessus du zéro des cartes, la marée prévue monte à 12,\d m au plus\.$/);
    saveSill(MALO.lat, MALO.lon, { sill: -5, draught: 2, margin: 0.5 });
    expect(text(card().querySelector('.sill__answer'))).toMatch(/^Vous passez à toute heure d’ici ven\. 25 au soir : même au plus bas, il reste au moins \d,\d m sous la quille\.$/);
  });

  it('has no form where no port tide is known, only the reason', () => {
    const far = card({ lat: 43.3, lon: -30 });
    expect(far.querySelector('form')).toBeNull();
    expect(text(far)).toMatch(/Aucun port de marée connu à moins de 15 km/);
    expect(text(card({ lat: 48.5, lon: -1.98 }))).toMatch(/barrage/);
  });

  it('names each mistake beside its field, keeps what was typed and goes to the first one', () => {
    const el = card();
    fill(el, { sill: '', draught: 'deux', margin: '9' });
    const errors = [...el.querySelectorAll('.sill__error:not([hidden])')].map(text);
    expect(errors).toEqual(['Indiquez la hauteur du seuil ou du fond.', 'Indiquez le tirant d’eau en chiffres.', 'La marge va de 0 à 5 m.']);
    expect(document.activeElement).toBe(input(el, 'sill'));
    expect(input(el, 'sill').getAttribute('aria-invalid')).toBe('true');
    expect(input(el, 'draught').value).toBe('deux');
    expect(loadSill(MALO.lat, MALO.lon)).toBeNull();
  });

  it('takes a depth below datum from the box, a minus sign too, and feet when they are the unit', () => {
    let el = card();
    input(el, 'below').checked = true;
    fill(el, { sill: '0,5', draught: '1.8', margin: '0,3' });
    expect(loadSill(MALO.lat, MALO.lon)!.sill).toBe(-0.5);
    el = card();
    expect(input(el, 'below').checked).toBe(true);
    expect(input(el, 'sill').value).toBe('0,5');
    input(el, 'below').checked = false;
    fill(el, { sill: '−1', draught: '1.8', margin: '0,3' });
    expect(loadSill(MALO.lat, MALO.lon)!.sill).toBe(-1);
    localStorage.clear();
    el = card(MALO, { ...DEFAULT_UNITS, length: 'ft' });
    fill(el, { sill: '10', draught: '6', margin: '1' });
    expect(loadSill(MALO.lat, MALO.lon)!.sill).toBeCloseTo(3.05, 2);
  });

  it('forgets the sill on request', () => {
    saveSill(MALO.lat, MALO.lon, { sill: 4, draught: 1.8, margin: 0.5 });
    const el = card();
    [...el.querySelectorAll('button')].find((b) => /Oublier/.test(b.textContent!))!.click();
    expect(loadSill(MALO.lat, MALO.lon)).toBeNull();
    expect(el.querySelector('.sill__answer')).toBeNull();
    expect(input(el, 'sill').value).toBe('');
  });
});

describe('the sill on the home card', () => {
  it('is absent until a height was typed, then one line and its caution', () => {
    expect(sillLine(ctx(), MALO, ZONE)).toBeNull();
    saveSill(MALO.lat, MALO.lon, { sill: 4, draught: 1.8, margin: 0.5 });
    const t = text(sillLine(ctx(), MALO, ZONE));
    expect(t).toMatch(/^Seuil : vous passez de 1\d:\d\d à 2\d:\d\d, puis demain de 0\d:\d\d à \d\d:\d\d\./);
    expect(t).toMatch(/Calcul sur la marée prévue, erreur comptée : à vérifier/);
  });
});
