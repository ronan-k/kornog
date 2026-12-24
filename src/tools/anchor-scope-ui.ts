/**
 * « Combien de chaîne ? »: the answer on top, the reasons under it, then the few things to type.
 * The boat is remembered on the device; the depth is not, since it is only true now. The figures
 * come from anchor-scope.ts; this file reads the tide and the wind, and says what is not known.
 */
import { L, LOCALE } from '../i18n';
import type { AppContext } from '../app';
import { API, buildUrl, estimateCost, type Result } from '../data/point-client';
import { enclosedWater, nearestPort } from '../data/tides';
import { beaufort, formatValue } from '../data/units';
import { forecastWindUrl, WIND_DAYS, WIND_VARIABLES } from '../data/wind-request';
import { parseStoredObject, safeStorage } from '../state/storage';
import { advancedFold } from '../ui/advanced';
import { dialogShell } from '../ui/dialogs';
import { h, icon, uid } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { RADII_M, type AnchorLine } from './anchor';
import { createNightBlock } from './anchor-night-view';
import { checkInput, leastReading, planAnchor, planRadius, realRatio, stayEnd, stayTide, stayWind, THIN_M, type AnchorPlan, type Boat, type FieldName, type Sounder, type Stay, type StayTide, type StayWind } from './anchor-scope';
import { haversine } from './geo';
import type { LivePosition } from './position';

const KEY = 'kornog.anchor-boat.v1';
/** A depth typed longer ago than this is asked again when the dialog opens. */
const DEPTH_KEPT_MS = 10 * 60_000;
/** The forecast can take 15 s at anchor: past this the answer comes without it, counted for force 7. */
const WIND_PATIENCE_MS = 4000;
/** The GPS moved this far: tide and wind of another place. */
const SAME_PLACE_KM = 2;
const TTL_MS = 60 * 60_000;
/** Today and the next two days: any coming night. */
const SWELL_DAYS = 3;

export interface Place {
  lat: number;
  lon: number;
}
export interface WatchOrder {
  radiusM: number;
  line: AnchorLine;
}

interface Series {
  timezone?: string;
  hourly?: Record<string, (number | null)[] | undefined>;
}
type Loaded = { state: 'pending' } | { state: 'failed' } | { state: 'ok'; data: Series; stale: boolean; fetchedAt: number };

const metres = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const short1 = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const m1 = (v: number) => `${metres.format(Math.abs(v) < 0.05 ? 0 : v)} m`;
/** Terms are shown to 10 cm: rounded up first, so that the sum shown is the sum made. */
const up10 = (v: number) => Math.ceil(v * 10 - 1e-6) / 10;

const SWELL_VARIABLES = ['swell_wave_height', 'swell_wave_period', 'swell_wave_direction'];
/** One sea request: the swell of the night, and the sea level where no port gives the tide. */
const seaUrl = ({ lat, lon }: Place, level: boolean) => buildUrl(API.marine, { latitude: lat.toFixed(4), longitude: lon.toFixed(4), hourly: level ? ['sea_level_height_msl', ...SWELL_VARIABLES] : SWELL_VARIABLES, forecast_days: level ? WIND_DAYS : SWELL_DAYS, timezone: 'auto', timeformat: 'unixtime' });

const KEPT_FIELDS = ['bow', 'length', 'draught', 'aboard', 'sensor'] as const;

export interface ScopeOptions {
  ctx: AppContext;
  live: LivePosition;
  /** Starts, or updates, the watch. False when there is no position to anchor on; the caller says why. */
  onWatch: (o: WatchOrder) => boolean;
  onAlarmOnly: () => void;
  /** Shows the circle on the map before the anchor is down; absent without a map. */
  onPreview?: (at: Place, radiusM: number) => void;
}

