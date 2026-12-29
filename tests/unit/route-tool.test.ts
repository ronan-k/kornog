import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/app';
import { KN_PER_MS } from '../../src/data/units';
import { DEFAULT_STATE } from '../../src/state/store';
import { SettingsStore } from '../../src/state/settings';
import { encodeState } from '../../src/state/url';
import { lastNavRoute, setNavigator, type Navigator } from '../../src/tools/nav';
import { arrival, Progress } from '../../src/tools/nav-eta';
import { clearSession, loadSession, saveSession } from '../../src/tools/nav-session';
import { reopenTrip, startRoute } from '../../src/tools/route';
import { Notices } from '../../src/ui/notices';
import { toRouteHandoff } from '../../src/tools/waypoint-ops';
import { until } from './route-helpers';

/** The passage plan, not the departures that share its look. */
const planOf = (host: HTMLElement) => host.querySelector('.plan:not(.departures)');

// No canvas here: the tool falls back to its table
vi.mock('../../src/panels/charts', async (load) => ({ ...(await load<typeof import('../../src/panels/charts')>()), loadUPlot: () => Promise.reject(new Error('no canvas')) }));

// The route tool without a map, on a fake forecast: 10 kn abeam, gusts 14 kn, waves 0.5 m, and from
// 18:00 UTC each day a faster but gusty evening (18 kn, gusts 31 kn).
const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 8, 20);
const A = { lat: 47.45, lon: -3.0 };
const B = { lat: 47.35, lon: -2.85 };
const day0 = Date.UTC(2026, 11, 22);

let waves: number | null = 0.5;
/** The current of the marine forecast, knots, to the south-east. */
let stream: number | null = null;
const asked: string[] = [];
function forecast(url: string) {
  asked.push(url);
  const q = new URL(url).searchParams;
  const n = q.get('latitude')!.split(',').length;
  const vars = q.get('hourly')!.split(',');
  const time = Array.from({ length: 16 * 24 }, (_, i) => (day0 + i * H) / 1000);
  // The optimiser asks for knots, the rest of the app for metres a second
  const perKn = q.get('wind_speed_unit') === 'kn' ? 1 : 1 / KN_PER_MS;
  const value = (v: string, i: number) => {
    const evening = i % 24 >= 18;
    if (v === 'wave_height') return waves;
    if (v === 'ocean_current_velocity') return stream;
    if (v === 'ocean_current_direction') return stream === null ? null : 135;
    if (/direction/.test(v)) return 45;
    if (/gusts/.test(v)) return (evening ? 31 : 14) * perKn;
    if (/wind_speed/.test(v)) return (evening ? 18 : 10) * perKn;
    return 9;
  };
  const one = { hourly: Object.fromEntries([['time', time], ...vars.map((v) => [v, time.map((_, i) => value(v, i))])]) };
  return Array.from({ length: n }, () => one);
}

function open(points: { lat: number; lon: number; name?: string }[] = [A, B]) {
  const settings = new SettingsStore({ getItem: () => null, setItem: () => undefined });
  settings.update({ units: { ...settings.get().units, speed: 'kt' } });
  const notices = new Notices();
  const host = document.createElement('div');
  const button = document.createElement('button');
  button.dataset.tool = 'route';
  document.body.append(host, notices.el, button);
  const ctx = {
    settings,
    notices,
    map: null,
    activeTool: null,
    announce: vi.fn(),
    store: { state: { ...DEFAULT_STATE }, get() { return this.state; }, update(p: object) { Object.assign(this.state, p); } },
    loading: { begin: vi.fn(), end: vi.fn() },
    client: { budget: { waitFor: () => 0, usage: () => ({ minute: 0, hour: 0, day: 0 }) }, get: async (url: string) => ({ data: forecast(url), stale: false, fetchedAt: NOW }) }
  } as unknown as AppContext;
  let stop = startRoute(ctx, host, points);
  button.addEventListener('click', () => (stop = startRoute(ctx, host)));
  const press = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
  const text = (sel: string) => (host.querySelector(sel)?.textContent ?? '').replace(/\s/g, ' ');
  return { ctx, host, settings, press, text, close: () => stop() };
}
const coords = (host: HTMLElement) => [...host.querySelectorAll('.tool__coords')].map((x) => x.textContent);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  localStorage.clear();
  // jsdom blobs cannot be read here, and the export links are not what is tested
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
  asked.length = 0;
  waves = 0.5;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('« Partager » once the route is computed', () => {
  const button = (t: ReturnType<typeof open>, name: string) => [...t.host.querySelectorAll('button')].find((b) => b.textContent === name)!;
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
  });
  it('offers the link, the sheet and the text for someone ashore', async () => {
    const t = open();
    await until(() => planOf(t.host));
    const share = button(t, 'Partager');
    expect(share.getAttribute('aria-expanded')).toBe('false');
    expect(t.host.querySelector<HTMLElement>('.route-share')!.hidden).toBe(true);
    share.click();
    expect(share.getAttribute('aria-expanded')).toBe('true');
    expect([...t.host.querySelectorAll('.route-share button')].map((b) => b.textContent)).toEqual(['Lien de la route', 'Fiche de bord, à imprimer', 'Prévenir quelqu’un à terre']);

    button(t, 'Fiche de bord, à imprimer').click();
    const sheet = document.querySelector('dialog .board')!;
    expect(sheet.querySelectorAll('tbody tr').length).toBeGreaterThanOrEqual(2);
    expect(sheet.textContent!.replace(/\s/g, ' ')).toMatch(/10\/14/);
    document.querySelector<HTMLDialogElement>('dialog')!.close();

    button(t, 'Prévenir quelqu’un à terre').click();
    const text = document.querySelector('.shore__text')!.textContent!;
    const eta = t.host.querySelectorAll('.plan__stat--lead dd')[1].textContent!.slice(-5);
    expect(text).toMatch(new RegExp(`vers ${eta}`));
    // Leaving « now »: the link carries the hour all the same, whoever opens it later
    expect(text).toContain('2026-12-22T08');
    t.close();
  });
  it('stays open when the other route starts or ends its calculation while the choice is being made', async () => {
    const t = open();
    const state = (id: string) => t.host.querySelector<HTMLElement>(`.route-choices [data-choice="${id}"]`)?.dataset.state;
    await until(() => planOf(t.host));
    const other = t.host.querySelector<HTMLElement>('.route-choices [aria-pressed="false"]')!.dataset.choice!;
    button(t, 'Partager').click();
    const before = state(other);
    await until(() => state(other) !== before);
    expect(planOf(t.host)).toBeTruthy();
    expect(t.host.querySelector<HTMLElement>('.route-share')!.hidden).toBe(false);
    expect(button(t, 'Partager').getAttribute('aria-expanded')).toBe('true');
    t.close();
  });
  it('shares the link at once while there is no plan', () => {
    const t = open();
    expect(button(t, 'Partager').hasAttribute('aria-expanded')).toBe(false);
    t.close();
  });
});

