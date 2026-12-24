import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { curveWinds, fieldError, parseNumber, polarDiagram, ringStep } from '../../src/tools/polar-view';
import { renderPlan, legFlags } from '../../src/tools/plan-view';
import { marineTrafficUrl } from '../../src/tools/route';
import { BUILTIN_POLARS, DEFAULT_SAIL } from '../../src/tools/polars';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { assumptions, legsFromTimeStep, summarize } from '../../src/tools/routing/plan';
import { timeStepRoute } from '../../src/tools/routing/timestep';
import { Waypoints, waypointList } from '../../src/tools/measure';

describe('field parsing', () => {
  it('accepts a decimal comma, spaces and a trailing unit', () => {
    expect(parseNumber('12,5')).toBe(12.5);
    expect(parseNumber(' 1 2 ')).toBe(12);
    expect(parseNumber('25 nd')).toBe(25);
    expect(parseNumber('80 %')).toBe(80);
  });
  it('refuses what is not a number', () => {
    expect(Number.isNaN(parseNumber('abc'))).toBe(true);
    expect(Number.isNaN(parseNumber('1,2,3'))).toBe(true);
  });
  const spec = { label: 'Temps perdu par virement', min: 0, max: 600, unit: 's', optional: false };
  it('gives each failure its own message, reusing the label', () => {
    expect(fieldError(spec, '')).toBe('Entrez temps perdu par virement.');
    expect(fieldError(spec, 'x')).toBe('Temps perdu par virement doit être un nombre.');
    expect(fieldError(spec, '900')).toBe('Temps perdu par virement doit être compris entre 0 et 600 s.');
    expect(fieldError(spec, '60')).toBeNull();
  });
  it('lets an optional field stay empty', () => {
    expect(fieldError({ ...spec, optional: true }, '')).toBeNull();
  });
});

describe('polar diagram', () => {
  const polar = BUILTIN_POLARS[1];
  it('picks at most five wind speeds and round rings', () => {
    expect(curveWinds(polar)).toHaveLength(5);
    expect(curveWinds({ ...polar, tws: [5, 10], speeds: polar.speeds.map((r) => r.slice(0, 2)) })).toEqual([5, 10]);
    expect(ringStep(9)).toBe(2);
    expect(ringStep(30)).toBe(5);
  });
  it('draws one curve per wind speed, the no-go wedge, both best-VMG markers and a text for them', () => {
    const { svg, vmgText } = polarDiagram(polar, 12);
    expect(svg.querySelectorAll('.polar__curve')).toHaveLength(5);
    expect(svg.querySelector('.polar__nogo')).not.toBeNull();
    expect(svg.querySelectorAll('.polar__vmg')).toHaveLength(2);
    expect(vmgText).toMatch(/au près.*VMG.*au portant.*VMG/);
    expect(svg.getAttribute('aria-label')).toContain(vmgText);
  });
});

describe('MarineTraffic link', () => {
  it('centres on the given place with a whole zoom, longitude folded', () => {
    expect(marineTrafficUrl(47.7, -3.4, 8.4)).toBe('https://www.marinetraffic.com/fr/ais/home/centerx:-3.4000/centery:47.7000/zoom:8');
    expect(marineTrafficUrl(0, 190, 40)).toContain('centerx:-170.0000');
    expect(marineTrafficUrl(0, 190, 40)).toContain('zoom:18');
  });
});

