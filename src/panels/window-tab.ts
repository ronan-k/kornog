/**
 * « Quand sortir ? » tab: when can I go sailing? The sailor sets limits (wind range, gusts, sea, rain, length
 * of the outing, daylight); the tab rates the next ten days hour by hour, lists the three best
 * windows and says which limit blocks most when there is none.
 *
 * Data: one forecast call (wind, gusts, rain, daylight) and one marine call (waves), hourly over
 * 10 days: about one weighted request each. The ensemble API is not used: 30 members would cost
 * several times more than the rest of the tab.
 */
import { wavesOutside } from '../data/tides';
import { L, LOCALE } from '../i18n';
import type { AppContext } from '../app';
import { API, buildUrl, estimateCost, UpstreamError } from '../data/point-client';
import { parseStoredObject, safeStorage } from '../state/storage';
import { dayKey } from '../data/day';
import { convert, formatNumber, formatValue, toBase, unitLabel, type UnitKind, type UnitPrefs } from '../data/units';
import { advancedFold, differing, type AdvancedFold } from '../ui/advanced';
import { h, uid } from '../ui/dom';
import { formatDay, reportZone, TabLoader, type OpenMeteoHourly, type PlaceCallbacks, type TabView } from './charts';
import { officialNote } from './official';
import { daySamples, dayWords } from './day-outlook';
import {
  CAUTIOUS_LIMITS,
  classifyHour,
  DEFAULT_WINDOW_LIMITS,
  findWindows,
  limitingFactorSummary,
  nogoKind,
  type Factor,
  type HourStatus,
  type HourVerdict,
  type HourSample,
  type NogoKind,
  type Window,
  type WindowLimits
} from './window';
import { slackSentence, streamSentence } from './tide-view';

const DAYS = 10;
const FORECAST_VARIABLES = ['wind_speed_10m', 'wind_gusts_10m', 'precipitation', 'is_day'] as const;
const MARINE_VARIABLES = ['wave_height'] as const;
const TOP = 3;

interface Hourly extends OpenMeteoHourly {
  hourly: Record<string, (number | null)[]>;
}
interface WindowData {
  forecast: Hourly;
  marine: Hourly | null;
}

export const FACTOR_LABEL: Record<Factor, string> = {
  windMin: L('trop calme', 'too calm'),
  windMax: L('vent trop fort', 'too much wind'),
  gust: L('rafales', 'gusts'),
  wave: L('mer', 'sea'),
  rain: L('pluie', 'rain'),
  night: L('nuit', 'night'),
  missing: L('donnée manquante', 'no data')
};

const STATUS_LABEL: Record<HourStatus, string> = { ok: L('Favorable', 'Good'), marginal: L('Limite', 'Borderline'), nogo: L('Hors limites', 'Outside limits') };

/** Why an hour is out: too much and too little wind must not look the same. */
const KIND_LABEL: Record<NogoKind, string> = {
  danger: L('Trop fort : vent, rafales ou mer', 'Too strong: wind, gusts or sea'),
  calm: L('Trop calme', 'Too calm'),
  rain: L('Pluie', 'Rain'),
  night: L('Nuit', 'Night'),
  missing: L('Donnée manquante', 'No data')
};

/** The verdict of an hour in words. Too calm is said as such: it is no refusal. */
function hourWords(v: Pick<HourVerdict, 'status' | 'blockers' | 'limiting'>): string {
  if (v.status === 'ok') return STATUS_LABEL.ok;
  if (v.status === 'nogo' && v.blockers.every((f) => f === 'windMin')) return KIND_LABEL.calm;
  return `${STATUS_LABEL[v.status]}${L(' : ', ': ')}${(v.status === 'nogo' ? v.blockers : [v.limiting!]).map((f) => FACTOR_LABEL[f]).join(', ')}`;
}

const cellClass = (v: Pick<HourVerdict, 'status' | 'blockers'>) => (v.status === 'nogo' ? `is-nogo is-${nogoKind(v.blockers)}` : `is-${v.status}`);