describe('the current of the marine forecast', () => {
  afterEach(() => (stream = null));
  const minutes = (card: string) => {
    const m = /(?:(\d+) h )?(\d+)(?: min)?/.exec(card.replace(/^\D*/, ''))!;
    return Number(m[1] ?? 0) * 60 + Number(m[2]);
  };
  it('is counted in both routes, so that the gain of one on the other is not its own', async () => {
    const both = async () => {
      const t = open();
      const ready = (id: string) => t.host.querySelector<HTMLElement>(`.route-choices [data-choice="${id}"]`)?.dataset.state === 'ready';
      await until(() => planOf(t.host) && ready('short') && ready('fast'));
      const told = { short: minutes(t.text('[data-choice="short"]')), fast: minutes(t.text('[data-choice="fast"]')), plan: planOf(t.host)!.textContent!.replace(/\s/g, ' ') };
      t.close();
      return told;
    };
    const slack = await both();
    stream = 1.5;
    const carried = await both();
    expect(slack.plan).toContain('Courant non pris en compte');
    expect(carried.plan).toMatch(/Courant pris en compte.*jusqu’à 1,5 nd/);
    expect(carried.short).toBeLessThan(slack.short - 5);
    expect(Math.abs(carried.short - carried.fast)).toBeLessThanOrEqual(5);
  });
});

