import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { yFloor } from '../../src/panels/meteogram';
import { createForecastTable } from '../../src/panels/table-view';
import { createToday } from '../../src/panels/today';
import { DEFAULT_WINDOW_LIMITS } from '../../src/panels/window';

vi.mock('uplot', () => ({ default: class {} }));
vi.mock('uplot/dist/uPlot.min.css', () => ({}));

const HOUR = 3600;
const NOW = Date.parse('2026-06-01T09:20:00Z') / 1000;
const T0 = Date.parse('2026-06-01T00:00:00Z') / 1000;
const time = Array.from({ length: 72 }, (_, i) => T0 + i * HOUR);
const place = { lat: 48.38, lon: -4.49 };
const base = { timezone: 'UTC', utc_offset_seconds: 0 };

const forecast = (over: Record<string, unknown> = {}, n = 72) => ({
  ...base,
  hourly: {
    time,
    wind_speed_10m: time.map((_, i) => (i < n ? 5 + (i % 4) : null)),
    wind_gusts_10m: time.map((_, i) => (i < n ? 9 + (i % 4) : null)),
    wind_direction_10m: time.map((_, i) => (i < n ? 270 : null)),
    temperature_2m: time.map((_, i) => (i < n ? 15 : null)),
    precipitation: time.map((_, i) => (i < n ? 0 : null)),
    ...over
  }
});
const sea = { ...base, hourly: { time, wave_height: time.map(() => 1.4), wave_period: time.map(() => 9), wave_direction: time.map(() => 270) } };

let chosen = true;
/** Hour of the timeline, ISO; null for « now ». */
let timeline: string | null = null;
function context(get = vi.fn()) {
  const update = vi.fn();
  const ctx = {
    client: { get },
    loading: { begin: vi.fn(), end: vi.fn(), fail: vi.fn() },
    settings: { get: () => ({ units: { ...DEFAULT_UNITS, speed: 'kt' }, window: { ...DEFAULT_WINDOW_LIMITS, daylightOnly: false }, windowChosen: chosen }), dark: () => false },
    store: { get: () => ({ time: timeline, palette: 'default' }), on: () => () => {}, update }
  };
  return { ctx: ctx as never, get, update };
}
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ');

beforeEach(() => {
  timeline = null;
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW * 1000);
});
afterEach(() => vi.useRealTimers());