/** The sailor's own limits, kept while a ready-made profile is tried. */
const OWN_KEY = 'kornog.window-own.v1';
const LIMIT_KEYS = Object.keys(DEFAULT_WINDOW_LIMITS) as (keyof WindowLimits)[];
const sameLimits = (a: WindowLimits, b: WindowLimits) => LIMIT_KEYS.every((k) => (typeof a[k] === 'number' ? Math.abs((a[k] as number) - (b[k] as number)) < 0.005 : a[k] === b[k]));

/** One of the choices offered ready-made. */
export const readyMade = (l: WindowLimits): boolean => sameLimits(l, CAUTIOUS_LIMITS) || sameLimits(l, DEFAULT_WINDOW_LIMITS);

function storedOwn(): WindowLimits | null {
  const v = parseStoredObject(safeStorage()?.getItem(OWN_KEY));
  return LIMIT_KEYS.every((k) => typeof v[k] === typeof DEFAULT_WINDOW_LIMITS[k]) ? (v as unknown as WindowLimits) : null;
}

const clockFormats = new Map<string, Intl.DateTimeFormat>();
function clock(t: number, tz: string): string {
  let f = clockFormats.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz });
    } catch {
      f = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });
    }
    clockFormats.set(tz, f);
  }
  return f.format(t * 1000);
}
const localHour = (t: number, tz: string) => Number(clock(t, tz).slice(0, 2));
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** « Sam. 21, 10:00–14:00 », or both days when the window crosses midnight. */
export function windowTitle(w: Pick<Window, 'start' | 'end'>, tz: string): string {
  const day = (t: number) => capital(formatDay(t, tz));
  // The window ends at the end of its last hour: 00:00 belongs to the day before
  const lastHour = w.end - 3600;
  if (dayKey(w.start, tz) === dayKey(lastHour, tz)) return `${day(w.start)}, ${clock(w.start, tz)}–${clock(w.end, tz)}`;
  return `${day(w.start)}, ${clock(w.start, tz)} → ${day(lastHour)}, ${clock(w.end, tz)}`;
}

function windowFacts(w: Window, prefs: UnitPrefs): string {
  const vals = (pick: (s: HourSample) => number | null) => w.hours.map((x) => pick(x.sample)).filter((v): v is number => v !== null);
  const wind = vals((s) => s.wind);
  const gust = vals((s) => s.gust);
  const wave = vals((s) => s.wave);
  const rain = vals((s) => s.rain);
  const parts: string[] = [];
  if (wind.length) {
    const lo = Math.min(...wind);
    const hi = Math.max(...wind);
    parts.push(L(`vent ${formatNumber(lo, 'speed', prefs)}–${formatValue(hi, 'speed', prefs)}`, `wind ${formatNumber(lo, 'speed', prefs)}–${formatValue(hi, 'speed', prefs)}`));
  }
  if (gust.length) parts.push(L(`rafales ${formatValue(Math.max(...gust), 'speed', prefs)}`, `gusts ${formatValue(Math.max(...gust), 'speed', prefs)}`));
  if (wave.length) parts.push(L(`mer ${formatValue(Math.max(...wave), 'waveHeight', prefs)}`, `sea ${formatValue(Math.max(...wave), 'waveHeight', prefs)}`));
  if (rain.length && Math.max(...rain) > 0) parts.push(L(`pluie ${formatValue(Math.max(...rain), 'precipitation', prefs, true)}`, `rain ${formatValue(Math.max(...rain), 'precipitation', prefs, true)}`));
  return parts.join(' · ');
}

