import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { departureCounts, departureLead, leastBadText, limitsText, planLimitsText, renderDepartures, trackNote } from '../../src/tools/departure-view';
import type { PassageCrossing } from '../../src/tools/routing/passages';
import type { PassageLight } from '../../src/tools/routing/daylight';
import { judge, judgeDepartures, type DepartureEval, type DepartureLimits, type DepartureOk } from '../../src/tools/routing/departures';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 22, 9, 0);
const DAY: PassageLight = { departureDark: false, arrivalDark: false, darkMs: 0, durationMs: 3 * H, sunset: null, sunrise: null };
const SUNSET = Date.UTC(2026, 11, 22, 16, 21);
const DUSK: PassageLight = { ...DAY, arrivalDark: true, darkMs: 15 * 60_000, sunset: SUNSET };
const LIMITS: DepartureLimits = { windMaxKn: 12, gustMaxKn: 17, waveMaxM: 0.8, daylightOnly: true };
const ok = (i: number, durationH = 4, patch: Partial<DepartureOk> = {}): DepartureEval => ({ ok: true, departureMs: T0 + i * H, etaMs: T0 + (i + durationH) * H, durationH, maxWindKn: 10, maxGustKn: 14, gustGaps: 0, maxWaveM: 0.6, waveGaps: 0, light: DAY, passages: [], beatingShare: 0, motorH: 0, ...patch });
const dayHm = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const hm = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });

function view(evals: DepartureEval[], patch: Partial<Parameters<typeof renderDepartures>[0]> = {}, limits = LIMITS) {
  const onChoose = vi.fn();
  const onEditLimits = vi.fn();
  return { node: renderDepartures({ ...judgeDepartures(evals, limits), limits, limitsChosen: true, wavesKnown: true, onChoose, onEditLimits, ...patch }), onChoose, onEditLimits };
}
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s/g, ' ');