describe('today', () => {
  const show = (d: object) => {
    const t = createToday(context().ctx, place);
    t.update({ forecast: forecast(), sea, seaSettled: true, rest: 'ready', wind: 'ready', ...d } as never);
    return t.el;
  };

  it('gives the wind of the current hour with its force, gusts and direction', () => {
    const tile = text(show({}).querySelector('.today__tile'));
    // 09:00: 6 m/s, gusts 10 m/s
    expect(tile).toContain('Maintenant, 9 h');
    expect(tile).toContain('12nd');
    expect(tile).toContain('F4');
    expect(tile).toContain('rafales 19');
    expect(tile).toContain('d’O, 270°');
  });

  it('in the Gulf of Morbihan, tells that the waves are those outside', () => {
    const t = createToday(context().ctx, { lat: 47.5687, lon: -2.875 });
    t.update({ forecast: forecast(), sea, seaSettled: true, rest: 'ready', wind: 'ready' } as never);
    expect(text(t.el.querySelector('.today__facts'))).toMatch(/^Au large1,4/);
    expect(text(t.el)).toContain('la houle n’entre guère ici');
    expect(text(t.el)).toContain('bulletin marine officiel');
    const open = createToday(context().ctx, { lat: 48.33, lon: -4.75 });
    open.update({ forecast: forecast(), sea, seaSettled: true, rest: 'ready', wind: 'ready' } as never);
    expect(text(open.el.querySelector('.today__facts'))).toMatch(/^Mer1,4/);
  });

  it('says what is missing, and never a zero in its place', () => {
    const none = time.map(() => null);
    const facts = text(show({ sea: null, forecast: forecast({ temperature_2m: none, precipitation: none }) }).querySelector('.today__facts'));
    expect(facts).toBe('Merpas de données iciPluiedonnée manquanteAirdonnée manquante');
  });

  it('tells a failed request from a missing value', () => {
    expect(text(show({ rest: 'failed' }).querySelector('.today__facts'))).toContain('Pluienon chargée');
  });

  it('gives the tide of the port nearby, with its coefficient and the stream of the narrows', () => {
    const el = show({});
    const events = text(el.querySelector('.today__events'));
    expect(events).toMatch(/Pleine mer~\d\d:\d[05]coef\. env\. \d+/);
    expect(events).toMatch(/Basse mer~\d\d:\d[05]/);
    expect(text(el.querySelector('.today__stream'))).toMatch(/Goulet de Brest : courant jusqu’à \d,\d nd/);
  });

  it('answers « can I go out » from the limits, says what was not checked, and never that it is safe', () => {
    const el = show({});
    const caveat = text(el.querySelector('.today__caveat'));
    expect(text(el.querySelector('.today__outing'))).toMatch(/^Aujourd’hui, dans vos limites : /);
    expect(caveat).toMatch(/courant.*brouillard.*orage.*équipage/);
    expect(text(el.querySelector('.today__my-limits'))).toContain('vent 8 à 20 nd, rafales 25 nd, mer 2,0 m');
    expect(el.querySelector('.today__caveat a')?.getAttribute('href')).toMatch(/meteofrance/);
    expect(text(el)).not.toMatch(/sans danger|sûre?\b/);
  });

  it('says plainly when the day is out of the limits', () => {
    const el = show({ forecast: forecast({ wind_gusts_10m: time.map(() => 20) }) });
    expect(text(el.querySelector('.today__outing'))).toMatch(/^Aujourd’hui, hors de vos limites : rafales de plus de 25 nd/);
    expect(el.querySelector('.today__outing')!.classList.contains('is-ok')).toBe(false);
  });

  it('gives the risky reason first when a calm day has strong gusts', () => {
    const mixed = { wind_speed_10m: time.map(() => 2), wind_gusts_10m: time.map((_, i) => (i % 4 === 0 ? 20 : 3)) };
    expect(text(show({ forecast: forecast(mixed) }).querySelector('.today__outing'))).toMatch(/^Aujourd’hui, hors de vos limites : rafales de plus de 25 nd/);
  });

  it('says the limits are only the default ones until the sailor sets them', () => {
    chosen = false;
    const el = show({});
    chosen = true;
    expect(text(el.querySelector('.today__my-limits'))).toMatch(/^Limites par défaut/);
    expect(text(el.querySelector('.today__limits'))).toBe('Choisir mes limites');
    // Never « vos limites » for limits a beginner never set (persona re-test)
    expect(text(el.querySelector('.today__outing'))).toMatch(/^Aujourd’hui, dans les limites : /);
  });

  it('does not make a calm day sound dangerous', () => {
    const calm = { wind_speed_10m: time.map(() => 2), wind_gusts_10m: time.map(() => 3) };
    expect(text(show({ forecast: forecast(calm) }).querySelector('.today__outing'))).toMatch(/^Aujourd’hui, trop calme pour vous : vent sous 8 nd/);
  });

  it('gives no wind when the copy in memory is too old', () => {
    vi.setSystemTime((NOW + 10 * 86400) * 1000);
    expect(text(show({}).querySelector('.today__tile'))).toContain('trop ancienne');
  });
});