describe('charted dangers', () => {
  const across = [{ lat: 48.285, lon: -4.6585 }, { lat: 48.24, lon: -4.6583 }];
  const files = (answer: () => Response) => vi.stubGlobal('fetch', vi.fn(async (u: string | URL) => (String(u).includes('/seamarks/') ? answer() : Promise.reject(new TypeError('no network')))));
  afterEach(() => vi.unstubAllGlobals());

  // First: the page keeps a file once it is read
  it('are said not to be checked when their file cannot be read', async () => {
    files(() => new Response('', { status: 503 }));
    const t = open(across);
    await until(() => /pas pu être lus/.test(t.text('.route__coast')));
    t.close();
  });

  it('are named under the route before any calculation, then at the head of the plan', async () => {
    files(() => new Response(JSON.stringify({ marks: [['N', 4826763, -465704, 1, 'Mendufa'], ['r', 4826420, -465743, 0, 'Mendufa Bian', 'awash']] })));
    const t = open(across);
    await until(() => /Mendufa Bian \(roche/.test(t.text('.route__coast')));
    expect(t.text('.route__coast')).toMatch(/tronçon 1 → 2 : Mendufa \(cardinale nord\) laissée du mauvais côté/);
    await until(() => t.host.querySelector('.plan__warnings'));
    expect(t.text('.plan__warnings')).toMatch(/Danger, tronçon 1 → 2 : Mendufa/);
    t.close();
  });
});

describe('the coast asked about twice', () => {
  // Away from the other tests, whose files of marks must stay unread
  const gulf = [{ lat: 43.2, lon: 3.6 }, { lat: 43.1, lon: 3.7 }];
  /** Answers of the tile server's index, given when the test wants. */
  const indexes: (() => void)[] = [];
  beforeEach(() => {
    indexes.length = 0;
    vi.stubGlobal('fetch', vi.fn((u: string | URL, init?: RequestInit) => {
      if (String(u).includes('/seamarks/')) return Promise.resolve(new Response(JSON.stringify({ marks: [] })));
      if (String(u).endsWith('/planet')) return new Promise((r) => indexes.push(() => r(new Response(JSON.stringify({ tiles: ['https://tiles.test/{z}/{x}/{y}'] })))));
      // A slow tile that cannot be read
      return new Promise((r, reject) => {
        setTimeout(() => r(new Response('', { status: 404 })), 60);
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  // First: the page keeps a file once it is read
  it('the marks are read as far as the search for a way may widen', async () => {
    const t = open(gulf);
    await until(() => indexes.length === 1);
    const read = vi.mocked(fetch).mock.calls.map(([u]) => /seamarks\/([\d_-]+)\.json/.exec(String(u))?.[1]);
    expect(read).toContain('43_3');
    // Half a degree further east: only the widened search goes there
    expect(read).toContain('43_4');
    t.close();
  });

  it('an older request answered late does not stop the newer one', async () => {
    const t = open(gulf);
    await until(() => indexes.length === 1);
    const margin = [...t.host.querySelectorAll('select')].find((x) => x.value === '0.25')!;
    margin.value = '0.5';
    margin.dispatchEvent(new Event('change'));
    await until(() => indexes.length === 2);
    indexes[1]();
    await new Promise((r) => setTimeout(r, 20));
    indexes[0]();
    await until(() => /Côte non vérifiée/.test(t.text('.route__coast')), 3000);
    t.close();
  });

  it('says nothing of the coast once the route is no longer by boat', async () => {
    const t = open(gulf);
    await until(() => indexes.length === 1);
    t.press('Voiture');
    indexes[0]();
    await new Promise((r) => setTimeout(r, 1500));
    expect(t.host.querySelector<HTMLElement>('.route__coast')!.hidden).toBe(true);
    t.close();
  });

  it('nor when the tiles fail after the change', async () => {
    const t = open(gulf);
    await until(() => indexes.length === 1);
    indexes[0]();
    await new Promise((r) => setTimeout(r, 20));
    t.press('Voiture');
    await new Promise((r) => setTimeout(r, 1500));
    expect(t.host.querySelector<HTMLElement>('.route__coast')!.hidden).toBe(true);
    t.close();
  });
});

describe('best departure', () => {
  it('stays inside the sailor’s limits, gives wind, gusts and waves, and says the limits are the default ones', async () => {
    const t = open();
    t.press('Meilleur départ');
    await until(() => t.host.querySelector('.departures'));
    expect(t.text('.departures__lead')).toMatch(/Départ conseillé .*de jour\. Vent moyen jusqu’à 10 nœuds, rafales jusqu’à 14 nœuds, vagues jusqu’à 0,5 m/);
    expect(t.text('.departures__limits')).toContain('Limites par défaut');
    t.close();
  });

  it('judges again on the spot when a limit changes, with no new request', async () => {
    const t = open();
    t.press('Meilleur départ');
    await until(() => t.host.querySelector('.departures'));
    const n = asked.length;
    t.settings.update({ window: { ...t.settings.get().window, gustMax: 12 / KN_PER_MS } });
    expect(t.text('.departures__lead')).toContain('Aucun départ conseillé');
    expect(t.text('.departures__limits')).toContain('Vos limites');
    expect(t.host.querySelector('.departures')!.textContent).not.toContain('Recommandé');
    expect(asked).toHaveLength(n);
    t.close();
  });

  it('counts the scenarios of an ensemble on one tap only, for the departure of the plan, and keeps the count when the limits change', async () => {
    const t = open();
    await until(() => planOf(t.host));
    t.press('Meilleur départ');
    await until(() => t.host.querySelector('.departures'));
    const ensemble = () => asked.filter((u) => u.includes('ensemble-api')).length;
    expect(ensemble()).toBe(0);
    t.press('Et si la prévision se trompe ?');
    await until(() => t.host.querySelector('.futures__list'));
    expect(ensemble()).toBe(1);
    expect(t.text('.futures__list > li')).toMatch(/^Départ \d\d:20 : /);
    t.settings.update({ window: { ...t.settings.get().window, gustMax: 5 / KN_PER_MS } });
    await until(() => /ne reste dans vos limites/.test(t.text('.departures .futures__list')));
    expect(ensemble()).toBe(1);
    t.close();
  });

  it('is judged on the limits as they are once the dangers of the track are read', async () => {
    // The files of marks fail at first, then answer late, once the forecast is there
    let release = () => {};
    let waiting = false;
    const late = new Promise<Response>((r) => (release = () => r(new Response(JSON.stringify({ marks: [] })))));
    vi.stubGlobal('fetch', vi.fn(async (u: string | URL) => {
      if (!String(u).includes('/seamarks/')) throw new TypeError('no network');
      if (!asked.some((a) => a.includes('wave_height'))) return new Response('', { status: 503 });
      waiting = true;
      return (await late).clone();
    }));
    const t = open();
    t.press('Meilleur départ');
    await until(() => waiting);
    t.settings.update({ window: { ...t.settings.get().window, gustMax: 12 / KN_PER_MS } });
    release();
    await until(() => t.host.querySelector('.departures'));
    expect(t.text('.departures__lead')).toContain('Aucun départ conseillé');
    expect(t.host.querySelector('.departures')!.textContent).not.toContain('Recommandé');
    t.close();
    vi.unstubAllGlobals();
  });

  it('recommends nothing when the waves are unknown', async () => {
    waves = null;
    const t = open();
    t.press('Meilleur départ');
    await until(() => t.host.querySelector('.departures'));
    expect(t.text('.departures__lead')).toContain('Aucun départ conseillé');
    expect(t.text('.departures')).toContain('La prévision de vagues n’a pas pu être obtenue');
    t.close();
  });
});

describe('passage plan through the Raz de Sein', () => {
  const RAZ = [{ lat: 48.12, lon: -4.76 }, { lat: 47.97, lon: -4.76 }];
  it('says once when it is passed and whether the hour is right, and that the foul stream takes the arrival away', async () => {
    const t = open(RAZ);
    await until(() => t.host.querySelector('.gates'));
    expect(t.text('.gates')).toMatch(/Raz de Sein : vous y seriez à \d\d:\d\d, /);
    expect(t.text('.plan__warnings')).not.toContain('Raz de Sein');
    expect(t.text('.plan__assumptions')).toContain('Courants donnés au plus fort du passage');
    t.close();
  });
  it('one tap takes the departure that fits, and the plan then passes at the right hour', async () => {
    // The spring tides of that week leave a short window: found or not, the plan must agree with itself
    vi.setSystemTime(Date.UTC(2026, 11, 22, 8, 20));
    const t = open(RAZ);
    await until(() => t.host.querySelector('.gates'));
    if (!/bonne heure de marée|heure la moins mauvaise/.test(t.text('.gates'))) {
      // Beside its hours, or above them when another departure does better
      const button = () => t.host.querySelector<HTMLButtonElement>('.gates__answer:not([hidden]) button, [data-testid="route-gates-hours"] button');
      await until(button);
      const leave = button()!;
      leave.click();
      await until(() => /bonne heure de marée|heure la moins mauvaise/.test(t.text('.gates')));
    }
    expect(t.host.querySelector('[data-testid="route-gates-leave"]')).toBeNull();
    // Swept across at more than half its speed: neither the card nor the verdict is green
    if (/moins mauvaise/.test(t.text('.gates')) && !t.host.querySelector('[data-testid="route-over-limits"]')) {
      expect(t.text('[data-choice="short"]')).toMatch(/courant de travers jusqu’à \d,\d nd/);
      expect(t.host.querySelector('.route-choice__note--fits')).toBeNull();
      expect(t.host.querySelector('.route-verdict--neutral')).not.toBeNull();
    }
    t.close();
  });
  it('a route away from any pass shows nothing of it', async () => {
    const t = open();
    await until(() => planOf(t.host));
    expect(t.host.querySelector('.gates')).toBeNull();
    t.close();
  });
});

/** The tool opened on 24 December 2026, with a departure typed. */
const leaving = async (points: Parameters<typeof open>[0], iso: string) => {
  vi.setSystemTime(Date.UTC(2026, 11, 24, 8));
  const t = open(points);
  const dep = t.host.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
  const at = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  dep.value = `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}T${p(at.getHours())}:${p(at.getMinutes())}`;
  dep.dispatchEvent(new Event('change'));
  await until(() => planOf(t.host) );
  return t;
};

describe('the tide at the ports', () => {
  const ROCHELLE = { lat: 46.1591, lon: -1.1517, name: 'La Rochelle' };
  const RE = { lat: 46.2033, lon: -1.3672, name: 'Saint-Martin-de-Ré' };
  // Low water at La Rochelle-Pallice, 26 December 2026: 12:14 in Paris, 0,8 m
  it('no green tick on an arrival at low water: the port is to be checked, on the plan and on the card', async () => {
    const t = await leaving([ROCHELLE, RE], '2026-12-26T09:30Z');
    expect(t.text('[data-testid="route-port-access"]')).toMatch(/Arrivée près de la basse mer \(\d\d:14, 0,8 m\) : vérifiez l’accès au port\. Calculer un seuil/);
    expect(t.host.querySelector('.route-verdict--neutral')).not.toBeNull();
    expect(t.text('.plan__stats')).toMatch(/Arrivée.*marée \d,\d m, basse mer \d\d:14 \(0,8 m\)/);
    expect(t.text('[data-choice="short"]')).toContain('arrivée près de la basse mer');
    expect(t.text('[data-choice="short"]')).not.toContain('dans les limites');
    t.close();
  });
  it('no green tick through a narrows whose stream is not known: the card says so', async () => {
    const t = await leaving([{ lat: 47.51, lon: -3.05 }, { lat: 47.41, lon: -3.1 }], '2026-12-26T09:30Z');
    expect(t.text('[data-choice="short"]')).toContain('courant non connu dans un passage');
    expect(t.text('[data-choice="short"]')).not.toContain('dans les limites');
    t.close();
  });
  it('near high water at both ends, nothing is added', async () => {
    const t = await leaving([ROCHELLE, RE], '2027-01-02T10:00Z');
    expect(t.host.querySelector('[data-testid="route-port-access"]')).toBeNull();
    expect(t.host.querySelector('.route-verdict--neutral')).toBeNull();
    expect(t.text('.plan__stats')).toMatch(/pleine mer/);
    t.close();
  });
});

describe('a stream against the boat in the Raz de Sein', () => {
  // The strongest hour of the stream that sets north, 24 December 2026: 13:00 in Paris
  const POINTS = [{ lat: 48.25, lon: -4.76, name: 'Nord' }, { lat: 47.9, lon: -4.76, name: 'Sud' }];
  it('no hour of arrival on the card, the plan, the sheet, the text ashore nor when navigation starts', async () => {
    const t = await leaving(POINTS, '2026-12-24T10:00Z');
    expect(t.text('[data-choice="short"]')).toMatch(/Pas à cette heure.*courant trop fort dans le Raz de Sein/);
    expect(t.text('[data-choice="short"]')).not.toMatch(/arr\. /);
    expect(t.text('.gates__list')).toMatch(/Raz de Sein : vous y seriez à \d\d:\d\d, courant contre vous \(\d,\d nd\), plus fort que votre bateau : pas d’heure d’arrivée\./);
    expect(t.text('.plan__stat--lead:nth-child(2) dd')).toMatch(/^impossible à cette heure/);
    expect(t.host.textContent).not.toMatch(/arrivée prévue/);
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    t.press('Partager');
    t.press('Fiche de bord, à imprimer');
    expect(document.querySelector('.board header + section')!.textContent).toMatch(/Raz de Sein : vous y seriez.*pas d’heure d’arrivée/);
    document.querySelector('.board-dialog')!.remove();
    t.press('Prévenir quelqu’un à terre');
    await until(() => document.querySelector('.shore'));
    expect(document.querySelector<HTMLInputElement>('.shore input[type="datetime-local"]')!.value).toBe('');
    document.querySelector('.shore')!.remove();
    t.close();
  });
  it('a narrows without tide rules is told once in the plan, with its hours, before the verdict', async () => {
    // The strongest ebb of the Goulet de Brest meets a boat coming in
    const t = await leaving([{ lat: 48.33, lon: -4.45, name: 'Rade' }, { lat: 48.3, lon: -4.72, name: 'Large' }], '2026-12-24T01:00Z');
    const plan = planOf(t.host)!;
    const said = plan.textContent!.replace(/\s/g, ' ');
    expect(said.match(/Goulet de Brest de \d\d:\d\d à \d\d:\d\d/g)).toHaveLength(1);
    expect(said).toMatch(/courant \d,\d nd contre.*(arrivée non fiable|Plus fort que votre bateau)/);
    expect(plan.querySelector('.arrival-doubt')).toBeNull();
    t.close();
  });
  it('the doubt goes under way with the route: from the button, the toolbar and once the tool is closed', async () => {
    const start = vi.fn();
    setNavigator({ start } as unknown as Navigator);
    const t = await leaving(POINTS, '2026-12-24T10:00Z');
    t.press('Naviguer');
    // Read on the plan a second ago: no notice over the first buttons of the navigation
    expect(document.querySelector('[data-id="nav-stream"]')).toBeNull();
    const [points, plan] = start.mock.calls[0] as Parameters<Navigator['start']>;
    const now = Date.UTC(2026, 11, 24, 10);
    const a = (list: typeof points) => arrival({ points: list, etasMs: plan!.etasMs, next: 1, waypoint: list.length - 1, boat: list[0], now, progress: new Progress() });
    expect(a(points)).toMatchObject({ why: 'foul', endMs: null, foul: { blocked: true, where: 'dans le Raz de Sein' } });
    // What the toolbar starts, and what is kept on the device for tomorrow
    expect(a(lastNavRoute()).endMs).toBeNull();
    saveSession({ points, plan: plan! }, now);
    expect(a(loadSession(now + H)!.points).endMs).toBeNull();
    clearSession();
    setNavigator(null);
    t.close();
  });
  it('nor at a fixed speed, where the plan has no hours to give', async () => {
    const start = vi.fn();
    setNavigator({ start } as unknown as Navigator);
    localStorage.setItem('kornog.polar.v1', JSON.stringify({ calc: 'fixed' }));
    vi.setSystemTime(Date.UTC(2026, 11, 24, 10));
    const t = open(POINTS);
    await until(() => t.host.querySelector('.gates'));
    t.press('Naviguer');
    await until(() => start.mock.calls.length);
    expect((start.mock.calls[0] as Parameters<Navigator['start']>)[0].some((p) => 'foul' in p)).toBe(true);
    setNavigator(null);
    t.close();
  });
  it('the hours of the pass stand right under the cards, once, and « Naviguer » is no longer the main button', async () => {
    const t = await leaving(POINTS, '2026-12-24T10:00Z');
    await until(() => t.host.querySelector('.gates__hours li'));
    expect(t.host.querySelectorAll('.gates')).toHaveLength(1);
    expect(t.host.querySelector('.route-choices')!.nextElementSibling!.contains(t.host.querySelector('.gates'))).toBe(true);
    const nav = t.host.querySelector('[data-testid="route-navigate"]')!;
    expect(nav.classList.contains('btn--primary')).toBe(false);
    expect((nav as HTMLButtonElement).disabled).toBe(false);
    // Another route: nothing of the pass is left there
    t.press('Naviguer');
    t.close();
    const calm = open();
    await until(() => planOf(calm.host));
    expect(calm.host.querySelector('.gates')).toBeNull();
    expect(calm.host.querySelector('[data-testid="route-navigate"]')!.classList.contains('btn--primary')).toBe(true);
    calm.close();
  });
  it('the night alone over the limits is warned of once; with rough waves it keeps its own warning', async () => {
    const night = await leaving(POINTS, '2026-12-24T01:00Z');
    await until(() => night.host.querySelector('[data-testid="route-over-limits"]'));
    const box = () => night.host.querySelector('[data-testid="route-over-limits"]')!;
    expect(night.text('.plan__light')).toContain('du soleil');
    expect(box().classList.contains('route__over--night')).toBe(true);
    night.close();
    waves = 4;
    const rough = await leaving(POINTS, '2026-12-24T01:00Z');
    await until(() => rough.host.querySelector('[data-testid="route-over-limits"]'));
    expect(rough.host.querySelector('.route__over--night')).toBeNull();
    rough.close();
    waves = 0.5;
  });
  it('the next right hours come first, before the weather that is over the limits', async () => {
    waves = 4;
    const t = await leaving(POINTS, '2026-12-24T10:00Z');
    await until(() => t.host.querySelector('.gates__hours li'));
    const gates = t.host.querySelector('.gates')!;
    const refused = t.host.querySelector('[data-testid="route-over-limits"]')!;
    expect(gates.compareDocumentPosition(refused) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(t.text('.gates__hours')).toMatch(/de \d\d:\d\d à \d\d:\d\d.*Partir .*hors de vos limites : .*vagues/);
    t.close();
    waves = 0.5;
  });
});

describe('a route received from another boat', () => {
  const received = async (boat?: string, profile?: string) => {
    if (profile) localStorage.setItem('kornog.polar.v1', JSON.stringify({ profile, chosen: true }));
    const t = open([]);
    t.close();
    t.ctx.store.update({ route: { points: [A, B], departure: '2026-12-23T09:00:00.000Z', ...(boat ? { boat } : {}) } });
    document.querySelector<HTMLButtonElement>('[data-tool="route"]')!.click();
    await until(() => planOf(t.host));
    return t;
  };
  const NOTE = '[data-testid="route-sender-boat"]';
  it('says that the hours are for the boat of the reader, not for the one it was sent for', async () => {
    const t = await received('sport-25');
    await until(() => /25 pieds/.test(t.text(NOTE)));
    expect(t.text(NOTE)).toBe('Route envoyée pour un autre bateau (Voilier de sport 25 pieds). Ici, durée et heures sont calculées pour le profil par défaut : Croiseur 36 pieds.');
    // The address now tells the boat of who shares it next
    expect(t.ctx.store.get().route!.boat).toBe('croiseur-36');
    t.close();
  });
  it('a link without its boat says for which boat it is computed', async () => {
    const t = await received(undefined, 'croiseur-30');
    expect(t.text(NOTE)).toBe('Durée et heures calculées pour votre bateau (Croiseur 30 pieds), pas forcément celui de qui a envoyé la route.');
    t.close();
  });
  it('nothing to say for the same boat, nor of a route of one’s own', async () => {
    const same = await received('petit-6m', 'petit-6m');
    expect(same.host.querySelector<HTMLElement>(NOTE)!.hidden).toBe(true);
    same.close();
    const own = open();
    await until(() => planOf(own.host));
    expect(own.host.querySelector<HTMLElement>(NOTE)!.hidden).toBe(true);
    own.close();
  });
  it('the name of a polar of one’s own stays on the device', async () => {
    const polar = { id: 'custom', label: 'Bateau de Jean', twa: [40, 90, 150], tws: [6, 12, 20], speeds: [[4, 6, 7], [5, 7, 8], [4, 6, 8]] };
    localStorage.setItem('kornog.polar.v1', JSON.stringify({ profile: 'custom', custom: polar, chosen: true }));
    const t = open();
    await until(() => planOf(t.host));
    expect(t.ctx.store.get().route!.boat).toBe('perso');
    t.close();
  });
});

describe('asked in the evening', () => {
  const morning = (t: ReturnType<typeof open>) => t.host.querySelector<HTMLButtonElement>('[data-testid="route-morning"] button');
  it('a sailor by day is offered tomorrow after sunrise, and the plan for tonight stays', async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 22, 21, 10));
    const t = open();
    await until(() => planOf(t.host) && morning(t));
    expect(t.text('.route-line__sub')).toContain('départ maintenant');
    expect(morning(t)!.textContent!.replace(/\s/g, ' ')).toMatch(/^Partir mer\. 23,? 0[89]:\d[05]$/);
    morning(t)!.click();
    await until(() => planOf(t.host) && !morning(t));
    expect(t.host.querySelector('[data-testid="route-over-limits"]')).toBeNull();
    t.close();
  });
  it('nothing of it by day, for who sails at night, or when tomorrow is over the limits too', async () => {
    const day = open();
    await until(() => planOf(day.host));
    expect(morning(day)).toBeNull();
    day.close();
    vi.setSystemTime(Date.UTC(2026, 11, 22, 21, 10));
    waves = 4;
    const rough = open();
    await until(() => planOf(rough.host));
    expect(morning(rough)).toBeNull();
    rough.close();
    waves = 0.5;
  });
});

describe('« Arriver avant »', () => {
  const hour = (t: ReturnType<typeof open>, ms: number) => {
    const input = [...t.host.querySelectorAll('label')].find((l) => l.textContent!.startsWith('Arriver avant'))!.querySelector('input')!;
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, '0');
    input.value = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    input.dispatchEvent(new Event('change'));
  };
  const note = (t: ReturnType<typeof open>) => t.text('[data-testid="route-arrive-note"]');

  it('plans the last departure that arrives in time', async () => {
    const t = open();
    await until(() => planOf(t.host));
    t.press('Arriver avant');
    hour(t, Date.UTC(2026, 11, 22, 16));
    await until(() => /Dernier départ dans vos limites/.test(note(t)) && planOf(t.host));
    const at = new Date(t.ctx.store.get().route!.departure!).getTime();
    expect(at).toBeGreaterThan(NOW);
    expect(at).toBeLessThan(Date.UTC(2026, 11, 22, 16));
    // About 8.5 NM: less than three hours before
    expect(Date.UTC(2026, 11, 22, 16) - at).toBeLessThan(3 * H);
    t.close();
  });
  it('avoids the gusty evening, and says so when nothing else is left', async () => {
    const t = open();
    await until(() => planOf(t.host));
    t.press('Arriver avant');
    hour(t, Date.UTC(2026, 11, 22, 22));
    await until(() => /Dernier départ/.test(note(t)));
    expect(new Date(t.ctx.store.get().route!.departure!).getTime()).toBeLessThan(Date.UTC(2026, 11, 22, 18));
    t.settings.update({ window: { ...t.settings.get().window, windMax: 3, windMin: 0 }, windowChosen: true });
    await until(() => t.host.querySelector('[data-testid="route-arrive-none"]'));
    expect(t.text('[data-testid="route-arrive-none"]')).toMatch(/Aucun départ n’arrive avant .* dans vos limites : .*vent/);
    expect(planOf(t.host)).toBeNull();
    t.close();
  });
  it('an hour nobody can make: the soonest arrival, and « Maintenant » plans again', async () => {
    const t = open();
    await until(() => planOf(t.host));
    t.press('Arriver avant');
    hour(t, NOW + H / 2);
    await until(() => t.host.querySelector('[data-testid="route-arrive-none"]'));
    expect(t.text('[data-testid="route-arrive-none"]')).toMatch(/^Trop tôt/);
    t.press('Maintenant');
    await until(() => planOf(t.host));
    expect(t.host.querySelector('.arrive')!.hasAttribute('hidden')).toBe(true);
    t.close();
  });
});

describe('return trip', () => {
  it('reverses the route, leaves after the arrival and plans it', async () => {
    const t = open();
    const out = coords(t.host);
    await until(() => planOf(t.host));
    const dep = () => new Date(t.host.querySelector<HTMLInputElement>('input[type="datetime-local"]')!.value).getTime();
    const before = dep();
    const first = planOf(t.host);
    t.press('Préparer le retour');
    expect(coords(t.host)).toEqual(out.slice().reverse());
    expect(dep()).toBeGreaterThan(before + H);
    expect(dep() % H).toBe(0);
    await until(() => planOf(t.host) && planOf(t.host) !== first);
    t.close();
  });
});

describe('a result that comes while the form is being touched, on a phone', () => {
  beforeEach(() => document.documentElement.setAttribute('data-compact', ''));
  afterEach(() => document.documentElement.removeAttribute('data-compact'));

  it('does not fold the form under the finger, only once it is left alone', async () => {
    const t = open();
    const folded = () => t.host.querySelector('.tool')!.hasAttribute('data-folded');
    // A tap gives no focus to a button on an iPhone
    const touch = () => t.host.querySelector('.route__setup')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    // The finger stays busy however long the calculation takes
    await until(() => {
      touch();
      return planOf(t.host);
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(folded()).toBe(false);
    await until(folded);
    t.close();
  });
});

describe('« Choisir » on a phone', () => {
  const folded = (t: ReturnType<typeof open>) => t.host.querySelector('.tool')!.hasAttribute('data-folded');
  const field = (t: ReturnType<typeof open>) => t.host.querySelector<HTMLInputElement>('.route__when-field input[type="datetime-local"]')!;
  const pick = (t: ReturnType<typeof open>) => {
    const b = [...t.host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((x) => x.textContent === 'Choisir')!;
    b.focus();
    b.click();
  };
  beforeEach(() => document.documentElement.setAttribute('data-compact', ''));
  afterEach(() => document.documentElement.removeAttribute('data-compact'));
  it('brings the date in view, and the form stays open on it until one is set', async () => {
    const seen: Element[] = [];
    Element.prototype.scrollIntoView = function () { seen.push(this); };
    const t = open();
    await until(() => planOf(t.host) && folded(t));
    const first = planOf(t.host);
    t.host.querySelector<HTMLButtonElement>('.route-line')!.click();
    pick(t);
    expect(field(t).closest('label')!.hidden).toBe(false);
    await until(() => seen.some((e) => e.contains(field(t)) || e === field(t)));
    await until(() => planOf(t.host) && planOf(t.host) !== first);
    expect(folded(t)).toBe(false);
    const second = planOf(t.host);
    field(t).value = '2026-12-23T10:00';
    field(t).dispatchEvent(new Event('change'));
    await until(() => planOf(t.host) && planOf(t.host) !== second);
    await until(() => folded(t));
    t.close();
  });
  it('« Modifier » opens the form on its title: no list of places over the hour', async () => {
    const t = open();
    await until(() => planOf(t.host) && folded(t));
    const line = t.host.querySelector<HTMLButtonElement>('.route-line')!;
    expect(line.textContent).toMatch(/Modifier le trajet$/);
    line.click();
    expect(document.activeElement).toBe(t.host.querySelector('.tool__title'));
    t.close();
  });
  it('one button goes to the result when the hour shown is the right one', async () => {
    const t = open();
    await until(() => planOf(t.host) && folded(t));
    const first = planOf(t.host);
    t.host.querySelector<HTMLButtonElement>('.route-line')!.click();
    pick(t);
    await until(() => planOf(t.host) && planOf(t.host) !== first);
    t.press('Voir le résultat');
    expect(folded(t)).toBe(true);
    t.close();
  });
  it('the form over a result has one way on, at the bottom, and Back takes it too: the route stays open', async () => {
    const t = open();
    await until(() => planOf(t.host) && folded(t));
    const actions = () => [...t.host.querySelectorAll<HTMLElement>('.tool__actions button')].filter((b) => !b.hidden).map((b) => b.textContent);
    t.host.querySelector<HTMLButtonElement>('.route-line')!.click();
    expect(t.host.querySelector('.tool')!.hasAttribute('data-answer')).toBe(true);
    expect(actions()).toContain('Voir le résultat');
    expect([...t.host.querySelectorAll('button')].filter((b) => b.textContent === 'Voir le résultat')).toHaveLength(1);
    t.press('Voir le résultat');
    expect(folded(t)).toBe(true);
    t.host.querySelector<HTMLButtonElement>('.route-line')!.click();
    expect(!!t.ctx.toolBack?.()).toBe(true);
    expect(folded(t)).toBe(true);
    // On the result, Back closes the tool as before
    expect(!!t.ctx.toolBack?.()).toBe(false);
    expect(t.ctx.activeTool).toBe('route');
    t.close();
    expect(!!t.ctx.toolBack?.()).toBe(false);
  });
  it('without both places there is no result to go to: the bottom button and Back close', () => {
    const t = open([]);
    expect(t.host.querySelector('.tool')!.hasAttribute('data-answer')).toBe(false);
    expect([...t.host.querySelectorAll<HTMLElement>('.tool__actions button')].filter((b) => !b.hidden).map((b) => b.textContent)).toEqual(['Terminer']);
    expect(!!t.ctx.toolBack?.()).toBe(false);
    t.close();
  });
  it('opens, and shows its result, from the top', async () => {
    const t = open();
    t.host.scrollTop = 400;
    await until(() => planOf(t.host) && folded(t));
    expect(t.host.scrollTop).toBe(0);
    t.host.scrollTop = 400;
    t.close();
    const button = document.querySelector<HTMLButtonElement>('[data-tool="route"]')!;
    button.click();
    expect(t.host.scrollTop).toBe(0);
    t.close();
  });
  it('does not fold while the date is being typed', async () => {
    const t = open();
    await until(() => planOf(t.host) && folded(t));
    const first = planOf(t.host);
    t.host.querySelector<HTMLButtonElement>('.route-line')!.click();
    pick(t);
    field(t).focus();
    field(t).value = '2026-12-23T10:00';
    field(t).dispatchEvent(new Event('change'));
    await until(() => planOf(t.host) && planOf(t.host) !== first);
    await new Promise((r) => setTimeout(r, 700));
    expect(folded(t)).toBe(false);
    t.close();
  });
});

describe('the text ashore', () => {
  const told = async (t: ReturnType<typeof open>) => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    t.press('Prévenir quelqu’un à terre');
    await until(() => document.querySelector('.shore'));
    const text = document.querySelector('.shore__text')!.textContent!;
    document.querySelector('.shore')!.remove();
    return text;
  };
  it('names no boat nobody chose, covers one leg, then both once the return is prepared', async () => {
    const t = open([{ ...A, name: 'La Trinité' }, { ...B, name: 'Houat' }]);
    await until(() => planOf(t.host));
    const out = await told(t);
    expect(out).not.toMatch(/Bateau|Croiseur/);
    expect(out).toContain('ne couvre que ce trajet');
    const first = planOf(t.host);
    t.press('Préparer le retour');
    await until(() => planOf(t.host) && planOf(t.host) !== first);
    const back = await told(t);
    expect(back).toMatch(/Aller : La Trinité → Houat\nDépart : .*\nArrivée prévue : .*\nRetour : Houat → La Trinité\nDépart : .*\nArrivée prévue : /);
    expect(back.match(/Si pas de nouvelles/g)).toHaveLength(1);
    expect(back).not.toContain('ne couvre que');
    t.close();
  });
});

describe('return trip after sunset', () => {
  const plan = async (daylightOnly: boolean) => {
    const t = open();
    t.settings.update({ window: { ...t.settings.get().window, daylightOnly } });
    const dep = t.host.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
    const at = new Date(day0 + 15.5 * H);
    const p = (n: number) => String(n).padStart(2, '0');
    dep.value = `2026-12-22T${p(at.getHours())}:${p(at.getMinutes())}`;
    dep.dispatchEvent(new Event('change'));
    await until(() => t.host.querySelector('.plan__warnings'));
    expect(t.text('.plan__light')).toContain('Arrivée de nuit');
    t.press('Préparer le retour');
    const ms = new Date(dep.value).getTime();
    t.close();
    return ms;
  };
  it('waits for the day when the sailor only sails by day', async () => {
    // The sun rises about 07:57 UTC
    expect(await plan(true)).toBe(day0 + 32 * H);
  });
  it('leaves at the next hour when the night is accepted', async () => {
    expect(await plan(false)).toBeLessThan(day0 + 24 * H);
  });
});

describe('an empty or closed route', () => {
  it('says how to lay the points', () => {
    const t = open([]);
    expect(t.text('.tool__total')).toMatch(/touchez la carte/i);
    expect(t.text('.tool__total')).toMatch(/cherchez un lieu/i);
    // The first line of the sheet, the only one seen with large text, names both ways
    expect(t.host.textContent).toContain('Touchez la carte ou cherchez un lieu pour poser les étapes');
    // Two or three lines at most: the sheet is low when the tool opens
    expect(t.text('.tool__total').length).toBeLessThan(140);
    t.close();
  });

  it('closing keeps a way back, with the points and the departure', () => {
    const t = open();
    const dep = t.host.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
    dep.value = '2026-12-24T09:00';
    dep.dispatchEvent(new Event('change'));
    const laid = coords(t.host);
    t.press('Terminer');
    expect(t.host.childElementCount).toBe(0);
    expect(document.querySelector('.notice')!.textContent).toContain('Itinéraire fermé');
    t.press('Annuler');
    expect(coords(t.host)).toEqual(laid);
    expect(t.host.querySelector<HTMLInputElement>('input[type="datetime-local"]')!.value).toBe('2026-12-24T09:00');
    expect(document.querySelector('.notice')).toBeNull();
    t.close();
  });

  it('closing with nothing laid says nothing', () => {
    const t = open([]);
    t.press('Terminer');
    expect(document.querySelector('.notice')).toBeNull();
  });
});

describe('efficiency slider', () => {
  it('leaves vertical swipes to the panel, and does not call a faster boat safer', () => {
    const t = open();
    expect(t.host.querySelector<HTMLInputElement>('input[type="range"]')!.style.touchAction).toBe('pan-y');
    expect(t.host.textContent).not.toContain('Coefficient de sécurité');
    expect(t.host.textContent).toContain('moins prudent');
    t.close();
  });
  it('once moved, the plan is made again like after any other setting', async () => {
    const t = open();
    await until(() => planOf(t.host));
    const eta = () => t.host.querySelectorAll('.plan__stat--lead dd')[1]?.textContent;
    const before = eta();
    const slider = t.host.querySelector<HTMLInputElement>('input[id^="route-eff"]')!;
    slider.value = '60';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    expect(planOf(t.host)).toBeNull();
    await until(() => planOf(t.host));
    expect(eta()).not.toBe(before);
    t.close();
  });
});

describe('departure, arrival, go', () => {
  const named = [{ ...A, name: 'La Trinité' }, { ...B, name: 'Houat' }];
  const sweep = async (t: ReturnType<typeof open>) => {
    t.press('Meilleur départ');
    await until(() => t.host.querySelector('.departures'));
  };

  it('computes by itself once both ends are known, with the names in the table and the address', async () => {
    const t = open(named);
    await until(() => planOf(t.host));
    expect(t.text('[data-choice="short"]')).toMatch(/Au plus court.*arr\. .*NM.*départ près de la basse mer/i);
    expect([...t.host.querySelectorAll('.plan__place')].map((x) => x.textContent)).toContain('Houat');
    expect(encodeState(t.ctx.store.get())).toMatch(/trajet=47.45,-3,La\+Trinit%C3%A9;47.35,-2.85,Houat/);
    t.close();
    expect(t.ctx.store.get().route).toBeNull();
  });

  it('waits for an arrival, and asks for no weather until then', async () => {
    const t = open([named[0]]);
    await new Promise((r) => setTimeout(r, 900));
    expect(asked).toHaveLength(0);
    expect([...t.host.querySelectorAll<HTMLInputElement>('.route-places input')].map((i) => i.value)).toEqual(['La Trinité', '']);
    t.close();
  });

  it('the best departure leaves the passage plan where it is, and is offered beside it', async () => {
    const t = open(named);
    await until(() => planOf(t.host));
    const plan = planOf(t.host);
    await sweep(t);
    expect(planOf(t.host)).toBe(plan);
    expect(t.text('[data-choice="best"]')).toContain('Meilleur départ');
    t.host.querySelector<HTMLElement>('[data-choice="best"]')!.click();
    await until(() => planOf(t.host) && planOf(t.host) !== plan);
    // The comparison is still there, for another try
    expect(t.host.querySelector('.departures')).not.toBeNull();
    t.close();
  });

  it('the comparison can be kept to one day, without asking again', async () => {
    const t = open(named);
    await sweep(t);
    expect(t.host.querySelectorAll('.departures__all tbody tr')).toHaveLength(120);
    const n = asked.length;
    [...t.host.querySelectorAll<HTMLElement>('[role="radio"]')].find((b) => b.textContent === '1 jour')!.click();
    expect(t.host.querySelectorAll('.departures__all tbody tr')).toHaveLength(24);
    expect(t.text('.departures')).toContain('24 prochaines heures');
    expect(asked).toHaveLength(n);
    t.close();
    // The choice is kept
    const again = open(named);
    await sweep(again);
    expect(again.host.querySelectorAll('.departures__all tbody tr')).toHaveLength(24);
    again.close();
  });

  it('a limit changed judges the plan on screen again, with no new request', async () => {
    const t = open(named);
    await until(() => planOf(t.host));
    expect(t.host.querySelector('[data-testid="route-over-limits"]')).toBeNull();
    expect(t.text('.route-verdict')).toContain('Météo dans les limites par défaut');
    const n = asked.length;
    t.settings.update({ window: { ...t.settings.get().window, gustMax: 12 / KN_PER_MS } });
    expect(t.text('[data-testid="route-over-limits"]')).toMatch(/hors? .*limites|sort des limites : rafales/);
    expect(t.text('[data-choice="short"]')).toContain('hors limites : ');
    expect(asked).toHaveLength(n);
    t.close();
  });

  it('a route saved is kept with its name, and opens again', async () => {
    const t = open(named);
    t.press('Enregistrer');
    await until(() => /Mes routes \(1\)/.test(t.text('.route-saved')));
    t.close();
    const again = open([]);
    expect(again.text('.route-saved')).toContain('La Trinité → Houat');
    again.host.querySelector<HTMLElement>('[data-do="open"]')!.click();
    expect(coords(again.host)).toHaveLength(2);
    again.close();
  });

  it('the route that a hundred others push out is named', async () => {
    localStorage.setItem('kornog.routes.v1', JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, name: `Route ${i}`, points: [{ lat: 10 + i / 10, lon: 1 }, { lat: 10 + i / 10, lon: 2 }] }))));
    const t = open(named);
    t.press('Enregistrer');
    await until(() => /Route 99.*supprimée/.test(document.querySelector('.notice--info')?.textContent ?? ''));
    t.close();
  });

  it('a route the browser refuses to keep is not said to be saved', async () => {
    const t = open(named);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    t.press('Enregistrer');
    await until(() => /pas pu être enregistrée/.test(document.querySelector('.notice--warning')?.textContent ?? ''));
    expect(vi.mocked(t.ctx.announce).mock.calls.flat().join()).not.toContain('Route enregistrée');
    expect([...t.host.querySelectorAll('button')].map((b) => b.textContent)).toContain('Enregistrer');
    t.close();
  });

  it('a link or a reload opens the route, with its departure', async () => {
    const t = open([]);
    t.close();
    t.ctx.store.update({ route: { points: named, departure: '2026-12-24T09:00:00.000Z' } });
    const stop = startRoute(t.ctx, t.host);
    await until(() => planOf(t.host));
    expect(new Date(t.host.querySelector<HTMLInputElement>('input[type="datetime-local"]')!.value).toISOString()).toBe('2026-12-24T09:00:00.000Z');
    stop();
  });

  it('the last route is offered after the page was closed', () => {
    open(named).close();
    document.body.replaceChildren();
    const t = open([]);
    t.press('Reprendre la route : La Trinité → Houat');
    expect(coords(t.host)).toHaveLength(2);
    t.close();
  });

  it('the last route is still offered when only the departure is known', () => {
    open(named).close();
    document.body.replaceChildren();
    const t = open([named[1]]);
    t.press('Reprendre la route : La Trinité → Houat');
    expect(coords(t.host)).toHaveLength(2);
    t.close();
  });

  it('a navigation takes the plan with it, hours included, and can open it again', async () => {
    const start = vi.fn();
    setNavigator({ start } as unknown as Navigator);
    const t = open(named);
    await until(() => planOf(t.host));
    t.press('Naviguer');
    const [points, plan] = start.mock.calls[0] as Parameters<Navigator['start']>;
    expect(plan!.etasMs).toHaveLength(points.length);
    expect(plan!.etasMs![0]).toBe(Math.floor(NOW / 60_000) * 60_000);
    expect(plan!.trip).toMatchObject({ points: named, departure: null, mode: 'boat' });
    expect(t.ctx.activeTool).toBeNull();
    expect(reopenTrip(plan!.trip!)).toBe(true);
    await until(() => planOf(t.host));
    expect(coords(t.host)).toHaveLength(2);
    expect(t.text('.plan:not(.departures)')).toContain('Houat');
    setNavigator(null);
    t.close();
  });
});

describe('a route opened from a day already chosen', () => {
  const line = (t: ReturnType<typeof open>) => t.text('.route-line__sub');
  const SATURDAY = Date.UTC(2026, 11, 26, 8);
  beforeEach(() => document.documentElement.setAttribute('data-compact', ''));
  afterEach(() => document.documentElement.removeAttribute('data-compact'));
  it('leaves at the hour looked at, not now', async () => {
    toRouteHandoff('route', [A, B], SATURDAY);
    const t = open(null as never);
    await until(() => planOf(t.host) && line(t));
    expect(line(t)).toMatch(/départ sam\. 26/);
    expect(t.ctx.store.get().route?.departure).toBe(new Date(SATURDAY).toISOString());
    t.close();
  });
  it('an hour already past, or none, leaves now', async () => {
    for (const at of [NOW - H, null]) {
      toRouteHandoff('route', [A, B], at);
      const t = open(null as never);
      await until(() => planOf(t.host) && line(t));
      expect(line(t)).toContain('départ maintenant');
      t.close();
    }
  });
  it('the folded line follows a departure changed under it, before the new plan is there', async () => {
    const t = open();
    await until(() => planOf(t.host) && line(t));
    [...t.host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((x) => x.textContent === 'Choisir')!.click();
    expect(line(t)).not.toContain('maintenant');
    t.close();
  });
});

describe('the settings of the route', () => {
  const plain = (e: Element | null) => (e?.textContent ?? '').replace(/\s/g, ' ');
  const fold = (t: ReturnType<typeof open>) => t.host.querySelector<HTMLDetailsElement>('[data-testid="route-advanced"]')!;
  const title = (t: ReturnType<typeof open>) => plain(fold(t).querySelector('summary'));
  it('are all in one closed fold, the last thing of the panel; the places, the boat and the hour stay in sight', async () => {
    const t = open();
    await until(() => planOf(t.host));
    expect(t.host.querySelectorAll('details.advanced')).toHaveLength(1);
    expect(fold(t).open).toBe(false);
    expect(fold(t).querySelector('details')).toBeNull();
    expect(fold(t).parentElement!.lastElementChild).toBe(fold(t));
    expect(title(t)).toBe('Réglages avancés');
    for (const words of ['Vent moyen max', 'Rendement global', 'Temps perdu par virement', 'Distance à la côte', 'Intervalle des isochrones']) {
      const label = [...t.host.querySelectorAll('label')].find((l) => plain(l).trim().startsWith(words))!;
      expect(label.closest('details'), words).toBe(fold(t));
    }
    expect(t.host.querySelector('[data-testid="my-boat"]')!.closest('details')).toBeNull();
    t.close();
  });
  it('changed, are counted on the fold; the defaults come back, the boat stays', async () => {
    localStorage.setItem('kornog.polar.v1', JSON.stringify({ chosen: true, profile: 'croiseur-30', tackLossS: 90, stepMin: 30, efficiency: 0.93 }));
    const t = open();
    await until(() => planOf(t.host));
    expect(title(t)).toBe('Réglages avancés · 3 modifiés');
    const clearance = [...fold(t).querySelectorAll('select')].find((s) => s.options[0].text.startsWith('0,1 NM'))!;
    clearance.value = '1';
    clearance.dispatchEvent(new Event('change', { bubbles: true }));
    t.settings.update({ window: { ...t.settings.get().window, gustMax: 8 } });
    expect(title(t)).toBe('Réglages avancés · 5 modifiés');
    const { profile } = JSON.parse(localStorage.getItem('kornog.polar.v1')!) as { profile: string };
    fold(t).querySelector<HTMLButtonElement>('.advanced__reset')!.click();
    expect(title(t)).toBe('Réglages avancés');
    expect(JSON.parse(localStorage.getItem('kornog.polar.v1')!)).toMatchObject({ profile, tackLossS: 60, stepMin: 60, efficiency: 0.85 });
    expect(clearance.value).toBe('0.25');
    expect(t.settings.get().windowChosen).toBe(false);
    t.close();
  });
  it('the means of travel and a fixed speed are counted, and put back', () => {
    const t = open();
    [...fold(t).querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => plain(b) === 'Vitesse fixe')!.click();
    // No boat to compare departures with
    expect(t.host.querySelector<HTMLElement>('[data-testid="route-departures"]')!.hidden).toBe(true);
    expect(title(t)).toBe('Réglages avancés · 1 modifié');
    fold(t).querySelector<HTMLButtonElement>('.advanced__reset')!.click();
    expect([...fold(t).querySelectorAll('[role="radio"]')].find((b) => plain(b) === 'Polaires')!.getAttribute('aria-checked')).toBe('true');
    expect(title(t)).toBe('Réglages avancés');
    t.close();
  });
});