export function createWindowTab(ctx: AppContext, place: { lat: number; lon: number }, cb?: PlaceCallbacks): TabView {
  const forecastUrl = buildUrl(API.forecast, {
    latitude: place.lat.toFixed(4),
    longitude: place.lon.toFixed(4),
    hourly: [...FORECAST_VARIABLES],
    forecast_days: DAYS,
    timezone: 'auto',
    wind_speed_unit: 'ms',
    timeformat: 'unixtime'
  });
  const marineUrl = buildUrl(API.marine, {
    latitude: place.lat.toFixed(4),
    longitude: place.lon.toFixed(4),
    hourly: [...MARINE_VARIABLES],
    forecast_days: DAYS,
    timezone: 'auto',
    timeformat: 'unixtime'
  });

  const limits = () => ctx.settings.get().window;
  const controls = createControls(ctx, () => loader.render());

  const loader = new TabLoader<WindowData>(
    ctx,
    {
      skeletonCount: 2,
      fetch: async () => {
        const [forecast, marine] = await Promise.all([
          ctx.client.get<Hourly>(forecastUrl, { cost: estimateCost({ variables: FORECAST_VARIABLES.length, days: DAYS }), ttlMs: 60 * 60_000 }),
          // An inland point is refused or empty: waves are then missing, and a missing value is never ok
          ctx.client
            .get<Hourly>(marineUrl, { cost: estimateCost({ variables: MARINE_VARIABLES.length, days: DAYS }), ttlMs: 60 * 60_000 })
            .catch((err) => {
              if (err instanceof UpstreamError && err.status >= 400 && err.status < 500) return null;
              throw err;
            })
        ]);
        return {
          data: { forecast: forecast.data, marine: marine?.data ?? null },
          stale: forecast.stale || (marine?.stale ?? false),
          fetchedAt: Math.min(forecast.fetchedAt, marine?.fetchedAt ?? forecast.fetchedAt)
        };
      },
      empty: (d) => (d.forecast?.hourly?.time?.length ? null : L('Pas de prévision pour ce point.', 'No forecast for this point.')),
      onLoaded: (d) => reportZone(cb, d.forecast),
      draw: (d, body) => drawWindows(ctx, place, d, limits(), body, controls.change)
    },
    controls.el
  );
  loader.el.append(controls.advanced.root);
  void loader.load();
  return {
    el: loader.el,
    render: () => {
      controls.sync();
      loader.render();
    },
    suspend: () => loader.suspend(),
    destroy: () => loader.destroy()
  };
}

interface FieldSpec {
  key: 'windMin' | 'windMax' | 'gustMax' | 'waveMax' | 'rainMax';
  label: string;
  kind: UnitKind;
  rate?: boolean;
  step: (p: UnitPrefs) => string;
}

const FIELDS: FieldSpec[] = [
  { key: 'windMin', label: L('Vent moyen min', 'Min mean wind'), kind: 'speed', step: (p) => (p.speed === 'ms' ? '0.5' : '1') },
  { key: 'windMax', label: L('Vent moyen max', 'Max mean wind'), kind: 'speed', step: (p) => (p.speed === 'ms' ? '0.5' : '1') },
  { key: 'gustMax', label: L('Rafales max', 'Max gusts'), kind: 'speed', step: (p) => (p.speed === 'ms' ? '0.5' : '1') },
  { key: 'waveMax', label: L('Mer max', 'Max sea'), kind: 'waveHeight', step: () => '0.1' },
  { key: 'rainMax', label: L('Pluie max', 'Max rain'), kind: 'precipitation', rate: true, step: (p) => (p.precipitation === 'in' ? '0.01' : '0.1') }
];

/**
 * A typed limit in base units. In Beaufort a minimum is the lower bound of the typed force (what
 * toBase gives), but a maximum must let force N itself through: it is stored as the upper bound of
 * force N, which still reads N in the field.
 */
export function limitToBase(key: FieldSpec['key'], value: number, kind: UnitKind, prefs: UnitPrefs): number {
  if (prefs.speed === 'bft' && kind === 'speed' && (key === 'windMax' || key === 'gustMax')) {
    const force = Math.max(0, Math.min(12, Math.round(value)));
    // Force 12 has no upper bound: any storm stays within it
    return force >= 12 ? toBase(12, kind, prefs) * 2 : toBase(force + 1, kind, prefs) - 0.01;
  }
  return toBase(value, kind, prefs);
}