describe('hour table', () => {
  const data = { forecast: forecast(), sea, seaSettled: true, rest: 'ready' } as never;
  const rowOf = (el: Element, name: string) => [...el.querySelectorAll('tbody tr')].find((r) => r.querySelector('th span')?.textContent === name)!;

  it('shows the loaded forecast at no cost, the current hour marked', () => {
    const { ctx, get } = context();
    const t = createForecastTable(ctx, place);
    t.update(data);
    expect(get).not.toHaveBeenCalled();
    expect(text(t.el.querySelector('thead .is-now'))).toBe('09');
    expect(text(t.provenance)).toContain('met bout à bout');
    expect(text(t.el.querySelector('.forecast-table__note'))).toBe('');
    expect(rowOf(t.el, 'Rafales').querySelectorAll('td.is-coloured').length).toBeGreaterThan(24);
  });

  it('a click on a column sets the map time', () => {
    const { ctx, update } = context();
    const t = createForecastTable(ctx, place);
    document.body.append(t.el);
    t.update(data);
    const now = t.el.querySelector<HTMLTableCellElement>('thead .is-now')!;
    (rowOf(t.el, 'Vent') as HTMLTableRowElement).cells[now.cellIndex + 2].click();
    expect(update).toHaveBeenCalledWith({ time: '2026-06-01T11:00:00.000Z' });
    t.el.remove();
  });

  it('asks for a model when it is chosen, and says where it ends', async () => {
    const get = vi.fn().mockResolvedValue({ data: forecast({}, 57), stale: false, fetchedAt: 0 });
    const { ctx } = context(get);
    const t = createForecastTable(ctx, place);
    t.update(data);
    const select = t.el.querySelector('select')!;
    expect(select.querySelector('optgroup')!.label).toBe('Météo-France');
    select.value = select.options[0].value;
    select.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(t.el.querySelector('table')).toBeTruthy());
    // One forecast; the run date is a free metadata file
    expect(get.mock.calls.filter(([url]) => !String(url).includes('meta.json'))).toHaveLength(1);
    expect(text(t.el.querySelector('.forecast-table__note'))).toMatch(/s’arrête mer\. 3.*Rien n’est ajouté/);
    expect(text(rowOf(t.el, 'Pression'))).toContain('Non fourni par');
  });

  it('loads the comparison only on demand, and once', async () => {
    const get = vi.fn().mockResolvedValue({ data: { ...base, hourly: { time } }, stale: false, fetchedAt: 0 });
    const { ctx } = context(get);
    const t = createForecastTable(ctx, place);
    t.update(data);
    const b = t.el.querySelector<HTMLButtonElement>('.table-compare')!;
    b.click();
    await vi.waitFor(() => expect(text(t.el.querySelector('.wg__compare'))).toContain('Rien pour ce lieu'));
    b.click();
    expect(t.el.querySelector('.wg__compare')).toBeNull();
    b.click();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('frees the table when the tab is left', () => {
    const t = createForecastTable(context().ctx, place);
    t.update(data);
    t.suspend();
    expect(t.el.querySelector('table')).toBeNull();
    t.refresh();
    expect(t.el.querySelector('table')).toBeTruthy();
  });
});

describe('smallest height of a y axis', () => {
  it('is the same wind in every unit, and a difference for temperatures', () => {
    expect(yFloor('speed', { ...DEFAULT_UNITS, speed: 'kt' })).toBeCloseTo(15, 0);
    expect(yFloor('speed', { ...DEFAULT_UNITS, speed: 'kmh' })).toBeCloseTo(27.8, 0);
    expect(yFloor('temperature', { ...DEFAULT_UNITS, temperature: 'F' })).toBeCloseTo(10.8, 1);
  });
});

describe('today follows the timeline', () => {
  const tileAt = (iso: string | null, over: Record<string, unknown> = {}) => {
    timeline = iso;
    const t = createToday(context().ctx, place);
    t.update({ forecast: forecast(over) as never, sea: sea as never, seaSettled: true, rest: 'ready', wind: 'ready', sources: null });
    return t.el;
  };

  it('keeps « Maintenant » on the step of the timeline nearest to the present', () => {
    expect(text(tileAt('2026-06-01T09:00:00Z').querySelector('.today__when'))).toBe('Maintenant, 9 h');
    expect(tileAt('2026-06-01T09:00:00Z').querySelector('.is-picked')).toBeNull();
  });

  it('shows the wind, the sea, the rain and the air of the hour chosen, and names its day', () => {
    const wave = time.map((_, i) => (i === 39 ? 2.6 : 1.4));
    timeline = '2026-06-02T15:00:00Z';
    const t = createToday(context().ctx, place);
    t.update({
      forecast: forecast({ wind_speed_10m: time.map((_, i) => (i === 39 ? 10 : 5)), temperature_2m: time.map((_, i) => (i === 39 ? 21 : 15)), precipitation: time.map((_, i) => (i === 40 ? 3 : 0)) }) as never,
      sea: { ...sea, hourly: { ...sea.hourly, wave_height: wave } } as never,
      seaSettled: true,
      rest: 'ready',
      wind: 'ready',
      sources: null
    });
    const when = t.el.querySelector('.today__when')!;
    expect(text(when)).toBe('Demain, 15 h');
    expect(when.classList.contains('is-picked')).toBe(true);
    // 10 m/s
    expect(text(t.el.querySelector('.today__speed'))).toContain('19');
    const facts = text(t.el.querySelector('.today__facts'));
    expect(facts).toContain('2,6 m');
    expect(facts).toContain('21');
    expect(facts).toMatch(/Pluie3/);
    // The ribbon is the day picked, from its midnight, never tonight under tomorrow's tile
    const hours = [...t.el.querySelectorAll('.ribbon__hour')];
    expect(text(hours[0])).toBe('0');
    expect(hours.findIndex((x) => x.classList.contains('is-picked'))).toBe(15);
    // The sentence and the verdict speak of the day picked and name it, never today's under tomorrow's tile
    expect(text(t.el.querySelector('.today__sentence'))).toMatch(/^Demain\. Vent/);
    const outing = t.el.querySelector('.today__outing');
    expect(text(outing)).toMatch(/^Demain, (dans|hors|trop)/);
  });

  it('marks the chosen hour on the ribbon when it is within the next 24 hours, and names a later day', () => {
    expect(tileAt('2026-06-01T14:00:00Z').querySelectorAll('.ribbon__hour.is-picked')).toHaveLength(1);
    expect(text(tileAt('2026-06-01T14:00:00Z').querySelector('.today__when'))).toBe('Aujourd’hui, 14 h');
    expect(text(tileAt('2026-06-03T06:00:00Z').querySelector('.today__when'))).toBe('Mer. 3, 6 h');
  });

  it('puts the days under the verdict, today first, and a tap moves the timeline to the day', () => {
    const { ctx, update } = context();
    const t = createToday(ctx, place);
    const draw = () => t.update({ forecast: forecast({ is_day: time.map((_, i) => Number(i % 24 > 6 && i % 24 < 20)) }) as never, sea: sea as never, seaSettled: true, rest: 'ready', wind: 'ready', sources: null });
    draw();
    const days = () => [...t.el.querySelectorAll<HTMLElement>('.days-ahead__day')];
    expect(days().map((d) => text(d.querySelector('.days-ahead__name')))).toEqual(['Auj.', 'mar. 2', 'mer. 3']);
    expect(t.el.querySelector('.today__outing')!.compareDocumentPosition(days()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(days()[0].getAttribute('aria-pressed')).toBe('true');
    days()[1].click();
    expect(update).toHaveBeenCalledWith({ time: '2026-06-02T13:00:00.000Z' });
    timeline = '2026-06-02T13:00:00Z';
    draw();
    expect(days().map((d) => d.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    days()[0].click();
    expect(update).toHaveBeenLastCalledWith({ time: null });
  });

  it('says so when the forecast has nothing for the hour chosen', () => {
    expect(text(tileAt('2026-06-09T06:00:00Z').querySelector('.today__tile'))).toContain('l’heure choisie sur la frise');
  });
});

