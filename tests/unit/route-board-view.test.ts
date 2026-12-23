import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { fitSize, openBoard, renderBoard, type BoardInput } from '../../src/tools/board-view';
import { openShore, type ShoreContext } from '../../src/tools/shore-view';
import type { PlanLeg } from '../../src/tools/routing/plan';

const at = (h: number, m = 0) => new Date(2026, 11, 17, h, m).getTime();
const flat = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const A = { lat: 48.38, lon: -4.49 };
const M = { lat: 48.33, lon: -4.6 };
const B = { lat: 48.28, lon: -4.6 };
const leg = (i: number, patch: Partial<PlanLeg> = {}): PlanLeg => ({ index: i, from: i ? M : A, to: i ? B : M, distKm: 9.26, cumKm: 9.26 * (i + 1), startMs: at(14 + i), endMs: at(15 + i), durationH: 1, headingDeg: 232.4, twsKn: 12, maxTwsKn: 14, gustKn: 18, twa: 70, side: 'babord', pointOfSail: 'travers', boatKn: 5, alongKn: 5, mode: 'direct', motor: false, motorH: 0, maneuvers: { tacks: 0, gybes: 0 }, lostS: 0, ...patch });
const input = (patch: Partial<BoardInput> = {}): BoardInput => ({
  from: 'Brest', to: 'Camaret', boatName: 'Gwalarn', boatModel: 'First 31.7', legs: [leg(0, { toName: '1a' }), leg(1, { toName: '2' })], nameOf: (l) => ({ 1: 'Brest', 2: 'Camaret' })[l],
  departureMs: at(14), etaMs: at(16), etaMarginMs: at(16, 12), marginPct: 10, distKm: 18.52, light: 'Trajet de jour.', units: { ...DEFAULT_UNITS, speed: 'kt' },
  gates: [{ text: 'Goulet : vous y passez à 14:20.' }], warnings: [{ text: 'Danger : roche.', danger: true }], fetchedAt: at(9), stale: false, models: Promise.resolve(null), nowMs: at(9, 5), ...patch
});

beforeEach(() => {
  localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
});
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('the page taken aboard', () => {
  it('says from, to, boat, hours, and each leg', () => {
    const el = renderBoard(input());
    const t = flat(el.textContent);
    expect(t).toContain('Brest → Camaret');
    expect(t).toContain('Gwalarn (First 31.7)');
    expect(t).toContain('Route vraie');
    const rows = [...el.querySelectorAll('tbody tr')].map((r) => flat(r.textContent));
    expect(rows[0]).toMatch(/^1 Brest ?14:00/);
    // No map on paper: a turn without a name gives its position
    expect(rows[1]).toMatch(/^1a 48° 19,80′ N 004° 36,00′ O ?15:00 ?232° ?5,0 ?12\/18 ?au travers, Bb/);
    expect(rows[2]).toMatch(/^2 Camaret ?16:00/);
    expect(t).toContain('Goulet : vous y passez à 14:20.');
    expect(t).toContain('Danger : roche.');
  });
  it('a boat nobody chose is not on the first line, the profile of the times is said at the foot', () => {
    const el = renderBoard(input({ boatKnown: false, boatName: '', boatModel: 'Croiseur 36 pieds' }));
    expect(flat(el.querySelector('header')!.textContent)).not.toMatch(/Croiseur| · $/);
    expect(flat(el.textContent)).toContain('Durées calculées pour un profil par défaut (Croiseur 36 pieds) : aucun bateau n’a été choisi.');
  });
  it('gives the tides of both ends, and says when to renew the forecast', () => {
    const el = renderBoard(input());
    expect(flat(el.querySelector('.board__tides')?.textContent)).toMatch(/Départ, marée de Brest.*PM \d\d:\d\d.*BM \d\d:\d\d.*Arrivée, marée de/);
    expect(flat(el.querySelector('.board__expiry')?.textContent)).toMatch(/^Prévision à renouveler après jeu\. 17.*15:00/);
    expect(flat(el.querySelector('.board__rescue')?.textContent)).toBe('VHF 16 · CROSS 196');
  });
  it('nothing on tides away from a port, no 196 away from France, unknown gusts said', () => {
    const [a, b] = [{ lat: 50.35, lon: -4.14 }, { lat: 50.2, lon: -3.8 }];
    const el = renderBoard(input({ legs: [leg(0, { from: a, to: b, gustKn: null, toName: '2' })], gates: [], warnings: [] }));
    expect(el.querySelector('.board__tides')).toBeNull();
    expect(el.querySelector('.board__passes')).toBeNull();
    expect(el.textContent).not.toMatch(/196|CROSS/);
    expect(flat(el.textContent)).toContain('12/?');
  });
  it('names the model once known, and says so when it is not', async () => {
    const el = renderBoard(input({ models: Promise.resolve('AROME (run 17/12, 03 UTC)') }));
    expect(flat(el.querySelector('.board__model')?.textContent)).toContain('modèle et run non connus');
    await Promise.resolve();
    expect(flat(el.querySelector('.board__model')?.textContent)).toContain('AROME (run 17/12, 03 UTC)');
  });
  it('never reads a name as HTML', () => {
    const el = renderBoard(input({ from: '<img src=x>', boatName: '<b>x</b>' }));
    expect(el.querySelector('img, b')).toBeNull();
    expect(el.textContent).toContain('<img src=x>');
  });
  it('an old copy and a forecast to renew before leaving are said', () => {
    expect(flat(renderBoard(input({ stale: true, nowMs: at(20) })).textContent)).toMatch(/déjà dépassée.*copie hors ligne/);
    expect(flat(renderBoard(input({ fetchedAt: at(2) , nowMs: at(3) })).textContent)).toContain('avant votre départ');
  });
  it('takes the largest size that fits the sheet, never under the readable one', () => {
    expect(fitSize(() => 0)).toBe(3.4);
    const k = fitSize((v) => v * 500);
    expect(k).toBeGreaterThan(2.8);
    expect(k).toBeLessThanOrEqual(2.86);
    expect(fitSize((k) => k * 9000)).toBe(2);
  });
  it('is on the page only while it is open', () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    openBoard(input(), null);
    expect(document.querySelector('.board-print .board')).not.toBeNull();
    expect(document.documentElement.classList.contains('has-board')).toBe(true);
    [...document.querySelectorAll('button')].find((b) => /Imprimer/.test(b.textContent!))!.click();
    expect(print).toHaveBeenCalledOnce();
    document.querySelector('dialog')!.close();
    expect(document.querySelector('.board')).toBeNull();
    expect(document.documentElement.classList.contains('has-board')).toBe(false);
  });
});

