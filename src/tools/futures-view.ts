/**
 * « Et si la prévision se trompe ? », in the departure planner: one tap asks an ensemble once, then
 * the departure looked at and two others are counted, scenario by scenario, against the sailor's
 * limits. A change of limits or of departure counts again from what is already there.
 */
import { narrowsNear } from '../data/streams';
import { L, LOCALE } from '../i18n';
import { CEILINGS, UpstreamError, type PointClient } from '../data/point-client';
import type { UnitPrefs } from '../data/units';
import { h, icon, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { BREACH_WORDS } from './departure-view';
import { KM_PER_NM, pathLength, samplePolyline, type LatLon } from './geo';
import { windNumber, windText } from './route-wind';
import { judge, type DepartureEval, type DepartureLimits, type JudgedDeparture, type JudgedOk, type SweepInput, type WaveFn } from './routing/departures';
import { chooseEnsemble, clearlyBetter, countFutures, ENSEMBLES, futurePlaces, futuresRequest, pickDepartures, sailScenarios, scenariosFrom, type BreakKind, type Ensemble, type EnsembleBlock, type Futures, type Place, type Scenario, type ScenarioRun } from './routing/futures';
import { streamReserve } from './routing/passages';
import type { Sail } from './routing/timing';
import '../styles/futures.css';

const HOUR = 3_600_000;
const STEP_MS = 5 * 60_000;
const TTL_MS = 60 * 60_000;
/** Until about a day ahead, the scenarios have hardly had the time to part. */
const ALIKE_MS = 24 * HOUR;

const hm = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
const dayHm = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat(LOCALE, { weekday: 'short' });
const staleFmt = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
const clock = (ms: number, besideMs: number) => (sameDay(ms, besideMs) ? hm : dayHm).format(ms);

/** « 13 h », « 13 h 30 »: the middle of several scenarios is not known to the minute. */
function around(ms: number, besideMs: number): string {
  const d = new Date(Math.round(ms / (HOUR / 2)) * (HOUR / 2));
  const m = d.getMinutes();
  const time = L(`${d.getHours()}\u00a0h${m ? `\u00a0${m}` : ''}`, hm.format(d));
  return sameDay(d.getTime(), besideMs) ? time : `${day.format(d)} ${time}`;
}

const BREAK: Record<BreakKind, [words: string, plural: boolean]> = {
  wind: [L('le vent moyen', 'the mean wind'), false],
  gust: [L('les rafales', 'the gusts'), true],
  // The ensembles have no waves: a count that rests on them is one forecast, not 51 that agree
  wave: [L('les vagues, d’une seule et même prévision', 'the waves, from one and the same forecast'), true],
  night: [L('la nuit', 'the night'), false],
  stream: [L('le courant contraire', 'the foul stream'), false],
  crossStream: [L('le courant de travers', 'the cross stream'), false],
  windAgainstStream: [L('le vent contre le courant', 'the wind against the stream'), false],
  gate: [L('l’heure du passage à courant', 'the hour at the tidal passage'), false],
  calm: [L('le vent, trop faible pour avancer', 'the wind, too light to make way'), false]
};

/** A pass in the middle of a sentence: « au raz de Sein ». */
const atPass = (name: string) => L(`${/^[aeéiou]/i.test(name) ? 'à l’' : 'au '}${name[0].toLowerCase()}${name.slice(1)}`, `at ${name}`);

/** Where something happens, for a sentence: the narrows there, else what `nameOf` finds near; null when nothing is known. */
export async function atPlace(p: LatLon, nameOf: (p: LatLon) => Promise<string | null>): Promise<string | null> {
  const narrows = narrowsNear(p.lat, p.lon);
  if (narrows) return atPass(narrows.name);
  const name = await nameOf(p);
  if (!name) return null;
  // The sailor's own place comes as it was named, the others as « Près de… »
  return /^(Près d|Near )/.test(name) ? name[0].toLowerCase() + name.slice(1) : L(`à hauteur de «\u00a0${name}\u00a0»`, `abreast of “${name}”`);
}

export interface FutureWords {
  units: UnitPrefs;
  /** False while the limits are only the default ones. */
  own: boolean;
  /** Where the first break is, in words; null when it has no place or none is known. */
  place: string | null;
  /** The same departure in the forecast the route is planned on; null when it could not be sailed. */
  forecast: JudgedOk | null;
  nowMs: number;
}

/** The count, what breaks first, the arrivals, and what the forecast itself says when it is worse. */
export function futureText(f: Futures, w: FutureWords): string[] {
  const when = clock(f.departureMs, w.nowMs);
  if (f.beyond) return [L(`Départ ${when} : pas de réponse, ces scénarios s’arrêtent avant l’arrivée.`, `Departure ${when}: no answer, these scenarios end before the arrival.`)];
  const n = f.total;
  const limits = w.own ? L('vos limites', 'your limits') : L('les limites par défaut', 'the default limits');
  const many = f.kept > 1;
  const kept =
    f.kept === n
      ? L(`les ${n} scénarios restent dans ${limits}`, `all ${n} scenarios stay within ${limits}`)
      : f.kept === 0
        ? L(`aucun des ${n} scénarios ne reste dans ${limits}`, `none of the ${n} scenarios stays within ${limits}`)
        : L(`${f.kept} scénario${many ? 's' : ''} sur ${n} reste${many ? 'nt' : ''} dans ${limits}`, `${f.kept} of ${n} scenarios stay${many ? '' : 's'} within ${limits}`);
  const out = [L(`Départ ${when} : ${kept}.`, `Departure ${when}: ${kept}.`)];
  const b = f.first;
  if (b) {
    const others = n - f.kept;
    const [words, plural] = BREAK[b.kind];
    const who = f.kept === 0 ? '' : others === 1 ? L('Dans le dernier, ', 'In the last one, ') : L(`Dans les ${others} autres, `, `In the other ${others}, `);
    const what = b.count < others ? L(`d’abord ${words} (${b.count} sur ${others})`, `first ${words} (${b.count} of ${others})`) : L(`${plural ? 'ce sont' : 'c’est'} ${words}`, `it is ${words}`);
    const time = b.tMs === null ? '' : L(`, vers ${around(b.tMs, f.departureMs)}`, `, around ${around(b.tMs, f.departureMs)}`);
    const where = b.km !== null && b.km < 1 ? L(', dès le départ', ', from the start') : `${time}${w.place ? `, ${w.place}` : ''}`;
    const line = `${who}${what}${where}.`;
    out.push(line[0].toUpperCase() + line.slice(1));
  }
  const figures: string[] = [];
  if (f.arrivals) {
    const [from, to] = [Math.floor(f.arrivals[0] / STEP_MS), Math.ceil(f.arrivals[1] / STEP_MS)].map((x) => clock(x * STEP_MS, f.departureMs));
    figures.push(from === to ? L(`arrivée vers ${from}`, `arrival around ${from}`) : L(`arrivée entre ${from} et ${to}`, `arrival between ${from} and ${to}`));
  }
  if (f.gustKn) {
    const [lo, hi] = f.gustKn.map((kn) => windNumber(kn, w.units));
    const top = windText(f.gustKn[1], w.units);
    figures.push(lo === hi ? L(`rafale la plus forte ${top}`, `strongest gust ${top}`) : L(`rafale la plus forte de ${lo} à ${top}`, `strongest gust ${lo} to ${top}`));
  }
  if (figures.length) {
    const most = f.arrived < n ? L(`Parmi les ${f.arrived} scénarios qui arrivent, 8 sur 10`, `Of the ${f.arrived} scenarios that arrive, 8 in 10`) : L('8 scénarios sur 10', '8 scenarios in 10');
    out.push(L(`${most} : ${figures.join(', ')}.`, `${most}: ${figures.join(', ')}.`));
  }
  const d = w.forecast;
  if (!d) return out;
  const over = d.breaches.filter((x) => !x.endsWith('Unknown'));
  // Where no scenario fits either, there is nothing to set against the count
  if (over.length && f.kept > 0) {
    const why = over.map((x) => BREACH_WORDS[x]).join(', ');
    out.push(L(`La prévision du trajet, elle, met ce départ hors limites : ${why}.`, `The forecast of the route itself puts this departure outside the limits: ${why}.`));
  }
  if (d.maxGustKn !== null && f.gustMaxKn !== null && d.maxGustKn > f.gustMaxKn + 0.5) {
    const kn = windText(d.maxGustKn, w.units);
    out.push(over.length ? L(`Ses rafales (${kn}) dépassent celles de tous les scénarios.`, `Its gusts (${kn}) are above those of every scenario.`) : L(`La prévision du trajet annonce des rafales plus fortes (${kn}) que tous les scénarios : comptez sur elle.`, `The forecast of the route gives stronger gusts (${kn}) than every scenario: go by it.`));
  }
  return out;
}

export interface FuturesInput {
  client: PointClient;
  /** The track and the boat, as the comparison sailed them. */
  input: Omit<SweepInput, 'wind'>;
  sampleKm: number[];
  waveAt: WaveFn;
  /** The same route in the forecast itself. */
  sail: Sail;
  /** The departures compared, judged on the limits as they are. */
  results: () => readonly JudgedDeparture[];
  /** The departure looked at. */
  planned: () => number;
  limits: () => DepartureLimits;
  own: () => boolean;
  units: () => UnitPrefs;
  /** The name of what is near a place, « Près du Palais »; null when nothing is known there. */
  nameOf: (p: LatLon) => Promise<string | null>;
  onTake: (departureMs: number) => void;
  announce: (text: string) => void;
  /** Says a request failed, with a way to try again. */
  onFailure: (host: HTMLElement, e: unknown, retry: () => void) => void;
}
export interface FuturesView {
  root: HTMLElement;
  /** The limits, the units or the departure changed. */
  update: () => void;
}

interface Loaded {
  ensemble: Ensemble;
  places: Place[];
  scenarios: Scenario[];
  stale: boolean;
  fetchedAt: number;
}

export function createFutures(o: FuturesInput): FuturesView {
  const id = uid('futures');
  const root = h('section.futures', { 'aria-labelledby': id, 'data-testid': 'futures' });
  const title = () => h('h4.futures__title', { id, tabindex: '-1' }, L('Et si la prévision se trompe ?', 'What if the forecast is wrong?'));
  const focusTitle = () => root.querySelector<HTMLElement>('.futures__title')?.focus({ preventScroll: true });
  let data: Loaded | null = null;
  let turn = 0;
  const runs = new Map<number, ScenarioRun[]>();
  const names = new Map<number, string>();

  const etaOf = (e: DepartureEval) => (e.ok ? e.etaMs : 0);
  /** `all`: every departure compared, so that another choice asks nothing more; else the ones counted now. */
  const lastEta = (all: boolean) => Math.max(o.planned(), etaOf(o.sail(o.planned())), ...(all ? o.results() : pickDepartures(o.planned(), o.results())).map(etaOf));
  const wanted = () => chooseEnsemble(lastEta(false), Date.now());
  const request = (e: Ensemble) => {
    const places = futurePlaces(o.input.points, e.gridKm);
    return { places, ...futuresRequest(places, e, lastEta(true), Date.now()) };
  };

  function idle() {
    const share = Math.max(1, Math.round((100 * request(wanted()).cost) / CEILINGS.day));
    root.replaceChildren(
      h('button.btn', { type: 'button', id, 'data-testid': 'futures-ask', onclick: () => void ask() }, L('Et si la prévision se trompe ?', 'What if the forecast is wrong?')),
      h('p.futures__hint', null, L(`Compte les scénarios d’une prévision d’ensemble qui restent dans vos limites. Une demande, environ ${share}\u00a0% du quota gratuit du jour.`, `Counts the scenarios of an ensemble forecast that stay within your limits. One request, about ${share}% of the free quota of the day.`))
    );
  }

  async function load(e: Ensemble): Promise<Loaded | null> {
    const { places, url, cost } = request(e);
    try {
      const res = await o.client.get<EnsembleBlock | EnsembleBlock[]>(url, { cost, ttlMs: TTL_MS });
      const scenarios = scenariosFrom(Array.isArray(res.data) ? res.data : [res.data], places);
      return scenarios.length ? { ensemble: e, places, scenarios, stale: res.stale, fetchedAt: res.fetchedAt } : null;
    } catch (err) {
      // Outside its area, the service refuses the whole request
      if (err instanceof UpstreamError && err.status === 400) return null;
      throw err;
    }
  }

  async function ask() {
    const mine = ++turn;
    root.replaceChildren(title(), h('div.state', { role: 'status' }, h('div.skeleton.futures__skeleton'), L('Chargement des scénarios…', 'Loading the scenarios…')));
    focusTitle();
    try {
      const e = wanted();
      const got = (await load(e)) ?? (e === ENSEMBLES.fine ? await load(ENSEMBLES.coarse) : null);
      if (mine !== turn) return;
      if (!got) throw new Error('no ensemble here');
      data = got;
      runs.clear();
      await show(true);
    } catch (e) {
      if (mine !== turn) return;
      root.replaceChildren(title());
      o.onFailure(root, e, () => void ask());
    }
  }

  async function placeOf(km: number): Promise<string> {
    const key = Math.round(km);
    let name = names.get(key);
    if (name === undefined) {
      const { points } = o.input;
      const p = km >= pathLength(points) ? points[points.length - 1] : samplePolyline(points, Math.max(0.1, km))[1];
      const nm = Math.max(1, Math.round(km / KM_PER_NM));
      name = (await atPlace(p, o.nameOf).catch(() => null)) ?? L(`à ${nm}\u00a0NM du départ`, `${nm}\u00a0NM from the start`);
      names.set(key, name);
    }
    return name;
  }

  async function show(speak: boolean) {
    const d = data!;
    const mine = ++turn;
    const looked = o.planned();
    const others = pickDepartures(looked, o.results());
    const limits = o.limits();
    const counted: Futures[] = [];
    for (const ms of [looked, ...others.map((x) => x.departureMs)]) {
      const sailed = runs.get(ms) ?? (await sailScenarios(d.scenarios, o.input, ms, o.sampleKm, o.waveAt, { isCancelled: () => mine !== turn }));
      if (!sailed) return;
      runs.set(ms, sailed);
      counted.push(countFutures(ms, sailed, limits));
    }
    const said = await Promise.all(
      counted.map(async (f) => {
        const e = o.sail(f.departureMs);
        const place = f.first?.pass ? atPass(f.first.pass) : f.first && f.first.km !== null ? await placeOf(f.first.km) : null;
        return futureText(f, { units: o.units(), own: o.own(), place, forecast: e.ok ? judge(e, limits) : null, nowMs: Date.now() });
      })
    );
    if (mine !== turn) return;
    const better = clearlyBetter(counted, others);
    const hadFocus = root.contains(document.activeElement);
    root.replaceChildren(
      title(),
      ...(d.stale ? [h('p.futures__note', null, L(`Scénarios hors ligne du ${staleFmt.format(d.fetchedAt)} : ils peuvent avoir changé.`, `Offline scenarios of ${staleFmt.format(d.fetchedAt)}: they may have changed.`))] : []),
      h('ul.futures__list', null, ...said.map(([lead, ...rest], i) => h('li', null, h('strong', null, lead), ...rest.map((x) => h('p', null, x)), i === 0 && better ? betterNode(better, looked) : null))),
      h('p.futures__note', null, caution(d.ensemble, counted, looked)),
      h('details.futures__more', null, h('summary', null, L('D’où vient ce compte', 'Where this count comes from')), ...explain(d).map((x) => h('p', null, x)))
    );
    if (hadFocus) focusTitle();
    if (speak) o.announce(said[0].slice(0, 2).join(' '));
  }

  function betterNode(f: Futures, looked: number): HTMLElement {
    const when = clock(f.departureMs, looked);
    return h(
      'p.futures__better',
      null,
      h('span', null, L(`Le départ ${when} tient dans ${f.kept} scénarios sur ${f.total}.`, `The ${when} departure holds in ${f.kept} of ${f.total} scenarios.`)),
      h('button.btn', { type: 'button', 'data-testid': 'futures-take', onclick: () => o.onTake(f.departureMs) }, icon(ICONS.check), sameDay(f.departureMs, looked) ? L(`Partir à ${when}`, `Leave at ${when}`) : L(`Partir ${when}`, `Leave ${when}`))
    );
  }

  /** What the count does not say, always in sight. */
  function caution(e: Ensemble, all: Futures[], looked: number): string {
    const known = all.filter((f) => !f.beyond);
    const met = o.sail(looked);
    return [
      L(`Un compte de scénarios, pas une garantie. Ensemble ${e.label}, maille de ${e.gridKm}\u00a0km : elle lisse les rafales et les effets de côte, ce compte peut donc être trop optimiste près de terre.`, `A count of scenarios, not a guarantee. ${e.label} ensemble, ${e.gridKm}\u00a0km grid: it smooths gusts and coastal effects, so this count can be too optimistic near land.`),
      met.ok ? streamReserve(met.passages) : '',
      known.some((f) => f.gustUnchecked) ? L('Rafales non vérifiées sur tout ou partie du trajet : cet ensemble ne les donne pas ici.', 'Gusts not checked over all or part of the route: this ensemble does not give them here.') : '',
      known.some((f) => f.waveUnchecked) ? L('Vagues non vérifiées sur tout ou partie du trajet.', 'Waves not checked over all or part of the route.') : L('Vagues : une seule prévision, la même pour tous les scénarios.', 'Waves: a single forecast, the same for every scenario.'),
      etaOf(met) - Date.now() < ALIKE_MS ? L('À moins d’un jour, les scénarios se ressemblent encore : leur accord ne prouve pas que la prévision est juste.', 'Less than a day ahead, the scenarios are still much alike: their agreement does not prove the forecast right.') : ''
    ].filter(Boolean).join(' ');
  }

  function explain(d: Loaded): string[] {
    const every = Math.round(pathLength(o.input.points) / Math.max(1, d.places.length - 1));
    return [
      L(`Le même trajet et le même bateau sont rejoués avec le vent de chacun des ${d.scenarios.length} scénarios, lu en ${d.places.length} points, un tous les ${every}\u00a0km environ.`, `The same track and the same boat are sailed again with the wind of each of the ${d.scenarios.length} scenarios, read at ${d.places.length} points, about one every ${every}\u00a0km.`),
      L('Vos limites sont comparées aux rafales de cet ensemble telles quelles. Un modèle fin comme AROME voit des rafales, sous un grain ou près d’une côte, que celui-ci ne peut pas voir.', 'Your limits are compared with the gusts of this ensemble as they are. A fine model such as AROME sees gusts, under a squall or near a coast, that this one cannot see.'),
      L('Tous les scénarios viennent du même centre de calcul : s’ils se trompent ensemble, ce compte ne le montre pas.', 'All the scenarios come from the same forecasting centre: if they are wrong together, this count does not show it.')
    ];
  }

  function update() {
    // The fine ensemble stops sooner: for a later departure the other one has to be asked
    if (data?.ensemble === ENSEMBLES.fine && wanted() !== ENSEMBLES.fine) data = null;
    if (data) return void show(false);
    turn++;
    idle();
  }
  idle();
  return { root, update };
}