/** The limits form, in the user's units, saved to the settings on every change. */
function createControls(ctx: AppContext, onChange: () => void): { el: HTMLElement; advanced: AdvancedFold; sync: () => void; change: () => void } {
  const prefs = () => ctx.settings.get().units;
  const inputs = new Map<string, { input: HTMLInputElement; unit: HTMLElement; spec: FieldSpec }>();
  const note = h('p.small.muted.window-limits__note', { role: 'status' });
  const active = h('p.window-limits__active', { 'data-testid': 'window-active' });

  const limits = () => ctx.settings.get().window;
  let own = storedOwn();
  const keepOwn = () => {
    const l = limits();
    if (readyMade(l)) return;
    own = { ...l };
    try {
      safeStorage()?.setItem(OWN_KEY, JSON.stringify(own));
    } catch {
      // private mode: kept as long as the tab
    }
  };
  const save = (patch: Partial<WindowLimits>) => {
    ctx.settings.update({ window: { ...limits(), ...patch } });
    keepOwn();
    syncProfiles();
    checkRange();
    sayActive();
    onChange();
  };
  const profiles: { label: string; get: () => WindowLimits | null }[] = [
    { label: L('Débutant, prudent', 'Beginner, cautious'), get: () => CAUTIOUS_LIMITS },
    { label: 'Standard', get: () => DEFAULT_WINDOW_LIMITS },
    { label: L('Les miennes', 'Mine'), get: () => own }
  ];
  const chips = profiles.map((p) =>
    h('button.chip', {
      type: 'button',
      onclick: () => {
        const next = p.get();
        if (!next) return;
        keepOwn();
        ctx.settings.update({ window: { ...next } });
        sync();
        onChange();
      }
    }, p.label)
  );
  const syncProfiles = () => {
    const l = limits();
    profiles.forEach((p, i) => {
      const x = p.get();
      chips[i].hidden = !x;
      chips[i].setAttribute('aria-pressed', String(!!x && sameLimits(l, x) && (i < 2 || !readyMade(l))));
    });
  };

  const fields = FIELDS.map((spec) => {
    const id = uid(`win-${spec.key}`);
    const input = h('input.input.input--number', { id, type: 'number', min: '0', inputmode: 'decimal' });
    const unit = h('span.field__unit');
    input.addEventListener('change', () => {
      const v = Number(input.value.replace(',', '.'));
      if (!Number.isFinite(v) || v < 0) return sync();
      save({ [spec.key]: limitToBase(spec.key, v, spec.kind, prefs()) });
    });
    inputs.set(spec.key, { input, unit, spec });
    return h('div.field', null, h('label', { for: id }, spec.label), h('div.field__row', null, input, unit));
  });

  const durationId = uid('win-duration');
  const duration = h('input.input.input--number', { id: durationId, type: 'number', min: '1', max: '24', step: '1', inputmode: 'numeric' });
  duration.addEventListener('change', () => {
    const v = Math.round(Number(duration.value));
    if (!Number.isFinite(v) || v < 1 || v > 24) return sync();
    save({ durationH: v });
  });
  const day = h('input', { type: 'checkbox', role: 'switch', onchange: () => save({ daylightOnly: day.checked }) });

  const checkRange = () => {
    const l = limits();
    note.textContent = l.windMin > l.windMax ? L('Le vent minimum dépasse le maximum : aucun créneau n’est possible.', 'The minimum wind is above the maximum: no window is possible.') : '';
  };

  /** A green window depends on them: said in full, the figures being folded away. */
  const sayActive = () => {
    const l = limits();
    const p = prefs();
    const speed = (v: number) => formatValue(v, 'speed', p);
    const what = [
      L(`vent ${formatNumber(l.windMin, 'speed', p)} à ${speed(l.windMax)}`, `wind ${formatNumber(l.windMin, 'speed', p)} to ${speed(l.windMax)}`),
      L(`rafales ${speed(l.gustMax)}`, `gusts ${speed(l.gustMax)}`),
      L(`mer ${formatValue(l.waveMax, 'waveHeight', p)}`, `sea ${formatValue(l.waveMax, 'waveHeight', p)}`),
      L(`pluie ${formatValue(l.rainMax, 'precipitation', p, true)}`, `rain ${formatValue(l.rainMax, 'precipitation', p, true)}`),
      L(`${l.durationH} h au moins`, `${l.durationH} h at least`),
      l.daylightOnly ? L('de jour', 'by day') : L('de jour et de nuit', 'by day and night')
    ].join(', ');
    active.textContent = ctx.settings.get().windowChosen ? L(`Vos limites : ${what}`, `Your limits: ${what}`) : L(`Limites par défaut : ${what}`, `Default limits: ${what}`);
  };

  const sync = () => {
    const l = limits();
    const p = prefs();
    for (const { input, unit, spec } of inputs.values()) {
      const v = convert(l[spec.key], spec.kind, p);
      input.value = String(Math.round(v * 100) / 100);
      input.step = spec.step(p);
      unit.textContent = unitLabel(spec.kind, p, spec.rate);
    }
    duration.value = String(l.durationH);
    day.checked = l.daylightOnly;
    syncProfiles();
    checkRange();
    sayActive();
    advanced.sync();
  };
  const advanced = advancedFold(
    {
      testid: 'window-advanced',
      // A ready-made choice is made in sight
      changed: () => (readyMade(limits()) ? 0 : differing(limits(), DEFAULT_WINDOW_LIMITS, LIMIT_KEYS)),
      reset: () => {
        keepOwn();
        ctx.settings.update({ window: { ...DEFAULT_WINDOW_LIMITS } });
        ctx.settings.update({ windowChosen: false });
        sync();
        onChange();
      }
    },
    h(
      'form.window-limits__form',
      { 'aria-label': L('Limites de la sortie', 'Limits for the outing'), onsubmit: (e: Event) => e.preventDefault() },
      h('p.window-limits__hint', null, L('Ces limites sont des repères à adapter au bateau, au plan d’eau et à l’équipage, pas une règle de sécurité.', 'These limits are starting points to adapt to the boat, the waters and the crew, not a safety rule.')),
      h('div.window-limits__grid', null, ...fields, h('div.field', null, h('label', { for: durationId }, L('Durée de sortie', 'Length of outing')), h('div.field__row', null, duration, h('span.field__unit', null, 'h')))),
      h('label.switch', null, day, h('span.switch__track', { 'aria-hidden': 'true' }), h('span', null, L('Heures de jour uniquement', 'Daylight hours only'))),
      note
    )
  );
  keepOwn();
  sync();

  const el = h(
    'div.window-limits',
    null,
    h('div.window-profiles', { role: 'group', 'aria-label': L('Limites toutes prêtes', 'Ready-made limits') }, chips),
    active
  );
  return { el, advanced, sync, change: () => advanced.open(inputs.get('windMin')!.input) };
}