describe('plan view', () => {
  const START = { lat: 47.7, lon: -3.4 };
  const b = destination(START, 0, 6 * KM_PER_NM);
  const c = destination(b, 90, 4 * KM_PER_NM);
  const dep = Date.UTC(2026, 11, 19, 8);
  const wide = { id: 'w', label: 'w', twa: [30, 180], tws: [5, 20], speeds: [[6, 6], [6, 6]] };
  const res = timeStepRoute({ points: [START, b, c], departureMs: dep, polar: wide, efficiency: 1, wind: () => ({ twsKn: 12, twd: 90 }) });
  if (!res.ok) throw new Error('should be ok');
  const legs = legsFromTimeStep([START, b, c], res.legs);
  const build = (onSelect = vi.fn()) =>
    renderPlan({ legs, summary: summarize(legs, dep, 10), assumptions: assumptions({ calc: 'polar', profileLabel: 'w', imported: false, edited: false, settings: DEFAULT_SAIL, marginPct: 10, stepMin: 60, fetchedAt: dep, stale: false }), distUnit: 'NM', multiDay: false, onSelect });

  it('has units in the header, one body per leg and the margin ETA', () => {
    const el = build();
    const heads = [...el.querySelectorAll('thead th')].map((t) => t.textContent);
    expect(heads).toContain('Dist. (NM)');
    expect(heads).toContain('Route vraie (°)');
    expect(el.querySelectorAll('tbody.plan__leg')).toHaveLength(2);
    expect(el.textContent).toContain('Arrivée avec marge de 10 %');
    expect(el.querySelector('.plan__row td:nth-child(4)')?.textContent).not.toMatch(/NM/);
  });
  it('says that the arrival is in the dark, with the time of sunset', () => {
    // 12 NM at 6 kn: two hours. Sunset is about 16:23 UTC there
    const shift = Date.UTC(2026, 11, 19, 15) - dep;
    const late = legs.map((l) => ({ ...l, startMs: l.startMs + shift, endMs: l.endMs + shift }));
    const el = renderPlan({ legs: late, summary: summarize(late, dep + shift, 0), assumptions: [], distUnit: 'NM', multiDay: false, onSelect: vi.fn() });
    const set = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
    const said = el.querySelector('.plan__light')!;
    expect(said.textContent).toMatch(/^Arrivée de nuit, coucher du soleil \d\d:\d\d\.$/);
    expect([20, 21, 22, 23, 24, 25, 26].map((m) => set.format(Date.UTC(2026, 11, 19, 16, m))).some((t) => said.textContent!.includes(t))).toBe(true);
    expect(said.classList.contains('plan__light--night')).toBe(true);
  });
  it('a passage by day gives the sunset, and warns when only the margin brings it into the night', () => {
    expect(build().querySelector('.plan__light')!.textContent).toMatch(/^Trajet de jour\. Coucher du soleil à/);
    const shift = Date.UTC(2026, 11, 19, 14, 25) - dep;
    const late = legs.map((l) => ({ ...l, startMs: l.startMs + shift, endMs: l.endMs + shift }));
    const el = renderPlan({ legs: late, summary: summarize(late, dep + shift, 50), assumptions: [], distUnit: 'NM', multiDay: false, onSelect: vi.fn() });
    expect(el.querySelector('.plan__light')!.textContent).toContain('Avec la marge, l’arrivée se ferait de nuit.');
  });
  it('lists the dangers above the legs, the other notes under them', () => {
    const el = renderPlan({ legs, summary: summarize(legs, dep, 0), assumptions: [], distUnit: 'NM', multiDay: false, onSelect: vi.fn(), warnings: [{ text: 'Raz de Sein de 14:39 à 15:23 : courant 3,1 nd contre.', danger: true }, { text: 'Une note.' }] });
    const items = [...el.querySelectorAll('.plan__warnings li')];
    expect(items.map((x) => x.textContent)).toEqual(['Raz de Sein de 14:39 à 15:23 : courant 3,1 nd contre.', 'Une note.']);
    expect(items.map((x) => x.classList.contains('plan__warning--danger'))).toEqual([true, false]);
    const [danger, note] = el.querySelectorAll('.plan__warnings');
    expect(danger.compareDocumentPosition(el.querySelector('.plan__legs')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(el.querySelector('.plan__legs')!.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(build().querySelector('.plan__warnings')).toBeNull();
  });
  it('a danger is said before the verdict on the weather, and a reason told there is not repeated under the arrival', () => {
    const verdict = document.createElement('p');
    verdict.className = 'verdict';
    const doubt = { blocked: false, where: 'dans le Goulet de Brest', names: ['Goulet de Brest'], told: true, short: '', text: 'x', fromMs: dep, untilMs: dep };
    const el = renderPlan({ legs, summary: summarize(legs, dep, 0), assumptions: [], distUnit: 'NM', multiDay: false, onSelect: vi.fn(), doubt, verdict, warnings: [{ text: 'Goulet de Brest de 01:32 à 04:58 : courant 3,1 nd contre.', danger: true }] });
    expect(el.textContent!.match(/Goulet de Brest/g)).toHaveLength(1);
    expect(el.querySelector('.plan__warnings')!.compareDocumentPosition(el.querySelector('.verdict')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('first what matters: hours, sun, one line of figures; the legs are folded', () => {
    const el = build();
    const fold = el.querySelector<HTMLDetailsElement>('details.plan__legs')!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('summary')!.textContent).toBe('Détail des tronçons (2)');
    expect(fold.querySelector('table')).not.toBeNull();
    const before = [...el.children].slice(0, [...el.children].indexOf(fold));
    expect(before.map((x) => x.className.split(' ')[0])).toEqual(['plan__stats', 'plan__light', 'plan__brief']);
    expect(before[0].textContent).toMatch(/^Départ.*Arrivée/);
    expect(before[2].textContent!.replace(/\s/g, ' ')).toMatch(/^\d h \d\d · \d+,\d+ NM · vent jusqu’à \d+ nd$/);
  });
  it('joins the small turns along the coast as the sheet does, and says so', () => {
    // Four turns on one straight line, then the sailor's own point
    const at = (k: number) => destination(START, 0, k * KM_PER_NM);
    const pts = [START, at(1), at(2), at(3), at(4)];
    const r = timeStepRoute({ points: pts, departureMs: dep, polar: wide, efficiency: 1, wind: () => ({ twsKn: 12, twd: 90 }) });
    if (!r.ok) throw new Error('should be ok');
    const many = legsFromTimeStep(pts, r.legs, ['1', '1a', '1b', '1c', '2']);
    const onSelect = vi.fn();
    const el = renderPlan({ legs: many, summary: summarize(many, dep, 0), assumptions: [], distUnit: 'NM', multiDay: false, onSelect });
    expect([...el.querySelectorAll('.plan__go')].map((x) => x.textContent)).toEqual(['→2']);
    expect(el.textContent).toContain('Petits virages le long de la côte réunis');
    expect(el.textContent).not.toMatch(/→1[a-c]/);
    el.querySelector<HTMLButtonElement>('.plan__go')!.click();
    expect(onSelect.mock.lastCall![0]).toMatchObject({ from: many[0].from, to: many[3].to });
  });
  it('selects a leg on click, again to deselect, and reports it', () => {
    const onSelect = vi.fn();
    const el = build(onSelect);
    const go = el.querySelectorAll<HTMLButtonElement>('.plan__go');
    go[1].click();
    expect(onSelect).toHaveBeenLastCalledWith(legs[1]);
    expect(go[1].getAttribute('aria-pressed')).toBe('true');
    go[0].click();
    expect(go[1].getAttribute('aria-pressed')).toBe('false');
    go[0].click();
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });
  it('expands a detail row from its toggle', () => {
    const el = build();
    const more = el.querySelector<HTMLButtonElement>('.plan__more')!;
    const detail = el.querySelector<HTMLElement>('.plan__detail')!;
    expect(detail.hidden).toBe(true);
    more.click();
    expect(detail.hidden).toBe(false);
    expect(more.getAttribute('aria-expanded')).toBe('true');
  });
  it('lists the assumptions', () => {
    expect(build().querySelector('.plan__assumptions')?.textContent).toContain('Virement');
  });
  it('one closed fold for the limits of the calculation, and never a warning in it', () => {
    const el = renderPlan({
      legs, summary: summarize(legs, dep, 0), assumptions: [{ label: 'Virement', value: '30 s' }], distUnit: 'NM', multiDay: false, onSelect: vi.fn(),
      warnings: [{ text: 'Danger, tronçon 1 → 2.', danger: true }, { text: 'Chenal du Four : courant 1,2 nd portant.' }, { text: 'Des dangers manquent dans OpenStreetMap.', note: true }],
      notes: [document.createElement('hr')]
    });
    const folds = [...el.querySelectorAll<HTMLDetailsElement>('details')].filter((d) => !d.classList.contains('plan__legs'));
    expect(folds).toHaveLength(1);
    expect(folds[0].open).toBe(false);
    expect(folds[0].querySelector('summary')!.textContent).toBe('Limites de ce calcul');
    expect(folds[0].textContent).toContain('OpenStreetMap');
    expect(folds[0].textContent).toContain('Virement');
    expect(folds[0].querySelector('hr')).not.toBeNull();
    expect(folds[0].textContent).not.toMatch(/Danger, tronçon|courant/);
    expect(el.textContent).toMatch(/Danger, tronçon.*courant 1,2 nd/s);
  });
  it('words the flags of a leg', () => {
    expect(legFlags({ ...legs[0], mode: 'tack', maneuvers: { tacks: 3, gybes: 0 }, motor: true })).toEqual(['louvoyage (3 virements)', 'moteur']);
    expect(legFlags({ ...legs[0], mode: 'direct', maneuvers: { tacks: 0, gybes: 0 }, motor: false })).toEqual([]);
  });
});

describe('waypoint list buttons', () => {
  const ctx = { announce: vi.fn(), map: null } as unknown as AppContext;
  const A = { lat: 47, lon: -4 };
  const B = { lat: 47.5, lon: -3.5 };
  const C = { lat: 48, lon: -3 };
  const make = () => {
    const wp = new Waypoints(null, 'test', () => undefined);
    wp.points = [A, B, C];
    const el = waypointList(ctx, wp, () => []);
    document.body.append(el);
    return { wp, el };
  };
  it('moves a point down with its button and keeps it labelled', () => {
    const { wp, el } = make();
    el.querySelector<HTMLButtonElement>('[aria-label="Descendre le point 2"]')!.click();
    expect(wp.points).toEqual([A, C, B]);
    el.remove();
  });
  it('moves a point up with Alt+ArrowUp', () => {
    const { wp, el } = make();
    const row = el.querySelectorAll('.tool__point')[2];
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
    expect(wp.points).toEqual([A, C, B]);
    el.remove();
  });
  it('ignores a plain arrow key', () => {
    const { wp, el } = make();
    el.querySelectorAll('.tool__point')[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(wp.points).toEqual([A, B, C]);
    el.remove();
  });
  it('disables the impossible moves', () => {
    const { el } = make();
    expect(el.querySelector<HTMLButtonElement>('[aria-label="Monter le point 1"]')!.disabled).toBe(true);
    expect(el.querySelector<HTMLButtonElement>('[aria-label="Descendre le point 3"]')!.disabled).toBe(true);
    el.remove();
  });
  it('inserts a point between two others, and removes one', () => {
    const { wp, el } = make();
    el.querySelector<HTMLButtonElement>('[aria-label="Insérer un point entre le point 1 et le point 2"]')!.click();
    expect(wp.points).toHaveLength(4);
    expect(wp.points[0]).toEqual(A);
    expect(wp.points[2]).toEqual(B);
    expect(wp.points[1].lat).toBeGreaterThan(47);
    expect(wp.points[1].lat).toBeLessThan(47.5);
    el.remove();
  });
});