describe('renderDepartures', () => {
  it('says with the advised departure what is known against the track, and keeps saying it nowhere else', () => {
    const note = trackNote({ hazards: [1, 2], unread: false, outside: false }, true)!;
    expect(note).toMatch(/2 dangers connus à proximité/);
    const { node } = view([ok(0, 4), ok(1, 5)], { trackNote: note });
    expect(text(node.querySelector('.departures__lead'))).toMatch(/Départ conseillé.*Tracé à vérifier avant de partir : 2 dangers/);
    expect(text(node.querySelector('.departures__row--best th'))).toContain('tracé à vérifier');
    expect(node.querySelectorAll('.departures__row--best').length).toBeGreaterThan(0);
    expect([...node.querySelectorAll('tr:not(.departures__row--best) th')].some((th) => /tracé à vérifier/.test(th.textContent ?? ''))).toBe(false);
    // None advised: the lead already says so
    const none = view([ok(0, 3, { maxGustKn: 31 })], { trackNote: note });
    expect(text(none.node.querySelector('.departures__lead'))).not.toContain('Tracé à vérifier');
    expect(text(view([ok(0, 4)]).node)).not.toContain('racé à vérifier');
  });

  it('words the track note by what is known, and gives none when nothing is', () => {
    expect(trackNote({ hazards: [1], unread: false, outside: false }, true)).toMatch(/1 danger connu à proximité, détaillé sous/);
    expect(trackNote({ hazards: [], unread: true, outside: false }, true)).toMatch(/n’ont pas pu être contrôlés/);
    expect(trackNote({ hazards: [], unread: false, outside: true }, true)).toMatch(/n’ont pas pu être contrôlés/);
    expect(trackNote(null, true)).toMatch(/n’ont pas pu être contrôlés/);
    expect(trackNote({ hazards: [], unread: false, outside: false }, false)).toMatch(/trait de côte/);
    expect(trackNote({ hazards: [], unread: false, outside: false }, true)).toBeNull();
    for (const t of [trackNote({ hazards: [1], unread: false, outside: false }, true), trackNote(null, false)]) expect(t).not.toMatch(/\b0 danger|sûr/);
  });

  it('a danger found does not hide what else is wrong with the track', () => {
    const all = trackNote({ hazards: [1], unread: true, outside: false }, false)!;
    expect(all).toMatch(/1 danger connu à proximité/);
    expect(all).toMatch(/n’ont pas pu être contrôlés partout/);
    expect(all).toMatch(/trait de côte/);
  });

  it('puts the recommended departure first, even when a faster one is outside the limits', () => {
    const { node } = view([ok(0, 3, { maxGustKn: 31 }), ok(1, 5), ok(2, 6)]);
    const first = node.querySelector('table tbody tr')!;
    expect(first.textContent).toContain('Recommandé');
    expect(first.querySelector('th')!.textContent).toContain(dayHm.format(T0 + H));
    expect(text(node)).toContain('hors limites : rafales');
  });

  it('never writes « Recommandé » nor « conseillé » for a departure when none fits, and shows the least bad as outside', () => {
    const { node } = view([ok(0, 3, { maxGustKn: 31 }), ok(1, 5, { maxGustKn: 20 })]);
    expect(node.textContent).not.toMatch(/Recommandé|Départ conseillé/);
    expect(node.querySelector('.departures__row--best')).toBeNull();
    expect(text(node.querySelector('.departures__lead'))).toContain('Aucun');
    expect(text(node.querySelector('.departures__least'))).toMatch(/hors limites/i);
    expect(node.querySelector('table tbody tr th')!.textContent).toContain(dayHm.format(T0 + H));
  });

  it('shows the ten first, then every departure in time order', () => {
    const { node } = view(Array.from({ length: 120 }, (_, i) => ok(i, 4 + (i % 7))));
    const [top, all] = node.querySelectorAll('table');
    expect(top.querySelectorAll('tbody tr')).toHaveLength(10);
    expect(all.querySelectorAll('tbody tr')).toHaveLength(120);
    expect(node.querySelector('details summary')!.textContent).toContain('Tous les départs (120)');
    [...all.querySelectorAll('tbody th')].forEach((th, i) => expect(th.textContent!.startsWith(dayHm.format(T0 + i * H))).toBe(true));
  });

  it('a non-calculable departure says why and cannot be chosen', () => {
    const { node } = view([{ ok: false, departureMs: T0, reason: 'Pas de données de vent le mar. 22.' }, ok(1)]);
    const fail = node.querySelector('.departures__row--fail')!;
    expect(fail.textContent).toContain('Non calculable : Pas de données de vent');
    expect(fail.querySelector('button')).toBeNull();
  });

  it('« Choisir » hands the departure time back', () => {
    const { node, onChoose } = view([ok(0), ok(1, 5)]);
    const btn = node.querySelector<HTMLButtonElement>('table tbody tr button')!;
    expect(btn.getAttribute('aria-label')).toMatch(/^Choisir le départ /);
    btn.click();
    expect(onChoose).toHaveBeenCalledWith(T0);
  });

  it('gives wind, gusts and waves of each departure, and the night with the time of sunset', () => {
    const { node } = view([ok(0, 4, { light: DUSK })]);
    const row = text(node.querySelector('table tbody tr'));
    expect(row).toContain('10 / 14 nd');
    expect(row).toContain('vagues 0,6 m');
    expect(row).toContain(`arrivée de nuit, coucher du soleil ${hm.format(SUNSET)}`);
  });

  it('what is unknown reads as unknown, never zero, and is not recommended', () => {
    const { node } = view([ok(0, 4, { maxGustKn: null, gustGaps: 3, maxWaveM: null, waveGaps: 3 })]);
    const row = text(node.querySelector('table tbody tr'));
    expect(row).toContain('10 / — nd');
    expect(row).toContain('vagues inconnues');
    expect(row).toContain('non vérifiable : rafales inconnues, vagues inconnues');
    expect(node.textContent).not.toContain('Recommandé');
  });

  it('states the limits used, whether they are the sailor’s own, and a way to change them', () => {
    const mine = view([ok(0)]);
    expect(text(mine.node.querySelector('.departures__limits'))).toContain('Vos limites : vent moyen 12 nd, rafales 17 nd, vagues 0,8 m, de jour uniquement');
    const btn = [...mine.node.querySelectorAll('button')].find((b) => b.textContent === 'Modifier les limites')!;
    btn.click();
    expect(mine.onEditLimits).toHaveBeenCalled();
    const def = view([ok(0)], { limitsChosen: false });
    expect(text(def.node.querySelector('.departures__limits'))).toMatch(/Limites par défaut.*Réglez les vôtres/);
  });

  it('says that the wave forecast could not be had at all', () => {
    const { node } = view([ok(0, 4, { maxWaveM: null, waveGaps: 3 })], { wavesKnown: false });
    expect(text(node)).toContain('La prévision de vagues n’a pas pu être obtenue');
  });

  it('has a caption and three column headers', () => {
    const { node } = view([ok(0)]);
    expect(node.querySelector('table caption')!.textContent).toBeTruthy();
    expect(node.querySelector('table')!.querySelectorAll('thead th[scope="col"]').length).toBe(3);
  });
});

