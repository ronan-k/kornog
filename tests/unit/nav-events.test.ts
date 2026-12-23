import { describe, expect, it } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { NARROWS } from '../../src/data/stream-atlas';
import { narrowsAhead, outlook, type OutlookInput, type SeaForecast } from '../../src/tools/nav-events';

const H = 3_600_000;
// 23 December 2026, 11:20 in Paris; the sun sets there at about 17:20
const NOW = Date.parse('2026-12-23T10:20:00Z');
const HOUR0 = Math.floor(NOW / H) * 3600;
const SEA = { lat: 47.2, lon: -4.2 };
type Ready = Extract<SeaForecast, { status: 'ready' }>;

const forecast = (o: Partial<Ready> & { gustAt?: (h: number) => number | null; windAt?: (h: number) => number | null } = {}): Ready => {
  const time = Array.from({ length: 48 }, (_, i) => HOUR0 - 6 * 3600 + i * 3600);
  const { gustAt = () => 8, windAt = () => 5, ...rest } = o;
  return { status: 'ready', time, wind: time.map((t) => windAt((t - HOUR0) / 3600)), gust: time.map((t) => gustAt((t - HOUR0) / 3600)), fetchedAt: NOW - 600_000, stale: false, modelAt: () => ({ label: 'AROME', run: Date.parse('2026-12-23T06:00:00Z') / 1000 }), ...rest };
};
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');
const run = (o: Partial<OutlookInput> = {}) => {
  const out = outlook({ now: NOW, place: SEA, placeAgeMs: 1000, tz: 'Europe/Paris', ahead: [], onRoute: false, waypoint: null, forecast: forecast(), limits: { windMax: 10, gustMax: 13, chosen: true }, units: DEFAULT_UNITS, ...o });
  return { ...out, line: plain(out.line), detail: plain(out.detail) };
};
const kinds = (o: { events: { kind: string }[] }) => o.events.map((e) => e.kind);