function drawWindows(ctx: AppContext, place: { lat: number; lon: number }, d: WindowData, l: WindowLimits, body: HTMLElement, change: () => void): void {
  const prefs = ctx.settings.get().units;
  const tz = d.forecast.timezone || 'UTC';
  const samples = daySamples(d.forecast, d.marine, place, Date.now() / 1000);
  if (!samples.length) {
    body.append(h('div.state', { role: 'status' }, h('p', null, L('Pas de prévision à venir pour ce point.', 'No forecast ahead for this point.'))));
    return;
  }
  const { windows, blockers } = findWindows(samples, l);
  // Every hour is rated, windows or not
  const status = new Map<number, HourVerdict & { sample: HourSample }>();
  for (const s of samples) status.set(s.t, { ...classifyHour(s, l), sample: s });

  const seaMissing = samples.every((s) => s.wave === null);
  const outside = seaMissing ? null : wavesOutside(place.lat, place.lon);
  const cards = h('ol.window-cards', { 'aria-label': L('Meilleurs créneaux', 'Best windows') });
  const strip = createStrip(ctx, samples, status, tz, l);

  if (windows.length) {
    windows.slice(0, TOP).forEach((w) => {
      const meta = L(`${Math.round((w.end - w.start) / 3600)} h · qualité ${Math.round(w.score * 100)} %${w.hours.some((x) => x.status === 'marginal') ? ' · avec des heures limites' : ''}`, `${Math.round((w.end - w.start) / 3600)} h · quality ${Math.round(w.score * 100)}%${w.hours.some((x) => x.status === 'marginal') ? ' · with borderline hours' : ''}`);
      const card = h(
        'button.window-card',
        // Named by what it shows, so that a voice command can say what is on screen; the list numbers it
        { type: 'button', 'aria-pressed': 'false' },
        h('span.window-card__title', null, windowTitle(w, tz)),
        h('span.window-card__facts', null, windowFacts(w, prefs)),
        h('span.window-card__meta', null, meta),
        h('span.sr-only', null, L('. Montrer sur la frise.', '. Show on the timeline.'))
      );
      card.addEventListener('click', () => {
        const on = card.getAttribute('aria-pressed') !== 'true';
        for (const c of cards.querySelectorAll('button')) c.setAttribute('aria-pressed', 'false');
        card.setAttribute('aria-pressed', String(on));
        strip.highlight(on ? w : null);
      });
      cards.append(h('li', null, card));
    });
    body.append(h('h3.window-heading', null, windows.length > TOP ? L(`Les ${TOP} meilleurs créneaux sur ${windows.length}`, `The ${TOP} best windows out of ${windows.length}`) : windows.length === 1 ? L('Un créneau', 'One window') : L(`${windows.length} créneaux, le meilleur d’abord`, `${windows.length} windows, best first`)), cards);
  } else {
    const fmt = {
      speed: (v: number) => formatValue(v, 'speed', prefs),
      wave: (v: number) => formatValue(v, 'waveHeight', prefs),
      outside: !!outside,
      rain: (v: number) => formatValue(v, 'precipitation', prefs, true)
    };
    body.append(
      h(
        'div.state.window-none',
        { role: 'status' },
        h('p', null, limitingFactorSummary(blockers, l, samples.length, fmt)),
        h('button.btn', { type: 'button', onclick: change }, L('Modifier les limites', 'Change the limits'))
      )
    );
  }
  if (outside) body.append(h('p.window-stream', { role: 'note' }, outside));
  // A good wind says nothing of a race running at six knots
  const stream = streamSentence(place.lat, place.lon, Date.now() / 1000, tz, prefs);
  if (stream)
    body.append(h('p.window-stream', { role: 'note' }, h('strong', null, L('Le courant n’est pas dans ces créneaux. ', 'These windows leave out the tidal stream. ')), L(`${stream} ${slackSentence(place.lat, place.lon, Date.now() / 1000, tz, prefs) ?? ''} Voir l’onglet Mer.`, `${stream} ${slackSentence(place.lat, place.lon, Date.now() / 1000, tz, prefs) ?? ''} See the Sea tab.`)));
  if (seaMissing) body.append(h('p.small.muted', null, L('Pas de données de mer pour ce point : l’état de la mer ne peut pas être vérifié, ces heures sont donc écartées.', 'No sea data for this point: the sea state cannot be checked, so these hours are ruled out.')));
  body.append(h('h3.window-heading', null, L(`Les ${DAYS} prochains jours, heure par heure`, `The next ${DAYS} days, hour by hour`)), strip.el, legend(), officialNote(L('Un créneau « favorable » ne tient compte que de vos limites. Avant de sortir, lisez le', 'A “good” window only takes your limits into account. Before you go out, read the')), table(ctx, samples, status, tz));
}

