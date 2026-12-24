import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpstreamError } from '../../src/data/point-client';
import { DEFAULT_UNITS } from '../../src/data/units';
import { Cockpit } from '../../src/ui/cockpit';
import { cockpitSource } from '../../src/ui/cockpit-data';

const H = 3_600_000;
const NOW = Date.parse('2026-12-23T10:20:00Z');
const plain = (s: string | null) => (s ?? '').replace(/[\u00a0\u202f]/g, ' ');
const source = (o: Partial<Parameters<typeof cockpitSource>[0]> = {}) => {
  const s = cockpitSource({ now: NOW, tz: 'Europe/Paris', gps: 'off', fixAgeMs: null, point: null, timelineMs: null, ...o });
  return { ...s, title: plain(s.title), detail: plain(s.detail) };
};

describe('what the cockpit shows', () => {
  it('is my position now, whatever the hour of the timeline', () => {
    const s = source({ gps: 'on', fixAgeMs: 2000, timelineMs: NOW + 30 * H });
    expect(s).toMatchObject({ title: 'Ma position, maintenant', mine: true, atMs: NOW });
  });
  it('is the last known position, with its age, when the GPS is silent', () => {
    const s = source({ gps: 'on', fixAgeMs: 5 * 60_000, timelineMs: NOW + 30 * H });
    expect(s.title).toBe('Ma dernière position, il y a 5 min');
    expect(s.detail).toContain('GPS muet');
    expect(s.atMs).toBe(NOW);
  });
  it('is the centre of the map at the hour of the timeline without the GPS, and says it is not me', () => {
    const s = source({ timelineMs: NOW + 30 * H });
    expect(s.title).toBe('Centre de la carte, jeu. 24 à 17:20');
    expect(s.detail).toBe('Ni votre position, ni maintenant');
    expect(s).toMatchObject({ mine: false, atMs: NOW + 30 * H });
  });
  it('is the centre of the map now when the timeline has not moved', () => {
    expect(source()).toMatchObject({ title: 'Centre de la carte, maintenant', detail: 'Pas votre position', atMs: NOW });
    expect(source({ point: 'Camaret' }).title).toBe('Camaret, maintenant');
  });
  it('says the position is being looked for', () => {
    expect(source({ gps: 'locating' }).detail).toContain('recherche');
  });
});

