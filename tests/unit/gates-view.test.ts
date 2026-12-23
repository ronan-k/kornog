import { describe, expect, it, vi } from 'vitest';
import { TIDE_GATES } from '../../src/data/tide-gates';
import { gateText, renderGates } from '../../src/tools/gates-view';
import type { GateCrossing } from '../../src/tools/routing/gates';
import type { PassageCrossing } from '../../src/tools/routing/passages';
import type { JudgedOk } from '../../src/tools/routing/departures';

const MIN = 60_000;
const at = (h: number, m: number) => new Date(2027, 2, 10, h, m).getTime();
const RAZ = TIDE_GATES[0];
const raz = (patch: Partial<GateCrossing> = {}): GateCrossing => ({ gate: RAZ, way: 0, atMs: at(14, 20), state: 'against', window: { fromMs: at(11, 40), toMs: at(12, 30) }, ...patch });
const met = (patch: Partial<PassageCrossing> = {}): PassageCrossing => ({ name: 'Raz de Sein', fromMs: at(13, 50), toMs: at(14, 50), stream: { kn: 3.1, way: 'against', turnMs: null }, against: true, windAgainst: false, across: false, ...patch });
const flat = (s: string | null | undefined) => (s ?? '').replace(/[\u00a0\u202f]/g, ' ').replace(/\s+/g, ' ').trim();
const say = (c: GateCrossing, p: PassageCrossing | undefined = met()) => flat(gateText(c, p));

describe('one line per pass', () => {
  it('the hour of passage, the stream, and when to pass', () => {
    expect(say(raz())).toBe('Raz de Sein : vous y passez à 14:20, courant contre vous (3,1 nd). Passez entre 11:40 et 12:30.');
  });
  it('the right hour', () => {
    expect(say(raz({ atMs: at(12, 5), state: 'good' }), met({ against: false, stream: { kn: 1.4, way: 'with', turnMs: null } }))).toBe('Raz de Sein : vous y passez à 12:05, bonne heure de marée (de 11:40 à 12:30). Courant 1,4 nd portant.');
  });
  it('the right hour of the tide is not a good passage when the wind blows against the stream', () => {
    const t = say(raz({ atMs: at(12, 5), state: 'good' }), met({ against: false, windAgainst: true, stream: { kn: 2.4, way: 'with', turnMs: null } }));
    expect(t).toContain('Mais vent prévu contre le courant : mer dure.');
  });
  it('at the hour of the tide, but swept across: never called good', () => {
    const t = say(raz({ atMs: at(12, 5), state: 'good' }), met({ against: false, across: true, stream: { kn: 3.4, way: 'across', turnMs: null } }));
    expect(t).toContain('mais courant de travers trop fort pour votre vitesse (3,4 nd)');
    expect(t).not.toContain('bonne');
  });
  it('at the hour of the tide, across a stream of more than half the speed of the boat: the least bad hour, with the figure', () => {
    const c = raz({ atMs: at(12, 5), state: 'good' });
    const p = met({ against: false, driftKn: 5.3, stream: { kn: 5.3, way: 'across', turnMs: null } });
    expect(say(c, p)).toBe('Raz de Sein : vous y passez à 12:05, l’heure la moins mauvaise (de 11:40 à 12:30) : courant de travers jusqu’à 5,3 nd, plus de la moitié de votre vitesse.');
    const v = renderGates({ gates: [c], passages: [p], onLeave: vi.fn() })!;
    const item = v.root.querySelector('.gates__item')!;
    const tick = renderGates({ gates: [c], passages: [met({ against: false, stream: { kn: 1, way: 'with', turnMs: null } })], onLeave: vi.fn() })!.root.querySelector('.gates__item .icon')!;
    expect(item.classList.contains('gates__item--least')).toBe(true);
    expect(item.querySelector('.icon')!.innerHTML).not.toBe(tick.innerHTML);
    // There is no better hour to look for
    expect(v.wanted).toBe(false);
  });
  it('close to the turn, already strong, or too close to the ends', () => {
    expect(say(raz({ state: 'turn' }))).toContain('trop près de la renverse');
    expect(say(raz({ state: 'late' }), met({ against: false, stream: { kn: 5.6, way: 'with', turnMs: null } }))).toContain('courant avec vous mais déjà fort (5,6 nd)');
    expect(say(raz({ state: 'tight' }))).toContain('heure trop juste');
  });
  it('no sure window: says so, never that the pass is free', () => {
    expect(say(raz({ window: null, none: 'strong' }))).toContain('Aucune heure sûre à ces marées : courant trop fort.');
    expect(say(raz({ window: null, none: 'far' }))).toMatch(/Bonnes heures de marée : .*Votre heure de passage n’est connue qu’à \d+ min près/);
  });
  it('a stream not known in figures is said so', () => {
    const golfe = TIDE_GATES.find((g) => g.id === 'golfe-du-morbihan')!;
    const t = say(raz({ gate: golfe, state: 'good', atMs: at(12, 5) }), met({ name: golfe.name, stream: null, against: false }));
    expect(t).toContain('Courant avec vous, force non connue de Kornog');
  });
  it('a window on another day gives the day', () => {
    expect(say(raz({ window: { fromMs: at(11, 40) + 24 * 60 * MIN, toMs: at(12, 30) + 24 * 60 * MIN } }))).toMatch(/entre jeu\. 11.*11:40 et 12:30/);
  });
});