function legend(): HTMLElement {
  const item = (cls: string, text: string) => h('li', null, h('span', { class: `window-swatch ${cls}`, 'aria-hidden': 'true' }), text);
  return h('ul.window-legend', { 'aria-label': L('Légende', 'Key') }, item('is-ok', L('Favorable', 'Good')), item('is-marginal', L('Limite (à moins de 10 % d’un seuil)', 'Borderline (within 10% of a limit)')), ...(['danger', 'calm', 'rain', 'night', 'missing'] as NogoKind[]).map((k) => item(`is-nogo is-${k}`, KIND_LABEL[k])));
}

function createStrip(
  ctx: AppContext,
  samples: HourSample[],
  status: Map<number, HourVerdict & { sample: HourSample }>,
  tz: string,
  limits: WindowLimits
): { el: HTMLElement; highlight: (w: Window | null) => void } {
  const prefs = ctx.settings.get().units;
  const byDay = new Map<string, HourSample[]>();
  for (const s of samples) {
    const k = dayKey(s.t, tz);
    byDay.set(k, [...(byDay.get(k) ?? []), s]);
  }
  const cells = new Map<number, HTMLElement>();
  const rows = [...byDay.values()].map((day) => {
    // Leave room for the hours already over today, so each hour sits in its column
    const lead = localHour(day[0].t, tz);
    const row = h(
      'div.window-strip__row',
      { role: 'img', 'aria-label': L(`${capital(formatDay(day[0].t, tz))} : ${dayWords(day, limits)}`, `${capital(formatDay(day[0].t, tz))}: ${dayWords(day, limits)}`) },
      h('span.window-strip__day', { 'aria-hidden': 'true' }, capital(formatDay(day[0].t, tz))),
      h('span.window-strip__cells', { 'aria-hidden': 'true' }, lead > 0 ? h('span.window-strip__gap', { style: { flexGrow: String(lead) } }) : null, ...day.map((s) => {
        const v = status.get(s.t)!;
        const cell = h('span', { class: `window-strip__cell ${cellClass(v)}`, title: L(`${clock(s.t, tz)} : ${hourWords(v)}${s.wind === null ? '' : ` · vent ${formatValue(s.wind, 'speed', prefs)}`}`, `${clock(s.t, tz)}: ${hourWords(v)}${s.wind === null ? '' : ` · wind ${formatValue(s.wind, 'speed', prefs)}`}`) });
        cells.set(s.t, cell);
        return cell;
      })),
      h('span.window-strip__why', { 'aria-hidden': 'true' }, dayWords(day, limits))
    );
    return row;
  });
  const hours = h('div.window-strip__scale', { 'aria-hidden': 'true' }, h('span.window-strip__day'), h('span.window-strip__ticks', null, ...[0, 6, 12, 18].map((x) => h('span', { style: { left: `${(x / 24) * 100}%` } }, L(`${x} h`, `${String(x).padStart(2, '0')}:00`)))));
  const el = h('div.window-strip', { role: 'group', 'aria-label': L('Aptitude à naviguer heure par heure : le tableau ci-dessous donne les mêmes informations en texte', 'Fit for sailing hour by hour: the table below gives the same information as text') }, hours, ...rows);
  return {
    el,
    highlight: (w) => {
      for (const c of cells.values()) c.classList.remove('is-picked');
      if (!w) return;
      for (const x of w.hours) cells.get(x.t)?.classList.add('is-picked');
    }
  };
}