describe('the next event', () => {
  it('says what was looked at when nothing is ahead, never silence', () => {
    const o = run();
    expect(o.line).toBe('Rien dans les 3 prochaines heures, selon AROME de 06 h UTC');
    expect(o.tone).toBe('plain');
    // The sunset, later, is in the list
    expect(kinds(o)).toEqual(['sunset']);
  });

  it('tells the hour the forecast gusts cross my limit, with the model and its run', () => {
    const o = run({ forecast: forecast({ gustAt: (h) => (h >= 2 ? 15.4 : 8) }) });
    expect(o.line).toBe('Rafales prévues à 30 nd à 13:00, au-dessus de votre limite de 25 nd');
    expect(o.detail).toBe('Selon AROME de 06 h UTC');
    expect(o.tone).toBe('watch');
  });

  it('names a default limit as such', () => {
    const o = run({ limits: { windMax: 10, gustMax: 13, chosen: false }, forecast: forecast({ gustAt: () => 15.4 }) });
    expect(o.line).toBe('Rafales prévues à 30 nd en ce moment, au-dessus de la limite par défaut de 25 nd');
  });

  it('leaves to the alert above it the wind it tells already, and never calls that wind within the limits', () => {
    const blowing = forecast({ gustAt: () => 15 });
    const alone = run({ forecast: blowing, windSaid: true });
    expect(alone.line).not.toMatch(/Rafales/);
    expect(alone.line + alone.detail).not.toMatch(/sous vos limites|[Rr]ien dans/);
    // Still in the list, and a wind that comes later is still news
    expect(kinds(alone)).toContain('gust');
    expect(run({ forecast: forecast({ gustAt: (h) => (h >= 2 ? 15 : 8) }), windSaid: true }).line).toContain('Rafales');
  });

  it('takes the nearest of several, the waypoint aside', () => {
    const o = run({ waypoint: { number: 2, total: 4, etaMs: NOW + 0.5 * H, source: 'd’après le plan (19:00), à l’heure' }, forecast: forecast({ gustAt: (h) => (h >= 2 ? 15 : 8), windAt: (h) => (h >= 3 ? 11 : 5) }) });
    // A waypoint is known already on this screen: it does not hide a gust within three hours
    expect(o.line).toContain('Rafales');
    expect(kinds(o)).toEqual(['waypoint', 'gust', 'wind', 'sunset']);
  });

  it('gives the line to the waypoint when nothing else comes, and still tells the forecast', () => {
    const o = run({ waypoint: { number: 2, total: 4, etaMs: NOW + 0.5 * H, source: 'd’après le plan (19:00), à l’heure' } });
    expect(o.line).toBe('Point 2 sur 4 vers 11:50');
    expect(o.detail).toMatch(/^D’après le plan \(19:00\), à l’heure/);
    expect(o.detail).toContain('sinon rien dans les 3 prochaines heures, selon AROME de 06 h UTC');
  });

  it('does not say the wind stays under the limits when it crosses them after the sunset', () => {
    const now = Date.parse('2026-12-23T15:20:00Z');
    const calm = run({ now });
    expect(calm.line).toContain('Coucher du soleil');
    expect(calm.detail).toContain('vent sous vos limites');
    const windy = run({ now, forecast: forecast({ gustAt: (h) => (h >= 7 ? 15.4 : 8) }) });
    expect(windy.line).toContain('Coucher du soleil');
    expect(windy.detail).not.toContain('sous vos limites');
    expect(windy.detail).toContain('puis rafales prévues à 30 nd à 18:00');
  });

  it('says a missing forecast is missing, with or without another event', () => {
    const none = run({ forecast: { status: 'missing' } });
    expect(none.line).toBe('Vent à venir inconnu : prévision indisponible');
    expect(none.tone).toBe('unknown');
    const late = run({ now: Date.parse('2026-12-23T15:20:00Z'), forecast: { status: 'missing' } });
    expect(late.line).toContain('Coucher du soleil');
    expect(late.detail).toContain('Vent à venir inconnu');
  });

  it('says « nothing » of an old forecast only as old', () => {
    const received = run({ forecast: forecast({ stale: true, fetchedAt: NOW - 20 * H }) });
    expect(received.tone).toBe('unknown');
    expect(received.line).toContain('prévision ancienne');
    const yesterday = run({ forecast: forecast({ modelAt: () => ({ label: 'AROME', run: Date.parse('2026-12-22T04:00:00Z') / 1000 }) }) });
    expect(yesterday.line).toContain('prévision ancienne');
    expect(yesterday.line).toContain('AROME du 22/12, 04 h UTC');
  });

  it('does not say « nothing » over hours the forecast leaves empty', () => {
    const o = run({ forecast: forecast({ gustAt: (h) => (h === 2 ? null : 8) }) });
    expect(o.line).toContain('incomplète');
    const f = forecast();
    expect(run({ forecast: { ...f, time: f.time.slice(0, 8) } }).line).toContain('incomplète');
  });

  it('names no model when none is known: the time it was received', () => {
    expect(run({ forecast: forecast({ modelAt: () => null }) }).line).toBe('Rien dans les 3 prochaines heures, selon la prévision reçue à 11:10');
  });

  it('knows nothing without a position, or with one from long ago', () => {
    expect(run({ place: null }).line).toContain('pas encore de position GPS');
    expect(run({ placeAgeMs: 45 * 60_000 }).line).toContain('GPS muet depuis 45 min');
    expect(run({ placeAgeMs: 5 * 60_000 }).detail).toContain('position d’il y a 5 min');
  });

  it('tells the turn of the stream in the narrows ahead', () => {
    const goulet = NARROWS.find((n) => n.name === 'Goulet de Brest')!;
    const boat = { lat: 48.25, lon: -5.2 };
    expect(narrowsAhead(boat, [])?.name).not.toBe('Goulet de Brest');
    const o = run({ place: { lat: 47.9, lon: -5.6 }, ahead: [{ lat: 48.3, lon: -5.3 }, goulet] });
    expect(kinds(o)).toContain('stream');
    expect(run({ place: { lat: 48.33, lon: -4.6 } }).events.find((e) => e.kind === 'stream')!.text).toMatch(/^Goulet de Brest : renverse prévue vers \d\d:\d\d$/);
    expect(o.events.find((e) => e.kind === 'stream')!.source).toContain('Shom');
  });

  // Camaret to Audierne, round the Toulinguet and through the Raz de Sein
  const CAMARET = { lat: 48.281, lon: -4.596 };
  const TO_AUDIERNE = [{ lat: 48.285, lon: -4.63 }, { lat: 48.24, lon: -4.68 }, { lat: 48.04, lon: -4.75 }, { lat: 48.005, lon: -4.54 }];

  it('on a route, tells only the narrows it crosses, not those around', () => {
    // The Goulet de Brest is five miles away, and the route turns its back to it
    expect(narrowsAhead(CAMARET, TO_AUDIERNE, true)?.name).toBe('Raz de Sein');
    expect(narrowsAhead(CAMARET, [TO_AUDIERNE[0], { lat: 48.2, lon: -4.9 }], true)).toBeNull();
    expect(narrowsAhead(CAMARET, [{ lat: 48.345, lon: -4.565 }, { lat: 48.37, lon: -4.48 }], true)?.name).toBe('Goulet de Brest');
    const o = run({ place: CAMARET, ahead: TO_AUDIERNE, onRoute: true });
    expect(o.events.filter((e) => e.kind === 'stream').every((e) => e.text.startsWith('Raz de Sein'))).toBe(true);
    // Without a route, the narrows around the boat are still told
    expect(narrowsAhead(CAMARET, [])?.name).toBe('Goulet de Brest');
  });

  it('is worth the little room of the reduced panel for the wind, the stream and what is not known', () => {
    expect(run().glance).toBe(false);
    expect(run({ now: Date.parse('2026-12-23T15:20:00Z') }).glance).toBe(false); // the sunset alone
    expect(run({ forecast: forecast({ gustAt: (h) => (h >= 2 ? 15.4 : 8) }) }).glance).toBe(true);
    // Said behind the sunset: it counts all the same
    expect(run({ now: Date.parse('2026-12-23T15:20:00Z'), forecast: forecast({ gustAt: (h) => (h >= 7 ? 15.4 : 8) }) }).glance).toBe(true);
    expect(run({ forecast: { status: 'missing' } }).glance).toBe(true);
    expect(run({ forecast: { status: 'loading' } }).glance).toBe(false);
    expect(run({ place: null }).glance).toBe(false);
  });

  it('names the next waypoint when it has a name', () => {
    const o = run({ waypoint: { number: 2, total: 4, name: 'Audierne', etaMs: NOW + 0.5 * H, source: 'd’après le plan (19:00), à l’heure' } });
    expect(o.line).toBe('Audierne (point 2 sur 4) vers 11:50');
  });

  it('says when a narrows has no figures', () => {
    const blind = NARROWS.find((n) => !n.atlas)!;
    expect(run({ place: { lat: blind.lat, lon: blind.lon } }).notes.join()).toContain(blind.name);
  });

  it('puts the day on an hour past midnight', () => {
    const o = run({ now: Date.parse('2026-12-23T22:20:00Z'), forecast: forecast({ gustAt: (h) => (h >= 14 ? 15.4 : 8) }) });
    expect(o.line).toContain('à 01:00 demain');
  });

  it('uses the clock of the place', () => {
    expect(run({ tz: 'America/New_York', forecast: forecast({ gustAt: (h) => (h >= 2 ? 15.4 : 8) }) }).line).toContain('07:00');
  });
});
