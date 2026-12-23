/**
 * « Quel modèle avait raison ce matin ? »: in the Modèles tab, one line that sets the models shown
 * against the wind measured by a station close by, and the gap of each beside its name.
 * Without a suitable station, or when anything is missing, nothing is written.
 */
import { L } from '../i18n';
import '../styles/observed.css';
import type { AppContext } from '../app';
import { checkModels, checkStation, HISTORY_S, hourlyMeans, MIN_HOURS, WINDOW_H, type ModelCheck, type ModelHours } from '../data/model-check';
import { distanceKm, observations, REFRESH_MS, type NearStation, type ObservationClient } from '../data/observations';
import { API, buildUrl, estimateCost } from '../data/point-client';
import { formatNumber, formatValue, KN_PER_MS, type UnitPrefs } from '../data/units';
import { h } from '../ui/dom';
import { isOffline } from '../ui/offline-badge';
import { kilometres, PROVIDER_LINKS } from './observed';

export interface RightInput {
  /** The answer these hours come from: the same one is not compared twice. */
  of: object;
  time: number[];
  models: (ModelHours & { name: string })[];
  /** A copy from an earlier day: its past hours are no longer the latest forecasts. */
  stale: boolean;
}

/** Writes the line and, in the order of the models, the text beside each (empty when unknown). */
export type Note = (line: HTMLElement, each: string[]) => void;

/** Up to here the station and the place share the same few cells: the hours of the tab will do. */
const SAME_PLACE_KM = 3;
/** Under this a bias is not worth a sentence: the limit of the « Observé » block. */
const WORTH_MS = 3 / KN_PER_MS;
const VARIABLES = ['wind_speed_10m', 'wind_direction_10m'] as const;

/** A gap between two winds has no Beaufort force. */
const gapUnits = (u: UnitPrefs): UnitPrefs => (u.speed === 'bft' ? { ...u, speed: 'kt' } : u);

export function checkSentence(c: ModelCheck, s: NearStation, name: (api: string) => string, prefs: UnitPrefs): string {
  const units = gapUnits(prefs);
  const gap = (v: number) => formatValue(v, 'speed', units);
  const when = c.hours < WINDOW_H ? L(`Sur ${c.hours} des ${WINDOW_H} dernières heures`, `Over ${c.hours} of the last ${WINDOW_H} hours`) : L(`Sur les ${WINDOW_H} dernières heures`, `Over the last ${WINDOW_H} hours`);
  const where = L(`la station ${s.name} (${kilometres(s.km)})`, `the ${s.name} station (${kilometres(s.km)})`);
  const errors = c.closest.map((api) => c.models.find((m) => m.api === api)!.error);
  const [low, high] = [errors[0], errors[errors.length - 1]];
  const range = gap(low) === gap(high) ? L(`${gap(low)} d’écart`, `${gap(low)} off`) : L(`de ${formatNumber(low, 'speed', units)} à ${gap(high)} d’écart`, `${formatNumber(low, 'speed', units)} to ${gap(high)} off`);
  const [first, ...level] = c.closest.map(name);
  const n = c.closest.length;

  let text: string;
  if (c.models.length === 1) text = L(`${when}, ${first} est à ${gap(low)} en moyenne de ${where}.`, `${when}, ${first} is ${gap(low)} off on average at ${where}.`);
  else if (n === 1) text = L(`${when}, ${first} colle le mieux à ${where} : ${range}.`, `${when}, ${first} is closest to ${where}: ${range}.`);
  else if (n === c.models.length) text = L(`${when}, les modèles se valent face à ${where} : ${range}.`, `${when}, the models are much alike against ${where}: ${range}.`);
  else if (n === 2) text = L(`${when}, ${first} et ${level[0]} collent le mieux à ${where}, sans vainqueur net : ${range}.`, `${when}, ${first} and ${level[0]} are closest to ${where}, with no clear winner: ${range}.`);
  else text = L(`${when}, ${n} modèles sur ${c.models.length} se valent face à ${where} : ${range}.`, `${when}, ${n} models of ${c.models.length} are much alike against ${where}: ${range}.`);

  const worst = c.models.filter((m) => !c.closest.includes(m.api) && Math.abs(m.bias) >= WORTH_MS).sort((a, b) => Math.abs(b.bias) - Math.abs(a.bias))[0];
  if (worst) {
    const by = gap(Math.abs(worst.bias));
    text += worst.bias > 0 ? L(` ${name(worst.api)} annonce ${by} de trop.`, ` ${name(worst.api)} gives ${by} too much.`) : L(` ${name(worst.api)} annonce ${by} de moins.`, ` ${name(worst.api)} gives ${by} too little.`);
  }
  const turned = c.models.filter((m) => m.turn !== null).map((m) => L(`${name(m.api)}, de ${Math.round(Math.abs(m.turn!))}°`, `${name(m.api)}, by ${Math.round(Math.abs(m.turn!))}°`));
  if (turned.length) text += L(` Direction fausse : ${turned.join(' ; ')}.`, ` Wrong direction: ${turned.join('; ')}.`);
  return text;
}

