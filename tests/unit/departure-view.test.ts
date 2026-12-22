import { describe, expect, it, vi } from 'vitest';
import { departureLead, renderDepartures } from '../../src/tools/departure-view';
import { scoreDepartures, type DepartureEval } from '../../src/tools/routing/departures';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 22, 7, 0);
const ok = (i: number, durationH: number, maxWindKn = 12, maxGustKn: number | null = 16, beatingShare = 0, gustGaps = 0): DepartureEval => ({ ok: true, departureMs: T0 + i * H, etaMs: T0 + i * H + durationH * H, durationH, maxWindKn, maxGustKn, gustGaps, beatingShare, motorH: 0 });
const dayHm = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function view(evals: DepartureEval[], onChoose = vi.fn(), maxWindKn = 25) {
  const s = scoreDepartures(evals, maxWindKn);
  return { node: renderDepartures({ ...s, maxWindKn, onChoose }), s, onChoose };
}

describe('renderDepartures', () => {
  it('puts the recommended departure first, labelled in words, even when a faster one is beyond the limit', () => {
    const { node } = view([ok(0, 3, 30), ok(1, 5), ok(2, 6)]);
    const first = node.querySelector('table tbody tr')!;
    expect(first.textContent).toContain('Recommandé');
    expect(first.querySelector('th')!.textContent).toContain(new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(T0 + H));
    expect(node.textContent).toContain('au-delà de votre limite');
  });

  it('shows the ten best, then every departure in time order', () => {
    const evals = Array.from({ length: 120 }, (_, i) => ok(i, 4 + (i % 7)));
    const { node } = view(evals);
    const [top, all] = node.querySelectorAll('table');
    expect(top.querySelectorAll('tbody tr')).toHaveLength(10);
    expect(all.querySelectorAll('tbody tr')).toHaveLength(120);
    expect(node.querySelector('details summary')!.textContent).toContain('Tous les départs (120)');
    const times = [...all.querySelectorAll('tbody th')].map((th) => th.textContent ?? '');
    times.forEach((t, i) => expect(t.startsWith(dayHm.format(T0 + i * H))).toBe(true));
  });

  it('a non-calculable departure says why and cannot be chosen', () => {
    const { node } = view([{ ok: false, departureMs: T0, reason: 'Pas de données de vent le mar. 22.' }, ok(1, 4)]);
    const fail = node.querySelector('.departures__row--fail')!;
    expect(fail.textContent).toContain('Non calculable : Pas de données de vent');
    expect(fail.querySelector('button')).toBeNull();
  });

  it('Choisir hands the departure time back', () => {
    const onChoose = vi.fn();
    const { node } = view([ok(0, 4), ok(1, 5)], onChoose);
    const btn = node.querySelector<HTMLButtonElement>('table tbody tr button')!;
    expect(btn.getAttribute('aria-label')).toMatch(/^Choisir le départ /);
    btn.click();
    expect(onChoose).toHaveBeenCalledWith(T0);
  });

  it('says when gusts are known only on part of the route', () => {
    const { node } = view([ok(0, 4, 12, 16, 0, 2)]);
    expect(node.querySelector('table tbody')!.textContent).toContain('rafales en partie inconnues');
    expect(node.querySelector('.departures__lead')!.textContent).toContain('Rafales inconnues sur une partie du trajet');
  });

  it('an unknown gust reads as a dash, never zero', () => {
    const { node } = view([ok(0, 4, 12, null)]);
    expect(node.querySelector('table tbody')!.textContent).toContain('12 / — nd');
  });

  it('has a caption and column headers', () => {
    const { node } = view([ok(0, 4)]);
    expect(node.querySelector('table caption')!.textContent).toBeTruthy();
    expect(node.querySelector('table')!.querySelectorAll('thead th[scope="col"]').length).toBe(5);
  });
});

describe('departureLead', () => {
  it('names the recommended departure', () => {
    const s = scoreDepartures([ok(0, 4)], 25);
    expect(departureLead(s, 25)).toMatch(/^Départ conseillé .*note 100\/100/);
  });
  it('says plainly when nothing fits the limit or nothing can be computed', () => {
    expect(departureLead(scoreDepartures([ok(0, 4, 30)], 25), 25)).toContain('Aucun départ ne reste sous votre limite de 25 nœuds');
    expect(departureLead(scoreDepartures([{ ok: false, departureMs: T0, reason: 'x' }], 25), 25)).toContain('Aucun départ n’est calculable');
  });
});