describe('passages with a stream', () => {
  const RAZ: PassageCrossing = { name: 'Raz de Sein', fromMs: T0, toMs: T0 + H, stream: { kn: 6, way: 'against', turnMs: T0 + 3 * H }, against: true, windAgainst: true, across: false };
  const MORBIHAN: PassageCrossing = { name: 'Entrée du golfe du Morbihan', fromMs: T0, toMs: T0 + H, stream: null, against: false, windAgainst: false, across: false };
  it('says why the departure is not recommended, and never recommends it', () => {
    const { node } = view([ok(0, 4, { passages: [RAZ] })]);
    expect(node.textContent).not.toMatch(/Recommandé|Départ conseillé/);
    expect(text(node.querySelector('.departures__counts'))).toContain('Courant contraire dans un passage pour 1 départ sur 1, vent contre courant dans un passage pour 1');
    expect(text(node.querySelector('.departures__least'))).toMatch(/déconseillé.*Raz de Sein.*6,0 nd contre/i);
    const row = text(node.querySelector('table tbody tr'));
    expect(row).toContain('déconseillé : courant contraire, vent contre courant');
    expect(row).not.toContain('hors limites');
    expect(row).toContain('Raz de Sein');
  });
  it('a recommended departure through a passage without figures carries the caveat', () => {
    const { node } = view([ok(0, 4, { passages: [MORBIHAN] })]);
    expect(text(node.querySelector('.departures__lead'))).toMatch(/Départ conseillé.*Sous réserve du courant, non connu de Kornog : Entrée du golfe du Morbihan/);
    expect(text(node.querySelector('.departures__passages'))).toContain('Entrée du golfe du Morbihan');
    expect(text(node.querySelector('.departures__passages'))).toContain('non connu de Kornog');
    expect(text(node.querySelector('table tbody tr'))).toContain('courant non connu');
  });
  it('says that the duration ignores the stream, and credits the Shom', () => {
    expect(text(view([ok(0, 4, { passages: [RAZ] })]).node)).toMatch(/n’entrent pas dans la durée.*Shom/);
  });
});

