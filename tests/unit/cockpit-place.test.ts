import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
});