describe('the cockpit on the GPS', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('shows the wind of now at my position while the timeline stands on tomorrow', async () => {
    const time = Array.from({ length: 72 }, (_, i) => Math.floor(NOW / H) * 3600 + (i - 12) * 3600);
    // 10 m/s now, 1 m/s tomorrow
    const speed = time.map((t) => (t * 1000 < NOW + 12 * H ? 10 : 1));
    const get = vi.fn(async (url: string) => {
      if (!url.includes('wind_gusts_10m')) throw new Error('not here');
      return { data: { timezone: 'Europe/Paris', utc_offset_seconds: 3600, hourly: { time, wind_speed_10m: speed, wind_gusts_10m: speed, wind_direction_10m: time.map(() => 270) } }, fetchedAt: NOW, stale: false };
    });
    const live = { state: { status: 'off', fix: null, motion: null, error: null } as Record<string, unknown>, start: vi.fn(), subscribe: vi.fn(() => () => {}) };
    const store = { get: () => ({ time: new Date(NOW + 30 * H).toISOString(), lat: 45, lon: -2, point: null }), on: () => () => {} };
    const ctx = { client: { get }, store, announce: vi.fn(), loading: { begin: vi.fn(), end: vi.fn(), fail: vi.fn() }, settings: { get: () => ({ units: DEFAULT_UNITS, window: { windMax: 12, gustMax: 15 }, windowChosen: false }) } };
    const cockpit = new Cockpit(ctx as never, live as never, []);
    document.body.replaceChildren(cockpit.el);
    cockpit.setOpen(true);
    await vi.advanceTimersByTimeAsync(20);
    const wind = () => cockpit.el.querySelector('.cockpit__tile--wind .cockpit__value')!.textContent;
    expect(wind()).toBe('2');
    const mine = cockpit.el.querySelector<HTMLButtonElement>('[data-testid="cockpit-gps"]')!;
    expect(mine.hidden).toBe(false);
    mine.click();
    expect(live.start).toHaveBeenCalled();
    cockpit.setOpen(false);
    live.state = { status: 'active', fix: { lat: 47.2, lon: -4.2, t: NOW, accuracy: 5 }, motion: null, error: null };
    cockpit.setOpen(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(wind()).toBe('19');
    expect(plain(cockpit.el.textContent)).toContain('Ma position, maintenant');
    expect(mine.hidden).toBe(true);
    // The clock of « now » runs without any event
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(plain(cockpit.el.textContent)).toContain('Ma dernière position, il y a 5 min');
    cockpit.setOpen(false);
  });

  it('inland, where the sea service refuses the place, there is no sea to load again: the tile says so, without a warning', async () => {
    const time = Array.from({ length: 72 }, (_, i) => Math.floor(NOW / H) * 3600 + (i - 12) * 3600);
    let status = 400;
    const get = vi.fn(async (url: string) => {
      if (url.includes('marine')) throw new UpstreamError(status, 'No data is available for this location');
      const v = time.map(() => 10);
      return { data: { timezone: 'Europe/Paris', utc_offset_seconds: 3600, hourly: { time, wind_speed_10m: v, wind_gusts_10m: v, wind_direction_10m: v, pressure_msl: v.map(() => 1013) } }, fetchedAt: NOW, stale: false };
    });
    const live = { state: { status: 'off', fix: null, motion: null, error: null }, start: vi.fn(), subscribe: vi.fn(() => () => {}) };
    const store = { get: () => ({ time: null, lat: 45.76, lon: 4.84, point: null }), on: () => () => {} };
    const ctx = { client: { get }, store, announce: vi.fn(), loading: { begin: vi.fn(), end: vi.fn(), fail: vi.fn() }, settings: { get: () => ({ units: DEFAULT_UNITS, window: { windMax: 12, gustMax: 15 }, windowChosen: false }) } };
    const cockpit = new Cockpit(ctx as never, live as never, []);
    document.body.replaceChildren(cockpit.el);
    const missing = cockpit.el.querySelector<HTMLElement>('[data-testid="cockpit-missing"]')!;
    cockpit.setOpen(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(missing.hidden).toBe(true);
    expect(plain(cockpit.el.textContent)).toContain('pas de données marines ici');
    cockpit.setOpen(false);
    // A service that is down is another matter: the sea is unknown
    status = 503;
    cockpit.setOpen(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(missing.hidden).toBe(false);
    cockpit.setOpen(false);
  });

  it('without a forecast, says once what is missing and offers one retry; the tiles stay unknown, never calm', async () => {
    const time = Array.from({ length: 72 }, (_, i) => Math.floor(NOW / H) * 3600 + (i - 12) * 3600);
    const net = { wind: false, others: false };
    const get = vi.fn(async (url: string) => {
      const wind = url.includes('wind_gusts_10m');
      if (!(wind ? net.wind : net.others)) throw new Error('offline');
      const v = time.map(() => 10);
      return { data: { timezone: 'Europe/Paris', utc_offset_seconds: 3600, hourly: { time, wind_speed_10m: v, wind_gusts_10m: v, wind_direction_10m: v, pressure_msl: v.map(() => 1013), wave_height: v.map(() => 1), swell_wave_height: v.map(() => 1) } }, fetchedAt: NOW, stale: false };
    });
    const live = { state: { status: 'off', fix: null, motion: null, error: null }, start: vi.fn(), subscribe: vi.fn(() => () => {}) };
    const store = { get: () => ({ time: null, lat: 45, lon: -2, point: null }), on: () => () => {} };
    const ctx = { client: { get }, store, announce: vi.fn(), loading: { begin: vi.fn(), end: vi.fn(), fail: vi.fn() }, settings: { get: () => ({ units: DEFAULT_UNITS, window: { windMax: 12, gustMax: 15 }, windowChosen: false }) } };
    const cockpit = new Cockpit(ctx as never, live as never, []);
    document.body.replaceChildren(cockpit.el);
    cockpit.setOpen(true);
    await vi.advanceTimersByTimeAsync(20);
    const missing = cockpit.el.querySelector<HTMLElement>('[data-testid="cockpit-missing"]')!;
    const again = () => [...cockpit.el.querySelectorAll('button')].filter((b) => b.textContent === 'Réessayer' && !b.closest('[hidden]'));
    expect(missing.hidden).toBe(false);
    expect(plain(missing.querySelector('p')!.textContent)).toBe('Prévision non chargée : vent, mer et pression inconnus.');
    expect(again()).toHaveLength(1);
    const tiles = [...cockpit.el.querySelectorAll('.cockpit__tile--error')];
    expect(tiles).toHaveLength(6);
    for (const t of tiles) {
      expect(t.querySelector('.cockpit__value')!.textContent).toBe('—');
      expect(t.querySelector('button')).toBeNull();
      expect(t.getAttribute('role')).toBeNull();
      expect(t.querySelector('.sr-only')!.textContent).toContain('inconnu');
    }
    // Nothing is loading any more: no grey bar that says otherwise
    expect(cockpit.el.querySelector('[aria-busy="true"]')).toBeNull();

    net.wind = true;
    again()[0].focus();
    again()[0].click();
    // The answer comes where the finger was: the button does not go while it loads
    expect(missing.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(plain(missing.querySelector('p')!.textContent)).toBe('Prévision non chargée : mer et pression inconnues.');
    expect(cockpit.el.querySelectorAll('.cockpit__tile--error')).toHaveLength(2);
    expect(cockpit.el.querySelector('.cockpit__cells')).not.toBeNull();
    net.others = true;
    again()[0].focus();
    again()[0].click();
    await vi.advanceTimersByTimeAsync(20);
    expect(missing.hidden).toBe(true);
    expect(cockpit.el.contains(document.activeElement)).toBe(true);
    cockpit.setOpen(false);
  });
});