export interface RightDeps {
  client?: Pick<ObservationClient, 'around' | 'history'>;
  clock?: () => number;
}

export function createModelRight(ctx: AppContext, place: { lat: number; lon: number }, deps: RightDeps = {}): { show: (input: RightInput, note: Note) => void; leave: () => void } {
  const client = deps.client ?? observations;
  const clock = deps.clock ?? Date.now;
  let seq = 0;
  let last: { of: object; at: number; check: ModelCheck; station: NearStation } | null = null;

  async function compare(input: RightInput): Promise<{ check: ModelCheck; station: NearStation } | null> {
    const now = Math.floor(clock() / 1000);
    const station = checkStation(await client.around(place.lat, place.lon), place, now);
    if (!station) return null;
    const readings = await client.history(station.id, HISTORY_S);
    const latest = now - (((now - input.time[0]) % 3600) + 3600) % 3600;
    const marks = Array.from({ length: WINDOW_H }, (_, i) => latest - i * 3600);
    if (hourlyMeans(readings, marks).filter(Boolean).length < MIN_HOURS) return null;
    const held = input.time.filter((t) => marks.includes(t)).length;
    let hours: { time: number[]; models: ModelHours[] } = input;
    if (held < MIN_HOURS || distanceKm(station, place) > SAME_PLACE_KM) hours = await forecastAtStation(station, input.models.map((m) => m.api));
    const check = checkModels({ ...hours, readings, now });
    return check && { check, station };
  }

  /** The past hours come from the latest runs put end to end, never from a reanalysis. */
  async function forecastAtStation(s: NearStation, apis: string[]): Promise<{ time: number[]; models: ModelHours[] }> {
    const url = buildUrl(API.forecast, { latitude: s.lat.toFixed(4), longitude: s.lon.toFixed(4), hourly: [...VARIABLES], models: apis, past_hours: WINDOW_H, forecast_hours: 2, wind_speed_unit: 'ms', timeformat: 'unixtime' });
    const r = await ctx.client.get<{ hourly: Record<string, (number | null)[]> }>(url, { cost: estimateCost({ variables: VARIABLES.length, models: apis.length, days: 1 }), ttlMs: 30 * 60_000 });
    if (r.stale) throw new Error('old copy');
    const { hourly } = r.data;
    const series = (variable: string, api: string) => hourly[`${variable}_${api}`] ?? (apis.length === 1 ? hourly[variable] : undefined) ?? [];
    return { time: (hourly.time ?? []).map(Number), models: apis.map((api) => ({ api, speed: series(VARIABLES[0], api), dir: series(VARIABLES[1], api) })) };
  }

  function write(input: RightInput, { check, station }: { check: ModelCheck; station: NearStation }, note: Note) {
    const { units } = ctx.settings.get();
    const names = new Map(input.models.map((m) => [m.api, m.name]));
    const [credit, href] = PROVIDER_LINKS[station.provider];
    const line = h(
      'div.model-right',
      null,
      h('p', null, checkSentence(check, station, (api) => names.get(api) ?? api, units)),
      h(
        'p.model-right__limits',
        null,
        L(
          'Ce sont les dernières prévisions pour ces heures, pas celles d’hier. Avoir eu raison ne garantit rien pour la suite, et une station peut être abritée. Mesures : ',
          'These are the latest forecasts for those hours, not yesterday’s. Having been right promises nothing for the hours to come, and a station can be sheltered. Measures: '
        ),
        h('a', { href, target: '_blank', rel: 'noopener' }, credit),
        L(', via winds.mobi.', ', via winds.mobi.')
      )
    );
    const each = input.models.map((m) => {
      const e = check.models.find((x) => x.api === m.api);
      return e ? L(`écart ${formatValue(e.error, 'speed', gapUnits(units))}`, `${formatValue(e.error, 'speed', gapUnits(units))} off`) : '';
    });
    note(line, each);
  }

  return {
    show: (input, note) => {
      const mine = ++seq;
      // A redraw (units, theme, back on the tab) of the same forecast
      if (last?.of === input.of && clock() - last.at < REFRESH_MS) return write(input, last, note);
      if (input.stale || !input.time.length || (ctx.connectivity && isOffline(ctx.connectivity))) return;
      compare(input).then(
        (r) => {
          if (!r) return;
          last = { of: input.of, at: clock(), ...r };
          if (mine === seq) write(input, r, note);
        },
        // The tab is complete without this line
        () => undefined
      );
    },
    leave: () => void seq++
  };
}