export function createScopeDialog({ ctx, live, onWatch, onAlarmOnly, onPreview }: ScopeOptions): { el: HTMLDialogElement; open: (point?: Place) => void } {
  const storage = safeStorage();
  const saved = parseStoredObject(storage?.getItem(KEY));
  const savedText = (k: string) => (typeof saved[k] === 'string' ? (saved[k] as string) : '');

  let point: Place | null = null;
  let place: Place | null = null;
  let usePoint = false;
  let readAt = 0;
  let wind: Loaded = { state: 'pending' };
  let sea: Loaded = { state: 'pending' };
  let swell: Loaded = { state: 'pending' };
  const night = createNightBlock(() => el.open && render());
  let patience: ReturnType<typeof setTimeout> | undefined;
  let waited = false;
  let loadId = 0;
  let plan: AnchorPlan | null = null;
  let tide: StayTide | null = null;
  let radiusChosen: number | null = null;
  let outTouched = false;
  /** « OK » was pressed: on a short screen the field is far below what it changes. */
  let bringUp = false;
  /** The answer grew above the field being typed in, and was left out of sight for it. */
  let pushedUp = false;
  let pressedAt = -Infinity;

  /* ---------- Fields ---------- */
  const inputs = {} as Record<FieldName, HTMLInputElement>;
  const errors = {} as Record<FieldName, HTMLElement>;
  const field = (name: FieldName, label: string, example: string) => {
    const err = h('span.scope__error', { id: uid('scope-err'), hidden: true });
    const input = h('input.input.scope__input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', enterkeyhint: 'done', placeholder: example, 'data-testid': `scope-${name}`, 'aria-describedby': err.id });
    input.addEventListener('input', () => {
      if (name === 'depth') readAt = Date.now();
      if (name === 'out') outTouched = input.value.trim() !== '';
      radiusChosen = null;
      // An error goes as soon as it is mended, and appears only once the field is left
      if (!err.hidden) check(name);
      const before = input.getBoundingClientRect().top;
      render();
      const grown = input.getBoundingClientRect().top - before;
      if (grown) el.scrollTop += grown;
      if (grown > 0) pushedUp = true;
    });
    // The keyboard is put away: the answer is what they want to see. A tap elsewhere keeps its place.
    input.addEventListener('blur', () => {
      if (!pushedUp || performance.now() - pressedAt < 700) return;
      pushedUp = false;
      (aground.hidden ? answer : aground).scrollIntoView?.({ block: 'nearest' });
    });
    input.addEventListener('change', () => {
      check(name);
      save();
      render();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      bringUp = true;
      input.blur();
      if (plan) render();
    });
    inputs[name] = input;
    errors[name] = err;
    return h('label.field.scope__field', { 'data-field': name }, h('span', null, label), h('span.field__row', null, input, h('span.field__unit', { 'aria-hidden': 'true' }, 'm')), err);
  };
  const check = (name: FieldName) => {
    const r = checkInput(name, inputs[name].value);
    const text = 'error' in r ? r.error : '';
    errors[name].hidden = !text;
    errors[name].textContent = text;
    if (text) inputs[name].setAttribute('aria-invalid', 'true');
    else inputs[name].removeAttribute('aria-invalid');
  };
  const value = (name: FieldName): number | null => {
    const r = checkInput(name, inputs[name].value);
    return 'value' in r ? r.value : null;
  };
  const ex = (v: number) => L(`ex. ${short1.format(v)}`, `e.g. ${short1.format(v)}`);

  const depthField = field('depth', L('Profondeur lue maintenant', 'Depth read now'), ex(4.2));
  const sounder = h('select.select', { 'data-testid': 'scope-sounder', onchange: () => changed() },
    h('option', { value: 'surface' }, L('depuis la surface', 'from the surface')),
    h('option', { value: 'keel' }, L('sous la quille', 'under the keel')),
    h('option', { value: 'sensor' }, L('sous la sonde', 'under the sensor'))
  );
  const sounderField = h('label.field.scope__field', null, h('span', null, L('Le sondeur compte', 'The sounder counts')), sounder);
  const sensorField = field('sensor', L('Sonde sous la surface', 'Sensor below the surface'), ex(0.5));

  const segmented = (legend: string, options: [string, string][], pick: (v: string) => void) => {
    const name = uid('scope');
    const radios = options.map(([v]) => h('input.sr-only', { type: 'radio', name, value: v, onchange: () => pick(v) }));
    const row = h('fieldset.scope__choice', null, h('legend', null, legend), h('div.segmented', null, options.map(([, t], i) => h('label.segmented__opt', null, radios[i], h('span', null, t)))));
    return { row, radios };
  };
  const stays = segmented(L('Durée du séjour', 'Length of the stay'), [['4h', '4 h'], ['morning', L('Demain 9 h', '9 am tomorrow')], ['24h', '24 h'], ['48h', '48 h']], () => changed());
  const stay = () => (stays.radios.find((i) => i.checked)?.value ?? 'morning') as Stay;
  const places = segmented(L('Marée et vent pour', 'Tide and wind for'), [['point', L('le lieu choisi', 'the chosen place')], ['gps', L('ma position', 'my position')]], (v) => {
    usePoint = v === 'point';
    locate();
  });
  places.row.hidden = true;

  const line = h('select.select', { 'data-testid': 'scope-line', onchange: () => changed() },
    h('option', { value: 'chain' }, L('tout chaîne', 'all chain')),
    h('option', { value: 'mixed' }, L('chaîne + câblot', 'chain + rope'))
  );
  /** In sight until it is known, then in the fold. */
  const boatBox = h('div.scope__boat', null,
    h('h3', null, L('Mon bateau', 'My boat')),
    h('div.scope__grid', null,
      field('bow', L('Davier au-dessus de l’eau', 'Bow roller above the water'), ex(1.2)),
      field('length', L('Longueur du bateau', 'Length of the boat'), ex(10)),
      field('draught', L('Tirant d’eau', 'Draught'), ex(1.8))
    )
  );
  const boatSlot = h('div');
  const boatFolded = h('div');
  const boatKnown = () => (['bow', 'length', 'draught'] as const).every((k) => value(k) !== null);
  const assumed = h('p.scope__note', { 'data-testid': 'scope-assumed' });

  const handWhy = h('p.scope__note');
  const hand = h('div.scope__hand', { hidden: true, 'data-testid': 'scope-tide-hand' }, handWhy,
    h('div.scope__grid', null,
      field('rise', L('Montée jusqu’au plus haut du séjour', 'Rise until the highest of the stay'), ex(2.5)),
      field('fall', L('Baisse jusqu’au plus bas (facultatif)', 'Fall until the lowest (optional)'), ex(1.5))
    )
  );

  /* ---------- Answer ---------- */
  /** Said before any length: a boat that touches has no use for chain. */
  const touches = h('strong.scope__touches');
  const touchLow = h('p');
  const touchSeek = h('p.scope__seek');
  const aground = h('div.scope__aground', { hidden: true, 'data-testid': 'scope-aground' }, touches, touchLow, touchSeek);
  const answer = h('p.scope__answer', { 'data-testid': 'scope-answer' });
  const lack = h('p.scope__alert', { hidden: true, 'data-testid': 'scope-short' });
  const beyond = h('p.scope__alert', { hidden: true, 'data-testid': 'scope-beyond' });
  const why = h('dl.scope__why', { 'data-testid': 'scope-why' });
  const stronger = h('p.scope__stronger', { 'data-testid': 'scope-stronger' });
  const windLine = h('p.scope__alert.scope__alert--mild', { hidden: true, 'data-testid': 'scope-wind' });
  const retry = h('button.btn', { type: 'button', hidden: true, onclick: () => load() }, icon(ICONS.refresh), L('Relire la prévision', 'Read the forecast again'));
  const said = h('div', { role: 'status' }, aground, answer, lack, beyond);
  const card = h('section.scope__card', { 'aria-label': L('Longueur à mouiller', 'Length to veer') }, said, why, stronger, windLine, retry);

  const low = h('p.scope__low', { 'data-testid': 'scope-low' });
  const tideLine = h('p.scope__note', { 'data-testid': 'scope-tide' });
  const circle = h('p.scope__circle', { 'data-testid': 'scope-circle' });
  const preview = h('button.btn', { type: 'button', 'data-testid': 'scope-preview', onclick: () => {
    const at = usePoint ? place : (live.state.fix ?? place);
    if (!at || !onPreview) return;
    el.close();
    onPreview({ lat: at.lat, lon: at.lon }, radius());
  } }, icon(ICONS.map), L('Voir', 'Show'), h('span.sr-only', null, L(' le cercle sur la carte', ' the circle on the map')));
  const radiusSelect = h('select.select', { 'data-testid': 'scope-radius', onchange: () => {
    radiusChosen = Number(radiusSelect.value);
    render();
  } });
  const watchText = h('span');
  const watchNote = h('p.scope__note', { 'data-testid': 'scope-watch-note' });
  /** Stays until the next try: a new position redraws everything else. */
  const watchError = h('p.scope__alert', { role: 'alert', hidden: true, 'data-testid': 'scope-watch-error' });
  const watch = h('button.btn.btn--primary.scope__watch', { type: 'button', 'data-testid': 'scope-watch', onclick: () => {
    if (!plan || suggested() === null) return;
    watchError.textContent = '';
    if (onWatch({ radiusM: radius(), line: { outM: outM(), depthM: plan.depthM, readAt } })) el.close();
    else watchError.textContent = L('Mouillage PAS surveillé : position GPS absente ou trop ancienne. Attendez la prochaine, puis touchez à nouveau.', 'Anchor NOT watched: GPS position missing or too old. Wait for the next one, then tap again.');
    watchError.hidden = !watchError.textContent;
  } }, icon(ICONS.check), watchText);
  const result = h('div.scope__result', null,
    low,
    h('div.scope__circle-row', null, circle, onPreview ? preview : null),
    h('div.scope__grid', null, field('out', L('Filé en réalité', 'Really veered'), '')),
    watchError,
    watch,
    watchNote,
    tideLine
  );

  const how = h('details.scope__how', null, h('summary', null, L('Comment c’est calculé', 'How it is calculated')),
    h('ul', null,
      h('li', null, L('Hauteur = profondeur + montée de la mer + davier. Longueur = hauteur × rapport, arrondie au mètre supérieur.', 'Height = depth + rise of the sea + bow roller. Length = height × ratio, rounded up to the metre.')),
      h('li', null, L('Rapport d’après Plastimo : 5 jusqu’à F6, 7 jusqu’à F9, appliqué aux rafales et non au vent moyen. Par vent très faible, 4 au lieu de 3 (minimum de la RYA). Plastimo se limite à 5 au-delà de 10 m d’eau ; Kornog garde 7, plus prudent.', 'Ratio after Plastimo: 5 up to F6, 7 up to F9, applied to the gusts and not to the mean wind. In very light wind, 4 instead of 3 (RYA minimum). Plastimo stops at 5 beyond 10 m of water; Kornog keeps 7, which is more cautious.')),
      h('li', null, L('Chaîne + câblot : 7, puis 10 à partir de F7.', 'Chain + rope: 7, then 10 from F7.')),
      h('li', null, L('Par petits fonds, si c’est plus long : rafales en nœuds + longueur du bateau, en mètres (C. Smith, Yachting Monthly). Au-delà de 10 m, 1,5 fois les rafales ; au-delà de 15 m, 2 fois.', 'In shallow water, when that is longer: gusts in knots + length of the boat, in metres (C. Smith, Yachting Monthly). Beyond 10 m, 1.5 times the gusts; beyond 15 m, twice.')),
      h('li', null, L('Les sources ne sont pas d’accord entre elles : la plus longue est gardée.', 'The sources do not agree: the longest is kept.')),
      h('li', null, L('La montée compte les erreurs d’heure et de hauteur de la marée, pas l’effet du vent ni de la pression sur le niveau.', 'The rise includes the errors in time and height of the tide, not the effect of wind and pressure on the level.')),
      h('li', null, L('Cercle : ligne tendue à la plus basse mer, plus la longueur du bateau, où que soit le téléphone à bord. Courant et vagues ne sont pas comptés.', 'Circle: line pulled straight at the lowest water, and the length of the boat added, wherever the phone is on board. Current and waves are not counted.'))
    )
  );
  const alarmOnly = h('button.btn.btn--quiet', { type: 'button', 'data-testid': 'scope-alarm-only', onclick: () => {
    el.close();
    onAlarmOnly();
  } }, L('Alarme seule, sans calcul', 'Alarm only, no calculation'));

  const advanced = advancedFold(
    {
      testid: 'scope-advanced',
      changed: () => [sounder.value !== 'surface', stay() !== 'morning', line.value !== 'chain', radiusChosen !== null && radiusChosen !== (plan && suggested())].filter(Boolean).length,
      reset: () => {
        sounder.value = 'surface';
        line.value = 'chain';
        stays.radios[1].checked = true;
        changed();
      }
    },
    h('div.scope__grid', null, sounderField, sensorField),
    stays.row,
    boatFolded,
    h('div.scope__grid', null,
      field('aboard', L('Longueur de ligne à bord', 'Length of line on board'), ex(50)),
      h('label.field.scope__field', null, h('span', null, L('Ligne de mouillage', 'Anchor line')), line)),
    h('label.field.scope__field', null, h('span', null, L('Alarme au-delà de', 'Alarm beyond')), radiusSelect)
  );

  const el = dialogShell(L('Combien de chaîne ?', 'How much chain?'), card, night.jump, depthField, boatSlot, assumed, places.row, hand, result, night.el, how, alarmOnly, advanced.root);
  el.classList.add('scope');
  el.addEventListener('pointerdown', () => (pressedAt = performance.now()));
  el.dataset.testid = 'scope';

  for (const k of KEPT_FIELDS) inputs[k].value = savedText(k);
  sounder.value = ['keel', 'sensor'].includes(savedText('sounder')) ? savedText('sounder') : 'surface';
  line.value = savedText('line') === 'mixed' ? 'mixed' : 'chain';
  (stays.radios.find((i) => i.value === savedText('stay')) ?? stays.radios[1]).checked = true;

  function save() {
    try {
      storage?.setItem(KEY, JSON.stringify({ ...Object.fromEntries(KEPT_FIELDS.map((k) => [k, inputs[k].value.trim()])), sounder: sounder.value, line: line.value, stay: stay() }));
    } catch {
      // storage full or blocked: the boat lasts for this visit
    }
  }
  function changed() {
    radiusChosen = null;
    save();
    render();
  }

  const boat = (): Boat => ({ lengthM: value('length'), draughtM: value('draught'), bowM: value('bow'), line: line.value as Boat['line'], aboardM: value('aboard'), sounder: sounder.value as Sounder, sensorM: value('sensor') });
  const outM = () => value('out') ?? plan!.outM;
  const suggested = () => (plan ? planRadius(outM(), plan.low?.depthM ?? plan.depthM, boat()) : null);
  const radius = () => radiusChosen ?? suggested()!;

  /* ---------- Tide and wind of the place ---------- */
  function locate() {
    const fix = live.state.fix;
    const next = usePoint && point ? point : fix ? { lat: fix.lat, lon: fix.lon } : point;
    places.row.hidden = !(point && fix && haversine(point, fix) > SAME_PLACE_KM);
    places.radios[usePoint ? 0 : 1].checked = true;
    if (!next || (place && haversine(place, next) < SAME_PLACE_KM)) return render();
    place = next;
    load();
  }

  function load() {
    if (!place) return;
    const id = ++loadId;
    const at = place;
    waited = false;
    clearTimeout(patience);
    patience = setTimeout(() => {
      waited = true;
      render();
    }, WIND_PATIENCE_MS);
    const read = (url: string, variables: number, set: (v: Loaded) => void) => {
      set({ state: 'pending' });
      void ctx.client
        .get<Series>(url, { cost: estimateCost({ variables, days: WIND_DAYS }), ttlMs: TTL_MS })
        .then((r: Result<Series>): Loaded => ({ state: 'ok', data: r.data, stale: r.stale, fetchedAt: r.fetchedAt }), (): Loaded => ({ state: 'failed' }))
        .then((v) => {
          if (id !== loadId) return;
          set(v);
          render();
        });
    };
    read(forecastWindUrl(at.lat, at.lon), WIND_VARIABLES.length, (v) => (wind = v));
    // A port has its own tide; for enclosed waters the model is no help
    const port = nearestPort(at.lat, at.lon) !== null;
    if (enclosedWater(at.lat, at.lon)) sea = swell = { state: 'failed' };
    else if (port) {
      sea = { state: 'failed' };
      read(seaUrl(at, false), SWELL_VARIABLES.length, (v) => (swell = v));
    } else read(seaUrl(at, true), 1 + SWELL_VARIABLES.length, (v) => (sea = swell = v));
    render();
  }

  const zone = () => (wind.state === 'ok' && wind.data.timezone) || (sea.state === 'ok' && sea.data.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone;
  function clock(t: number): string {
    const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE, { timeZone: zone(), ...o }).format(t * 1000);
    const day = (x: number) => new Intl.DateTimeFormat('en-CA', { timeZone: zone() }).format(x * 1000);
    const time = f({ hour: '2-digit', minute: '2-digit' });
    return day(t) === day(Date.now() / 1000) ? time : `${f({ weekday: 'short' })} ${time}`;
  }
  const series = (d: Series, name: string) => (d.hourly?.[name] ?? []).map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));

  function readStay(from: number, to: number): { wind: StayWind; tide: StayTide | null } {
    const w = stayWind(wind.state === 'ok' ? { time: series(wind.data, 'time').map(Number), speed: series(wind.data, 'wind_speed_10m'), gust: series(wind.data, 'wind_gusts_10m') } : null, from, to);
    if (!place) return { wind: w, tide: { kind: 'ask', why: null } };
    if (sea.state === 'pending') return { wind: w, tide: null };
    const model = sea.state === 'ok' ? { time: series(sea.data, 'time').map(Number), level: series(sea.data, 'sea_level_height_msl') } : null;
    return { wind: w, tide: stayTide(place.lat, place.lon, model?.time.length ? model : null, from, to) };
  }

  /** The coming night where the boat lies, or at the place looked at. */
  function drawNight() {
    const fix = live.state.fix;
    const w = wind.state === 'ok' ? wind : null;
    const m = swell.state === 'ok' ? swell : null;
    const old = [w, m].filter((x) => x?.stale).map((x) => x!.fetchedAt / 1000);
    night.update({
      at: !place ? null : usePoint && point ? point : (fix ?? point),
      zone: zone(),
      units: ctx.settings.get().units,
      forecast: wind.state,
      wind: w && { time: series(w.data, 'time').map(Number), speed: series(w.data, 'wind_speed_10m'), dir: series(w.data, 'wind_direction_10m'), gust: series(w.data, 'wind_gusts_10m') },
      swell: m && { time: series(m.data, 'time').map(Number), height: series(m.data, 'swell_wave_height'), period: series(m.data, 'swell_wave_period'), dir: series(m.data, 'swell_wave_direction') },
      sea: swell.state === 'pending' ? 'pending' : place && enclosedWater(place.lat, place.lon) ? 'enclosed' : 'read',
      savedAt: old.length ? Math.min(...old) : null
    });
  }

  /* ---------- Drawing ---------- */
  const row = (label: string, v: string, cls = '') => h(`div${cls}` as 'div', null, h('dt', null, label), h('dd', null, v));
  /** Changes only when the text does: a screen reader then hears each answer once. */
  const say = (node: HTMLElement, t: string) => {
    node.hidden = t === '';
    if (node.textContent !== t) node.textContent = t;
  };

  function missing(tideUnknown: boolean): string {
    if (errors.depth.textContent) return L('Vérifiez la profondeur.', 'Check the depth.');
    const b = boat();
    const list: string[] = [];
    if (value('depth') === null) list.push(L('la profondeur', 'the depth'));
    if (b.bowM === null) list.push(L('la hauteur du davier', 'the height of the bow roller'));
    if (b.lengthM === null) list.push(L('la longueur du bateau', 'the length of the boat'));
    if (b.sounder === 'keel' && b.draughtM === null) list.push(L('le tirant d’eau', 'the draught'));
    if (b.sounder === 'sensor' && b.sensorM === null) list.push(L('la profondeur de la sonde', 'the depth of the sensor'));
    if (tideUnknown) list.push(L('la montée de la mer', 'the rise of the sea'));
    const last = list.pop() ?? '';
    return L(`Indiquez ${list.length ? `${list.join(', ')} et ` : ''}${last}.`, `Enter ${list.length ? `${list.join(', ')} and ` : ''}${last}.`);
  }

  function render() {
    drawNight();
    const b = boat();
    sensorField.hidden = b.sounder !== 'sensor';
    sayAssumed(b);

    const from = Math.round((readAt || Date.now()) / 1000);
    const to = stayEnd(stay(), Math.round(Date.now() / 1000), zone());
    const s = readStay(from, to);
    tide = s.tide;
    hand.hidden = tide?.kind !== 'ask';
    if (tide?.kind === 'ask') handWhy.textContent = `${tide.why ?? (place ? L('Kornog ne connaît pas la marée de ce lieu.', 'Kornog does not know the tide of this place.') : L('Sans position ni lieu choisi, Kornog ne connaît pas la marée.', 'Without a position or a chosen place, Kornog does not know the tide.'))} ${L('Prenez-la dans l’annuaire.', 'Take it from the tide tables.')}`;
    const rise = tide === null ? null : tide.kind === 'port' ? up10(tide.riseM) : tide.kind === 'small' ? up10(tide.rangeM) : value('rise');
    const fall = tide === null ? null : tide.kind === 'port' ? up10(tide.fallM) : tide.kind === 'small' ? up10(tide.rangeM) : value('fall');

    const next = planAnchor({ readingM: value('depth'), boat: b, riseM: rise, fallM: fall, gustMs: s.wind.gustMs, windComplete: s.wind.complete });
    const waiting = next !== null && place !== null && wind.state === 'pending' && !waited;
    plan = waiting ? null : next;
    card.classList.toggle('is-empty', plan === null);
    why.hidden = result.hidden = assumed.hidden = plan === null;
    // Before the first answer the night is just below: the line leading to it would say it twice
    if (plan === null) night.jump.hidden = true;
    if (plan) {
      draw(plan, b);
      if (bringUp && !aground.hidden) aground.scrollIntoView?.({ block: 'nearest' });
      bringUp = false;
      return;
    }

    const ready = missing(false);
    // With everything typed, what is left to wait for is the network
    const typed = value('depth') !== null && b.bowM !== null && b.lengthM !== null;
    say(answer, waiting ? L('Lecture du vent prévu…', 'Reading the forecast wind…') : tide === null && typed ? L('Lecture de la marée…', 'Reading the tide…') : tide?.kind === 'ask' && value('rise') === null ? missing(true) : ready);
    for (const n of [lack, beyond, stronger, windLine]) say(n, '');
    aground.hidden = true;
    card.classList.remove('is-aground');
    retry.hidden = true;
  }

  /** The length depends on them, and their controls are folded: said in a line. */
  function sayAssumed(b: Boat) {
    const m = (v: number) => `${short1.format(v)}\u00a0m`;
    const known = boatFolded.contains(boatBox);
    const from = { surface: L('depuis la surface', 'from the surface'), keel: L('depuis la quille', 'from the keel'), sensor: L('depuis la sonde', 'from the sensor') }[b.sounder];
    const long = { '4h': L('séjour de 4 h', 'stay of 4 h'), morning: L('séjour jusqu’à demain 9 h', 'stay until 9 am tomorrow'), '24h': L('séjour de 24 h', 'stay of 24 h'), '48h': L('séjour de 48 h', 'stay of 48 h') }[stay()];
    const list = [
      L(`profondeur ${from}`, `depth ${from}`),
      long,
      known && b.lengthM !== null ? L(`bateau de ${m(b.lengthM)}`, `boat of ${m(b.lengthM)}`) : null,
      known && b.draughtM !== null ? L(`tirant ${m(b.draughtM)}`, `draught ${m(b.draughtM)}`) : null,
      known && b.bowM !== null ? L(`davier ${m(b.bowM)}`, `bow roller ${m(b.bowM)}`) : null,
      known ? (b.aboardM !== null ? L(`${m(b.aboardM)} de ligne à bord`, `${m(b.aboardM)} of line on board`) : L('longueur de ligne à bord inconnue', 'length of line on board unknown')) : null,
      b.line === 'chain' ? L('tout chaîne', 'all chain') : L('chaîne et câblot', 'chain and rope')
    ].filter(Boolean).join(', ');
    say(assumed, L(`Compté\u00a0: ${list}.`, `Counted: ${list}.`));
  }

  function draw(p: AnchorPlan, b: Boat) {
    const units = ctx.settings.get().units;
    const gusts = formatValue(p.gustMs, 'speed', units);
    const what = b.line === 'chain' ? L('de chaîne', 'of chain') : L('de ligne', 'of line');
    const touching = p.low?.level === 'aground';
    card.classList.toggle('is-aground', touching);
    watch.classList.toggle('btn--primary', !touching);
    say(answer, touching ? L(`Chaîne pour cette profondeur : ${p.advised.lengthM} m`, `Chain for this depth: ${p.advised.lengthM} m`) : p.shortM > 0 ? L(`Il faudrait ${p.advised.lengthM} m ${what}`, `You would need ${p.advised.lengthM} m ${what}`) : L(`Mouillez ${p.advised.lengthM} m ${what}`, `Veer ${p.advised.lengthM} m ${what}`));
    say(lack, p.shortM > 0 ? L(`Vous avez ${short1.format(p.outM)} m : il manque ${Math.ceil(p.shortM)} m. Tout filé, le rapport n’est que de ${short1.format(p.outRatio)} pour 1.`, `You have ${short1.format(p.outM)} m: ${Math.ceil(p.shortM)} m short. With all of it out, the ratio is only ${short1.format(p.outRatio)} to 1.`) : '');
    say(beyond, p.advised.beyond ? L(`Rafales de ${gusts}, au-delà de F9 : aucune longueur n’est reconnue comme suffisante. Cherchez un abri.`, `Gusts of ${gusts}, over F9: no length is recognised as enough. Find shelter.`) : '');

    const force = beaufort(p.gustMs);
    const blow = p.basis === 'forecast' ? L(`rafales ${gusts}, F${force}`, `gusts ${gusts}, F${force}`) : L(`compté pour F${force}`, `counted for F${force}`);
    why.replaceChildren(
      row(L('Profondeur maintenant', 'Depth now'), m1(p.depthM)),
      row(tide?.kind === 'port' ? L(`Montée jusqu’à ${clock(tide.highAt)}`, `Rise until ${clock(tide.highAt)}`) : L('Montée de la mer', 'Rise of the sea'), `+ ${m1(p.riseM)}`),
      row(L('Davier', 'Bow roller'), `+ ${m1(p.bowM)}`),
      row(`× ${p.advised.ratio} (${blow})`, `= ${p.advised.ratioM} m`, '.scope__total')
    );
    if (p.advised.by === 'wind') {
      const k = p.advised.perKnot === 1 ? '' : `${short1.format(p.advised.perKnot)} × `;
      const kn = Math.ceil(p.advised.gustKn - 1e-6);
      why.append(row(L(`Trop peu ici : ${k}${kn} nd + bateau ${short1.format(b.lengthM!)} m`, `Too little here: ${k}${kn} kn + boat ${short1.format(b.lengthM!)} m`), `= ${p.advised.lengthM} m`, '.scope__total'));
    }
    const over = p.stronger && b.aboardM !== null && p.stronger.lengthM > b.aboardM;
    say(stronger, p.stronger ? L(`Si ça monte à F${p.stronger.force} : ${p.stronger.lengthM} m${over ? `, plus que vos ${short1.format(b.aboardM!)} m` : ''}`, `If it rises to F${p.stronger.force}: ${p.stronger.lengthM} m${over ? `, more than your ${short1.format(b.aboardM!)} m` : ''}`) : '');
    const windGap = p.basis === 'unknown-wind' ? L('Vent inconnu : compté pour F7, par prudence.', 'Wind unknown: counted for F7, to be safe.') : p.basis === 'partial-wind' ? L('Prévision incomplète pour ce séjour : compté pour F7 au moins.', 'The forecast does not cover the whole stay: counted for F7 at least.') : '';
    const old = wind.state === 'ok' && wind.stale ? L(`Prévision enregistrée ${clock(wind.fetchedAt / 1000)}, pas à jour.`, `Forecast saved ${clock(wind.fetchedAt / 1000)}, not up to date.`) : '';
    say(windLine, [windGap, old].filter(Boolean).join(' '));
    retry.hidden = !(place && wind.state === 'failed');

    drawLow(p, b);
    const bottom = L('La tenue dépend du fond, que Kornog ne connaît pas.', 'Holding depends on the bottom, which Kornog does not know.');
    const source = tide?.kind === 'port'
      ? L(`Marée calculée pour ${tide.port.replace(/ \(.*/, '')}${tide.km >= 2 ? `, à ${Math.round(tide.km)} km` : ''}, à ${tide.minutes} min et ${Math.round(tide.heightErrorM * 100)} cm près : ces erreurs sont comptées.`, `Tide calculated for ${tide.port.replace(/ \(.*/, '')}${tide.km >= 2 ? `, ${Math.round(tide.km)} km away` : ''}, to within ${tide.minutes} min and ${Math.round(tide.heightErrorM * 100)} cm: these errors are counted.`)
      : tide?.kind === 'small'
        ? L('Marée négligeable ici : moins de 50 cm dans le modèle, comptés quand même.', 'Negligible tide here: under 50 cm in the model, counted all the same.')
        : L('Marée donnée par vous.', 'Tide given by you.');
    say(tideLine, `${source} ${bottom}`);

    if (!outTouched && inputs.out !== document.activeElement) {
      inputs.out.value = short1.format(p.outM);
      check('out');
    }
    const r = suggested();
    const veered = outM();
    const ratio = veered !== p.advised.lengthM ? L(` Avec ${short1.format(veered)} m, rapport de ${short1.format(realRatio(veered, p.heightM))} pour 1.`, ` With ${short1.format(veered)} m, the ratio is ${short1.format(realRatio(veered, p.heightM))} to 1.`) : '';
    const rings = r !== null && radius() !== r ? L(` L’alarme sonne au-delà de ${radius()} m.`, ` The alarm sounds beyond ${radius()} m.`) : '';
    say(circle, r === null ? L('Cette longueur n’atteint pas le fond.', 'This length does not reach the bottom.') : L(`Cercle d’évitage : ${r} m autour de l’ancre, bateau compris.${ratio}${rings}`, `Swinging circle: ${r} m around the anchor, boat included.${ratio}${rings}`));
    preview.hidden = r === null || !(place || live.state.fix);
    watch.disabled = radiusSelect.disabled = r === null;
    if (r !== null) {
      const chosen = radius();
      const sizes = [...new Set([r, chosen, ...RADII_M])].sort((x, y) => x - y);
      radiusSelect.replaceChildren(...sizes.map((x) => h('option', { value: String(x), selected: x === chosen }, x === r ? L(`${x} m (conseillé)`, `${x} m (advised)`) : `${x} m`)));
    }
    watchText.textContent = live.anchored ? L('Mettre à jour la surveillance', 'Update the watch') : touching ? L('Mouiller quand même et surveiller', 'Anchor anyway and watch') : L('Mouiller ici et surveiller', 'Anchor here and watch');
    const fix = live.state.fix;
    const far = usePoint && point && fix && haversine(point, fix) > SAME_PLACE_KM;
    say(watchNote, live.anchored ? '' : !fix ? L('La surveillance attend la position GPS.', 'The watch is waiting for the GPS position.') : far ? L('Vous n’êtes pas à ce lieu : l’alarme se placerait sur votre position actuelle.', 'You are not at this place: the alarm would be set on your present position.') : L('Touchez quand l’ancre arrive au fond, téléphone à l’étrave.', 'Tap when the anchor reaches the bottom, phone at the bow.'));
  }

  function drawLow(p: AnchorPlan, b: Boat) {
    const at = tide?.kind === 'port' ? ` (${clock(tide.lowAt)})` : '';
    low.dataset.level = p.low?.level ?? 'unknown';
    // A margin too thin is read with the length, not after the form
    if (p.low?.level === 'thin') lack.before(low);
    else if (low.parentElement !== result) result.prepend(low);
    aground.hidden = p.low?.level !== 'aground';
    if (!p.low) return say(low, L('Plus basse mer inconnue : vérifiez que le bateau ne touchera pas.', 'Lowest water unknown: check that the boat will not touch.'));
    const water = m1(Math.max(0, p.low.depthM));
    if (p.low.level === 'unknown') return say(low, L(`Au plus bas${at} : ${water} d’eau. Marge sous la quille inconnue sans le tirant d’eau.`, `At the lowest${at}: ${water} of water. Margin under the keel unknown without the draught.`));
    if (p.low.level === 'aground') {
      if (b.draughtM === null) {
        say(touches, L('Le bateau touche à marée basse', 'The boat touches at low water'));
        say(touchLow, p.low.depthM < 0.05 ? L(`Au plus bas${at} : le fond découvre.`, `At the lowest${at}: the bottom dries.`) : L(`Au plus bas${at} : ${water} d’eau.`, `At the lowest${at}: ${water} of water.`));
        say(touchSeek, L('Indiquez le tirant d’eau pour savoir quelle profondeur chercher.', 'Enter the draught to know what depth to look for.'));
        return say(low, '');
      }
      const t = tide?.kind === 'port' ? (tide.touchAt(p.depthM - b.draughtM) ?? tide.lowAt) : null;
      const soon = t !== null && t * 1000 <= Date.now() + 5 * 60_000;
      say(touches, t === null ? L('Le bateau touche à marée basse', 'The boat touches at low water') : soon ? L('Le bateau peut toucher dès maintenant', 'The boat may touch from now on') : L(`Le bateau touche dès ${clock(t)}`, `The boat touches from ${clock(t)}`));
      const draught = m1(b.draughtM);
      const left = p.low.depthM < 0.05 ? L(`le fond découvre, pour ${draught} de tirant.`, `the bottom dries, for a draught of ${draught}.`) : L(`${water} d’eau pour ${draught} de tirant.`, `${water} of water for a draught of ${draught}.`);
      const tied = (s: string) => s.replace(/(\d) m\b/g, '$1\u00a0m');
      say(touchLow, tied(L(`Au plus bas${at} : ${left}`, `At the lowest${at}: ${left}`)));
      const seek = m1(up10(leastReading(b, p.depthM - p.low.depthM)!));
      say(touchSeek, tied(L(`Ici, cherchez au moins ${seek} au sondeur maintenant : il restera ${m1(THIN_M)} sous la quille.`, `Here, look for at least ${seek} on the sounder now: ${m1(THIN_M)} will be left under the keel.`)));
      return say(low, '');
    }
    say(low, L(`Au plus bas${at} : ${water} d’eau, ${m1(p.low.keelM!)} sous la quille.${p.low.level === 'thin' ? ` Moins de ${m1(THIN_M)} : un peu de houle suffit pour toucher.` : ''}`, `At the lowest${at}: ${water} of water, ${m1(p.low.keelM!)} under the keel.${p.low.level === 'thin' ? ` Under ${m1(THIN_M)}: a little swell is enough to touch.` : ''}`));
  }

  live.subscribe(() => {
    if (!el.open) return;
    if (usePoint) render();
    else locate();
  });

  return {
    el,
    open: (at) => {
      const shown = ctx.store.get().point;
      point = at ?? (shown ? { lat: shown.lat, lon: shown.lon } : null);
      // A watch that runs is where the boat is
      usePoint = point !== null && !live.anchored;
      if (Date.now() - readAt > DEPTH_KEPT_MS) {
        inputs.depth.value = '';
        readAt = 0;
      }
      check('depth');
      outTouched = false;
      radiusChosen = null;
      watchError.textContent = '';
      watchError.hidden = true;
      (boatKnown() ? boatFolded : boatSlot).append(boatBox);
      advanced.root.open = sounder.value === 'sensor' && value('sensor') === null;
      advanced.sync();
      place = null;
      night.reopen();
      if (!el.open) el.showModal();
      locate();
      // With a finger the keyboard would come up before anything is read
      if (window.matchMedia?.('(hover: hover)').matches) inputs.depth.focus();
    }
  };
}