describe('the block', () => {
  const judged = (dep: number, breaches: JudgedOk['breaches'] = []) => ({ ok: true, departureMs: dep, breaches }) as JudgedOk;
  it('nothing at all without a pass', () => {
    expect(renderGates({ gates: [], passages: [], onLeave: vi.fn() })).toBeNull();
  });
  it('offers the departure that fits in one tap', () => {
    const onLeave = vi.fn();
    const v = renderGates({ gates: [raz()], passages: [met()], onLeave })!;
    expect(v.wanted).toBe(true);
    expect(v.root.querySelector('button')).toBeNull();
    v.offer(judged(at(8, 15)), at(10, 0));
    const b = v.root.querySelector('button')!;
    expect(flat(b.textContent)).toBe('Partir à 08:15');
    b.click();
    expect(onLeave).toHaveBeenCalledWith(at(8, 15));
  });
  it('a departure offered tells the cross stream it meets, and the one planned is not offered again', () => {
    const leave = (dep: number) => ({ ...judged(dep), passages: [met({ against: false, driftKn: 5.3 })] }) as JudgedOk;
    const v = renderGates({ gates: [raz()], passages: [met()], startMs: at(10, 0), onLeave: vi.fn() })!;
    const window = { fromMs: at(11, 40), toMs: at(12, 30) };
    v.hours([{ gate: RAZ, way: 0, turns: [], errorMin: 10, hours: [{ window, leave: leave(at(8, 15)) }, { window, leave: leave(at(10, 0)) }] }]);
    const rows = [...v.root.querySelectorAll('.gates__hours li')];
    expect(flat(rows[0].textContent)).toContain('courant de travers jusqu’à 5,3 nd');
    expect(rows[1].querySelector('button')).toBeNull();
    expect(flat(rows[1].textContent)).toContain('votre départ actuel');
  });
  it('the departure that fits the tide but not the limits is told', () => {
    const v = renderGates({ gates: [raz()], passages: [met()], onLeave: vi.fn() })!;
    v.offer(judged(at(8, 15), ['wind']), at(10, 0));
    expect(flat(v.root.textContent)).toContain('mais hors de vos limites : vent.');
  });
  it('at the right hour asks for nothing, but still names the limits of the figures and the sources', () => {
    const v = renderGates({ gates: [raz({ state: 'good', atMs: at(12, 5) })], passages: [met({ against: false, stream: { kn: 1, way: 'with', turnMs: null } })], onLeave: vi.fn() })!;
    expect(v.wanted).toBe(false);
    const t = flat(v.root.textContent);
    expect(t).toContain('Marée prédite');
    expect(t).toContain('documents officiels');
    expect(t).toContain('10 min');
    expect([...v.root.querySelectorAll('a')].map((a) => a.href)).toEqual(RAZ.sources.map((s) => s.url));
  });
});