/** Text alternative to the strip: every hour with its values and verdict. Built when first opened. */
function table(ctx: AppContext, samples: HourSample[], status: Map<number, HourVerdict & { sample: HourSample }>, tz: string): HTMLElement {
  const prefs = ctx.settings.get().units;
  const holder = h('div.chart__table-scroll');
  const details = h('details.window-table', null, h('summary', null, L('Voir le détail heure par heure', 'Show the detail hour by hour')), holder);
  details.addEventListener('toggle', () => {
    if (!details.open || holder.childElementCount) return;
    const v = (x: number | null, kind: UnitKind, rate = false) => (x === null ? '—' : formatValue(x, kind, prefs, rate));
    const rows = samples.map((s) => {
      const r = status.get(s.t)!;
      return h(
        'tr',
        { class: cellClass(r) },
        h('th', { scope: 'row' }, `${capital(formatDay(s.t, tz))}, ${clock(s.t, tz)}`),
        h('td', null, v(s.wind, 'speed')),
        h('td', null, v(s.gust, 'speed')),
        h('td', null, v(s.wave, 'waveHeight')),
        h('td', null, v(s.rain, 'precipitation', true)),
        h('td', null, hourWords(r))
      );
    });
    holder.append(
      h(
        'table.sea-bulletin__table',
        null,
        h('caption.sr-only', null, L('Vent, rafales, mer, pluie et verdict pour chaque heure', 'Wind, gusts, sea, rain and verdict for each hour')),
        h('thead', null, h('tr', null, ...L(['Heure', 'Vent', 'Rafales', 'Mer', 'Pluie', 'Verdict'], ['Time', 'Wind', 'Gusts', 'Sea', 'Rain', 'Verdict']).map((c) => h('th', { scope: 'col' }, c)))),
        h('tbody', null, ...rows)
      )
    );
  });
  return details;
}