describe('telling someone ashore', () => {
  const ctx = (patch: Partial<ShoreContext> = {}): ShoreContext => ({ model: 'First 31.7', from: 'Brest', to: 'Camaret', stops: 0, departureMs: at(14), etaMs: at(16), points: [A, B], url: 'https://kornog.test/?r=1', ...patch });
  const field = (label: RegExp) => [...document.querySelectorAll('label')].find((l) => label.test(l.textContent!))!.querySelector('input')!;
  const type = (el: HTMLInputElement, v: string) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  const shown = () => flat(document.querySelector('.shore__text')!.textContent);

  it('proposes the arrival plus three hours, and follows what is typed', () => {
    openShore(ctx(), null);
    expect(field(/Sans nouvelles/).value).toBe('2026-12-17T19:00');
    type(field(/Qui/), 'Ronan');
    type(field(/bateau/), 'Gwalarn');
    type(field(/Sans nouvelles/), '2026-12-17T21:30');
    expect(shown()).toMatch(/À bord : Ronan.*Gwalarn \(First 31\.7\).*à 21:30, appelle le CROSS au 196/);
    expect(document.body.textContent).toContain('Kornog n’envoie rien');
  });
  it('keeps the names on the device, out of the link', () => {
    openShore(ctx(), null);
    type(field(/Qui/), 'Ronan');
    expect(/https:\S+/.exec(document.querySelector('.shore__text')!.textContent!)![0]).toBe('https://kornog.test/?r=1');
    document.querySelector('dialog')!.close();
    openShore(ctx(), null);
    expect(field(/Qui/).value).toBe('Ronan');
  });
  it('refuses an hour before the arrival, or none', () => {
    openShore(ctx(), null);
    const send = [...document.querySelectorAll('button')].find((b) => /Copier/.test(b.textContent!))!;
    for (const v of ['2026-12-17T15:00', '']) {
      type(field(/Sans nouvelles/), v);
      expect(send.disabled).toBe(true);
      expect(flat(document.querySelector('.shore__error')!.textContent)).toContain('après l’arrivée');
    }
  });
  it('copies the text as shown', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const c = ctx({ url: null });
    openShore(c, null);
    expect(document.body.textContent).toContain('Le lien de la route n’est pas joint');
    [...document.querySelectorAll('button')].find((b) => /Copier/.test(b.textContent!))!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(document.querySelector('.shore__text')!.textContent));
    await vi.waitFor(() => expect(flat(document.querySelector('.shore__said')!.textContent)).toContain('Texte copié'));
  });
});
