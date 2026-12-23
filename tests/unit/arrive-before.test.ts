import { describe, expect, it, vi } from 'vitest';
import { createArriveBefore, latestText, suggestedArrival } from '../../src/tools/arrive-before';
import type { JudgedOk } from '../../src/tools/routing/departures';
import type { LatestResult } from '../../src/tools/routing/timing';

const at = (d: number, h: number, m = 0) => new Date(2027, 2, d, h, m).getTime();
const flat = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');
const none = (patch: Partial<LatestResult>): LatestResult => ({ found: null, inTime: 0, breaches: [], soonestMs: null, reason: null, ...patch });

describe('suggestedArrival', () => {
  it('six in the evening of the first day the boat can make it', () => {
    expect(suggestedArrival(at(10, 14))).toBe(at(10, 18));
    expect(suggestedArrival(at(10, 17, 30))).toBe(at(11, 18));
  });
});

describe('latestText', () => {
  it('the departure found, the arrival and what is left', () => {
    const found = { departureMs: at(10, 8, 15), etaMs: at(10, 16, 30) } as JudgedOk;
    expect(flat(latestText({ ...none({}), found, inTime: 1 }, at(10, 18), 10))).toBe('Dernier départ dans vos limites : 08:15. Arrivée prévue 16:30, 17:19 avec la marge de 10 %.');
  });
  it('a narrows whose stream is not known is said with the departure, never passed over', () => {
    const found = { departureMs: at(10, 8, 15), etaMs: at(10, 16, 30), passages: [{ name: 'Teignouse', stream: null }, { name: 'Raz de Sein', stream: { kn: 1 } }] } as unknown as JudgedOk;
    expect(flat(latestText({ ...none({}), found, inTime: 1 }, at(10, 18), 0))).toBe('Dernier départ dans vos limites : 08:15. Arrivée prévue 16:30. Sous réserve du courant, non connu de Kornog : Teignouse.');
  });
  it('none in the limits, with what stands in the way', () => {
    const t = flat(latestText(none({ inTime: 40, breaches: ['gate', 'wind'], soonestMs: at(10, 12) }), at(10, 18), 10));
    expect(t).toBe('Aucun départ n’arrive avant 18:00 dans vos limites : heure du passage, vent.');
  });
  it('too soon to be reached: the soonest arrival', () => {
    expect(flat(latestText(none({ soonestMs: at(10, 19, 40) }), at(10, 18), 10))).toBe('Trop tôt : en partant maintenant ou plus tard, vous arrivez au mieux à 19:40, marge de 10 % comprise.');
  });
  it('cannot be worked out: the reason of the calculation', () => {
    expect(latestText(none({ reason: 'Le vent n’est pas connu.' }), at(10, 18), 10)).toContain('Le vent n’est pas connu.');
  });
});

describe('the field', () => {
  it('has a name, a past hour is refused in words, a good one is handed on', () => {
    const onChange = vi.fn();
    const a = createArriveBefore({ now: () => at(10, 12), onChange });
    a.show(at(10, 18));
    expect(a.root.hidden).toBe(false);
    const input = a.root.querySelector('input')!;
    expect(a.root.querySelector('label')!.textContent).toContain('Arriver avant');
    expect(input.value).toBe('2027-03-10T18:00');
    input.value = '2027-03-10T09:00';
    input.dispatchEvent(new Event('change'));
    expect(onChange).not.toHaveBeenCalled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(a.root.textContent).toContain('déjà passée');
    input.value = '2027-03-10T20:00';
    input.dispatchEvent(new Event('change'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(a.byMs()).toBe(at(10, 20));
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    a.hide();
    expect(a.root.hidden).toBe(true);
  });
});