describe('departureLead', () => {
  const lead = (evals: DepartureEval[], limits = LIMITS) => departureLead(judgeDepartures(evals, limits), limits, DEFAULT_UNITS).replace(/\s/g, ' ');
  const kt = (evals: DepartureEval[], limits = LIMITS) => departureLead(judgeDepartures(evals, limits), limits, { ...DEFAULT_UNITS, speed: 'kt' }).replace(/\s/g, ' ');

  it('gives mean wind, gusts and waves of the recommended departure', () => {
    expect(kt([ok(0)])).toMatch(/^Départ conseillé .* : arrivée .*, 4 h 00 de mer, de jour\. Vent moyen jusqu’à 10 nœuds, rafales jusqu’à 14 nœuds, vagues jusqu’à 0,6 m\.$/);
  });
  it('says « de nuit » when a part is in the dark and the sailor allows it', () => {
    expect(kt([ok(0, 4, { light: DUSK })], { ...LIMITS, daylightOnly: false })).toContain(`arrivée de nuit, coucher du soleil ${hm.format(SUNSET)}`);
  });
  it('says why when none fits, most frequent reason first', () => {
    const evals: DepartureEval[] = [ok(0, 4, { maxGustKn: 31, light: DUSK }), ok(1, 4, { maxGustKn: 28 }), { ok: false, departureMs: T0, reason: 'x' }];
    expect(kt(evals)).toBe('Aucun départ conseillé sur les 5 prochains jours.');
    expect(departureCounts(judgeDepartures(evals, LIMITS), LIMITS, { ...DEFAULT_UNITS, speed: 'kt' }).replace(/\s/g, ' ')).toBe('Rafales au-dessus de 17 nœuds pour 2 départs sur 2, de nuit pour 1. 1 départ non calculable.');
  });
  it('the counts are folded under the least bad departure, which says why it is not advised', () => {
    const { node } = view([ok(0, 4, { maxGustKn: 31 }), ok(1, 4, { maxGustKn: 28 })]);
    const counts = node.querySelector<HTMLDetailsElement>('details.departures__counts')!;
    expect(counts.open).toBe(false);
    expect(text(counts.querySelector('summary'))).toBe('Pourquoi les autres non plus');
    const least = node.querySelector('.departures__least')!;
    expect(text(least)).toContain('hors limites');
    expect(least.compareDocumentPosition(counts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(view([ok(0)]).node.querySelector('.departures__counts')).toBeNull();
  });
  it('keeps a number and its unit on one line', () => {
    expect(departureLead(judgeDepartures([ok(0)], LIMITS), LIMITS, { ...DEFAULT_UNITS, speed: 'kt' })).toMatch(/10\u00a0nœuds.*14\u00a0nœuds.*0,6\u00a0m\./);
  });
  it('says plainly when nothing can be computed', () => {
    expect(lead([{ ok: false, departureMs: T0, reason: 'x' }])).toContain('Aucun départ n’est calculable');
  });
});

describe('leastBadText', () => {
  const of = (patch: Partial<DepartureOk>) => leastBadText(judgeDepartures([ok(0, 4, patch)], LIMITS).leastBad!, LIMITS, { ...DEFAULT_UNITS, speed: 'kt' }).replace(/\s/g, ' ');
  it('gives each value beside its limit', () => {
    expect(of({ maxGustKn: 31, maxWaveM: 1.2 })).toMatch(/^Le moins éloigné des limites, mais hors limites : départ .* Rafales 31 nœuds pour 17 nœuds acceptés, vagues 1,2 m pour 0,8 m acceptés\.$/);
  });
  it('does not write « 17 pour 17 » when the excess is under a knot', () => {
    expect(of({ maxGustKn: 17.3 })).toContain('Rafales juste au-dessus de 17 nœuds');
  });
});

describe('limitsText', () => {
  it('says when the night is accepted', () => {
    expect(limitsText({ ...LIMITS, daylightOnly: false }, DEFAULT_UNITS)).toContain('nuit acceptée');
  });
});

describe('planLimitsText: the passage plan judged as the departures are', () => {
  const kt = { ...DEFAULT_UNITS, speed: 'kt' as const };
  const of = (patch: Partial<DepartureOk>) => planLimitsText(judge(ok(0, 4, patch) as DepartureOk, LIMITS), LIMITS, kt)?.replace(/\s/g, ' ') ?? null;
  it('says the waves over the limit, as « Tous les départs » does (persona re-test: a plan read fine at 2,4 m for 2,0 m)', () => {
    expect(of({ maxWaveM: 1.2 })).toBe('Ce départ sort des limites : vagues 1,2 m pour 0,8 m acceptés.');
  });
  it('names a narrows in a word: its hours and its stream have their own line in the plan', () => {
    const goulet: PassageCrossing = { name: 'Goulet de Brest', fromMs: T0, toMs: T0 + H, stream: { kn: 3.1, way: 'against', turnMs: null }, against: true, windAgainst: false, across: false };
    const limits = { windMaxKn: 90, gustMaxKn: 90, waveMaxM: 9, daylightOnly: false };
    expect(planLimitsText(judge(ok(0, 4, { passages: [goulet] }) as DepartureOk, limits), limits)).toBe('Ce départ sort des limites : courant contraire (Goulet de Brest).');
  });
  it('names the limit and not the night, which the plan tells just below with its hours', () => {
    expect(of({ light: DUSK })).toBe('Ce départ sort des limites : navigation de jour seulement.');
  });
  it('says nothing when the departure fits', () => {
    expect(of({})).toBeNull();
  });
  it('tells a value it could not check from one over the limit', () => {
    expect(of({ maxWaveM: null })).toMatch(/^Ce départ ne peut pas être vérifié contre les limites : vagues inconnues/);
  });
});

describe('a pass at the wrong hour', () => {
  it('is named once in the verdict of the plan', () => {
    const gate = { gate: { name: 'Raz de Sein' }, way: 0, atMs: T0, state: 'against', window: null } as unknown as NonNullable<DepartureOk['gates']>[number];
    const raz: PassageCrossing = { name: 'Raz de Sein', fromMs: T0, toMs: T0 + H, stream: { kn: 6, way: 'against', turnMs: null }, against: true, windAgainst: false, across: false };
    const e = ok(0, 4, { passages: [raz], gates: [gate] }) as DepartureOk;
    const limits = { windMaxKn: 90, gustMaxKn: 90, waveMaxM: 9, daylightOnly: false };
    expect(planLimitsText(judge(e, limits), limits)!.match(/Raz de Sein/g)).toHaveLength(1);
  });
});
