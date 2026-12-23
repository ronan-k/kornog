// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadPlan, DownloadResult, DownloadState } from '../../src/offline/downloader';
import type { RegionManifest } from '../../src/offline/regions';
import { Notices } from '../../src/ui/notices';
import { createOfflineBadge, createOfflineNotice } from '../../src/ui/offline-badge';
import { createOfflineDialog, formatMo, type DialogDownloader, type OfflineDialogDeps } from '../../src/ui/offline-dialog';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-22T12:00:00Z');
const MB = 1_000_000;

beforeEach(() => {
  document.body.replaceChildren();
  // jsdom has no modal dialogs
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function region(patch: Partial<RegionManifest> = {}): RegionManifest {
  const run = { reference: '2026-12-22T06:00:00.000Z', validTimes: [], variables: [], completed: true };
  const file = { url: 'u', time: new Date(NOW + 24 * HOUR).toISOString(), run: run.reference, variables: ['wind_speed_10m'] };
  return {
    id: 'r1',
    name: 'Glénan',
    bbox: [-4.5, 47.5, -3.5, 48],
    createdAt: NOW - HOUR,
    savedAt: NOW - HOUR,
    windowHours: 48,
    layers: ['wind'],
    sources: [{ kind: 'atmosphere', modelId: 'ecmwf_ifs', domain: 'd', latest: run, files: [file] }],
    places: [],
    progress: { basemap: { bytes: 20 * MB, done: 1, total: 1 }, weather: { bytes: 30 * MB, done: 1, total: 1 }, points: { bytes: 0, done: 0, total: 0 } },
    missing: [],
    complete: true,
    erased: false,
    persisted: false,
    ...patch
  };
}

function fakeStore(initial: RegionManifest[] = []) {
  let items = initial;
  const listeners = new Set<(regions: readonly RegionManifest[]) => void>();
  const changed = () => listeners.forEach((l) => l(items));
  return {
    list: () => items,
    get: (id: string) => items.find((r) => r.id === id),
    regionAt: (lat: number, lon: number) => items.find(({ bbox: [w, s, e, n] }) => lon >= w && lon <= e && lat >= s && lat <= n),
    subscribe: (l: (regions: readonly RegionManifest[]) => void) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    save(r: RegionManifest) {
      items = items.some((x) => x.id === r.id) ? items.map((x) => (x.id === r.id ? r : x)) : [...items, r];
      changed();
    },
    remove(id: string) {
      items = items.filter((r) => r.id !== id);
      changed();
    }
  };
}

function fakeConnectivity(offline = false) {
  const listeners = new Set<(s: 'online' | 'offline') => void>();
  const c = {
    state: (offline ? 'offline' : 'online') as 'online' | 'offline',
    browserOffline: offline,
    subscribe: (l: (s: 'online' | 'offline') => void) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    set(off: boolean) {
      c.state = off ? 'offline' : 'online';
      c.browserOffline = off;
      listeners.forEach((l) => l(c.state));
    }
  };
  return c;
}

function plan(patch: Partial<DownloadPlan> = {}): DownloadPlan {
  return {
    mode: 'create',
    manifest: region({ id: 'new', complete: false }),
    estimate: { basemap: 27 * MB, weather: 60 * MB, points: 1 * MB, total: 88 * MB },
    refusal: null,
    coverage: [{ kind: 'atmosphere', modelId: 'ecmwf_ifs', domain: 'd', end: new Date(NOW + 48 * HOUR).toISOString(), shortened: false }],
    tiles: 10,
    stepBytes: {},
    ...patch
  };
}

const state = (patch: Partial<DownloadState> = {}): DownloadState => ({
  regionId: 'new',
  status: 'downloading',
  phase: 'weather',
  progress: { basemap: { bytes: 27 * MB, done: 10, total: 10 }, weather: { bytes: 6 * MB, done: 2, total: 20 }, points: { bytes: 0, done: 0, total: 3 } },
  expected: { basemap: 27 * MB, weather: 60 * MB, points: 1 * MB, total: 88 * MB },
  ...patch
});

interface Options {
  regions?: RegionManifest[];
  offline?: boolean;
  plan?: () => Promise<DownloadPlan>;
  deps?: Partial<OfflineDialogDeps>;
  unavailable?: boolean;
}

function mount(options: Options = {}) {
  const store = fakeStore(options.regions);
  const connectivity = fakeConnectivity(options.offline);
  const notices = new Notices();
  const announce = vi.fn();
  let listener: (s: DownloadState) => void = () => undefined;
  let finish: (r: DownloadResult) => void = () => undefined;
  const running = () => new Promise<DownloadResult>((resolve) => (finish = resolve));
  const downloader = {
    plan: vi.fn(options.plan ?? (async () => plan())),
    planUpdate: vi.fn(async () => plan({ mode: 'update', manifest: region() })),
    // Like the real one, the manifest is saved as soon as the download starts
    start: vi.fn((p: DownloadPlan) => {
      store.save(p.manifest);
      return running();
    }),
    resume: vi.fn((_id: string) => running()),
    cancel: vi.fn(() => finish({ status: 'incomplete', regionId: 'new', stopReason: 'cancelled' })),
    remove: vi.fn(async (id: string) => store.remove(id)),
    subscribe: vi.fn((l: (s: DownloadState) => void) => {
      listener = l;
      return () => true;
    })
  };
  const dialog = createOfflineDialog({
    downloader: options.unavailable ? null : (downloader as DialogDownloader),
    store,
    connectivity,
    notices,
    announce,
    area: () => [-4.5, 47.5, -3.5, 48],
    models: () => ({ atmosphere: 'ecmwf_ifs', waves: 'ecmwf_wam' }),
    places: () => ({ waypoints: [], favourites: [] }),
    refreshRuns: async () => undefined,
    freeBytes: async () => 2e9,
    persisted: async () => false,
    standalone: () => false,
    now: () => NOW,
    ...options.deps
  });
  document.body.append(dialog.el, notices.el);
  const el = dialog.el;
  const button = (label: string, within: Element = el) => [...within.querySelectorAll('button')].find((b) => b.textContent === label);
  return {
    el,
    connectivity,
    downloader,
    announce,
    button,
    row: (id = 'r1') => el.querySelector(`li[data-id="${id}"]`)!,
    text: () => el.textContent ?? '',
    emit: (s: DownloadState) => listener(s),
    finish: async (r: DownloadResult) => {
      finish(r);
      await flush();
    },
    notice: () => notices.el.textContent ?? '',
    open: async () => {
      dialog.open();
      await flush();
    }
  };
}

async function started(options: Options = {}) {
  const t = mount(options);
  await t.open();
  t.button('Télécharger')!.click();
  await flush();
  return t;
}

describe('offline dialog: estimate', () => {
  it('shows the three parts and the total, and enables the button (AE1)', async () => {
    const t = mount();
    await t.open();
    expect(t.text()).toContain('Carte 27\u00a0Mo · Météo 60\u00a0Mo · Points 1,0\u00a0Mo');
    expect(t.text()).toContain('Total estimé\u00a0: 88\u00a0Mo');
    expect(t.text()).toContain('Espace disponible');
    expect(t.text()).toContain('prévision jusqu’au');
    expect(t.button('Télécharger')!.disabled).toBe(false);
  });

  it('shows the reason of a refused plan and disables the button (AE2)', async () => {
    const t = mount({ plan: async () => plan({ refusal: 'too-wide', estimate: { basemap: 0, weather: 0, points: 0, total: 0 }, coverage: [] }) });
    await t.open();
    expect(t.text()).toContain('Zone trop large : zoomez davantage.');
    expect(t.button('Télécharger')!.disabled).toBe(true);
  });

  it('disables the button while pending and offers to try again after a failure', async () => {
    let fail: (e: Error) => void = () => undefined;
    const t = mount({ plan: () => new Promise<DownloadPlan>((_, reject) => (fail = reject)) });
    await t.open();
    expect(t.text()).toContain('Estimation en cours…');
    expect(t.button('Télécharger')!.disabled).toBe(true);
    fail(new Error('x'));
    await flush();
    expect(t.text()).toContain('L’estimation a échoué.');
    expect(t.button('Télécharger')!.disabled).toBe(true);
    t.button('Réessayer', t.el.querySelector('.offline-dialog__estimate')!)!.click();
    expect(t.downloader.plan).toHaveBeenCalledTimes(2);
  });

  it('gives one line per model, ending with the shorter of its two grids', async () => {
    const line = { kind: 'atmosphere' as const, modelId: 'ecmwf_ifs', shortened: false };
    const coverage = [
      { ...line, domain: 'a', end: new Date(NOW + 46 * HOUR).toISOString() },
      { ...line, domain: 'b', end: new Date(NOW + 48 * HOUR).toISOString() }
    ];
    const t = mount({ plan: async () => plan({ coverage }) });
    await t.open();
    const lines = [...t.el.querySelectorAll('.offline-dialog__estimate p')].filter((p) => p.textContent!.startsWith('Météo,'));
    expect(lines).toHaveLength(1);
  });

  it('formats sizes with one decimal under 10 Mo', () => {
    expect(formatMo(1_500_000)).toBe('1,5\u00a0Mo');
    expect(formatMo(27_400_000)).toBe('27\u00a0Mo');
  });
});

describe('offline dialog: what a zone holds', () => {
  it('says that depths are not in it, and that sea marks are', async () => {
    const t = mount();
    await t.open();
    expect(t.text()).toMatch(/Non compris\u00a0: les profondeurs/);
    expect(t.text()).toMatch(/balises, phares et dangers connus d’OpenStreetMap/);
  });

  it('says that sea marks are missing where none were extracted', async () => {
    const t = mount({ deps: { area: () => [-62, 14, -60, 16] } });
    await t.open();
    expect(t.text()).toMatch(/Non compris\u00a0: les profondeurs, les balises/);
  });
});

describe('offline dialog: a name and a button', () => {
  it('folds the model, the length and the layers at the end, says what is taken, and comes back to the defaults', async () => {
    const t = mount({ regions: [region()] });
    await t.open();
    const f = t.el.querySelector<HTMLDetailsElement>('details.advanced')!;
    const title = () => f.querySelector('summary')!.textContent!.replace(/\u00a0/g, ' ');
    expect(f.open).toBe(false);
    expect(t.el.querySelector('.dialog__body')!.lastElementChild).toBe(f);
    expect([...t.el.querySelectorAll('input, select')].filter((e) => !f.contains(e))).toHaveLength(1);
    const taken = () => t.el.querySelector('[data-testid="offline-layers"]')!.textContent!.replace(/\u00a0/g, ' ');
    expect(taken()).toBe('Prévision : vent et vagues, 48 h. Sans les rafales.');
    const gusts = f.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    gusts.click();
    await flush();
    expect(title()).toBe('Réglages avancés · 1 modifié');
    expect(taken()).toBe('Prévision : vent, rafales et vagues, 48 h.');
    f.querySelector<HTMLButtonElement>('.advanced__reset')!.click();
    await flush();
    expect(gusts.checked).toBe(false);
    expect(title()).toBe('Réglages avancés');
    expect(t.button('Télécharger')!.disabled).toBe(false);
  });
});

describe('offline dialog: a first choice that can be downloaded', () => {
  const sized = (max: { hours: number; waves: boolean }) => {
    const asked: string[] = [];
    const t = mount();
    t.downloader.plan.mockImplementation(async (...args: unknown[]) => {
      const r = args[0] as { windowHours: number; layers: string[] };
      const waves = r.layers.includes('waves');
      asked.push(`${r.windowHours}${waves ? '+' : ''}`);
      return plan({ refusal: r.windowHours > max.hours || (waves && !max.waves) ? 'weather-budget' : null });
    });
    return { ...t, asked };
  };

  it('comes down to 24 h when 48 h is over the limit, and says so', async () => {
    const t = sized({ hours: 24, waves: true });
    await t.open();
    expect(t.asked).toEqual(['48+', '24+']);
    expect(t.button('Télécharger')!.disabled).toBe(false);
    expect(t.el.querySelector<HTMLInputElement>('input[type="radio"]:checked')!.value).toBe('24');
    expect(t.text()).toMatch(/Durée ramenée à 24 h/);
    // The app shortened it, not the sailor
    expect(t.el.querySelector('details.advanced > summary')!.textContent).toBe('Réglages avancés');
  });

  it('tries the whole choice again with another model', async () => {
    const t = sized({ hours: 24, waves: true });
    await t.open();
    t.el.querySelector('select')!.dispatchEvent(new Event('change'));
    await flush();
    expect(t.asked).toEqual(['48+', '24+', '48+', '24+']);
  });

  it('gives up the waves last', async () => {
    const t = sized({ hours: 24, waves: false });
    await t.open();
    expect(t.asked).toEqual(['48+', '24+', '24']);
    expect(t.button('Télécharger')!.disabled).toBe(false);
    expect(t.text()).toMatch(/sans les vagues/);
  });

  it('leaves the choice of the user alone, with the reason of the refusal', async () => {
    const t = sized({ hours: 24, waves: true });
    await t.open();
    const long = t.el.querySelector<HTMLInputElement>('input[type="radio"][value="48"]')!;
    long.checked = true;
    long.dispatchEvent(new Event('change'));
    await flush();
    expect(t.button('Télécharger')!.disabled).toBe(true);
    expect(t.text()).toContain('La météo dépasse la limite');
    expect(t.text()).not.toMatch(/ramenée/);
  });
});

describe('offline dialog: download', () => {
  it('updates the counters of each part and the progress element', async () => {
    const t = await started();
    t.emit(state());
    const counter = (part: string) => t.el.querySelector(`[data-part="${part}"]`)!.textContent;
    expect(counter('basemap')).toBe('10 sur 10 · 27\u00a0Mo');
    expect(counter('weather')).toBe('2 sur 20 · 6,0\u00a0Mo');
    expect(counter('points')).toBe('0 sur 3 · 0,0\u00a0Mo');
    const bar = t.el.querySelector('progress')!;
    expect(bar.getAttribute('aria-valuenow')).toBe('38');
    t.emit(state({ progress: { ...state().progress, weather: { bytes: 60 * MB, done: 20, total: 20 } } }));
    expect(bar.getAttribute('aria-valuenow')).toBe('99');
  });

  it('cancels, and the row becomes incomplete with « Reprendre »', async () => {
    const t = await started();
    t.button('Annuler')!.click();
    await flush();
    expect(t.downloader.cancel).toHaveBeenCalled();
    expect(t.row('new').textContent).toContain('Incomplète');
    expect(t.button('Reprendre', t.row('new'))!.disabled).toBe(false);
  });

  it('offers « Reprendre » after a failed update that left the region complete', async () => {
    const t = mount({ regions: [region({ stopReason: 'network', nextSources: region().sources })] });
    await t.open();
    expect(t.row().textContent).toContain('Complète');
    expect(t.row().textContent).toContain('Connexion impossible');
    t.button('Reprendre', t.row())!.click();
    expect(t.downloader.resume).toHaveBeenCalledWith('r1');
  });

  it('keeps downloading once closed, with a progress notice then the completion', async () => {
    const t = await started();
    t.emit(state());
    t.el.close();
    expect(t.downloader.cancel).not.toHaveBeenCalled();
    expect(t.notice()).toContain('Téléchargement de «\u00a0Zone du 22 décembre');
    expect(t.notice()).toContain('30\u00a0%');
    expect(t.notice()).toContain('Ouvrir');
    await t.finish({ status: 'complete', regionId: 'new' });
    expect(t.notice()).toContain('enregistrée.');
    expect(t.announce).toHaveBeenLastCalledWith(expect.stringContaining('enregistrée.'));
  });

  it('raises a notice with the reason when a closed download stops', async () => {
    const t = await started();
    t.el.close();
    await t.finish({ status: 'incomplete', regionId: 'new', stopReason: 'storage-full' });
    expect(t.notice()).toContain('téléchargement interrompu. Le stockage de l’appareil est plein.');
    expect(t.announce).toHaveBeenLastCalledWith(expect.stringContaining('interrompu'));
  });

  it('returns to the progress view when opened again', async () => {
    const t = await started();
    t.el.close();
    await t.open();
    expect(t.el.querySelector('progress')).not.toBeNull();
    expect(t.button('Télécharger')).toBeUndefined();
  });

  it('looks for newer runs before an update', async () => {
    const order: string[] = [];
    const t = mount({ regions: [region()], deps: { refreshRuns: async (d) => void order.push(`refresh ${d.join()}`) } });
    t.downloader.planUpdate.mockImplementation(async () => {
      order.push('plan');
      return plan({ mode: 'update' });
    });
    await t.open();
    t.button('Mettre à jour', t.row())!.click();
    await flush();
    expect(order).toEqual(['refresh d', 'plan']);
    expect(t.downloader.start).toHaveBeenCalled();
  });
});

describe('offline dialog: list', () => {
  it('shows an erased region with its two actions (AE6)', async () => {
    const t = mount({ regions: [region({ erased: true })] });
    await t.open();
    expect(t.row().textContent).toContain('Effacée par le navigateur');
    expect([...t.row().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Télécharger à nouveau', 'Supprimer']);
    t.button('Télécharger à nouveau', t.row())!.click();
    await flush();
    expect(t.downloader.start.mock.calls[0]![0].manifest.id).toBe('r1');
  });

  it('shows an expired region with the time its forecast ended', async () => {
    const t = mount({ regions: [region()], deps: { now: () => NOW + 30 * HOUR } });
    await t.open();
    expect(t.row().textContent).toContain('Périmée');
    expect(t.row().textContent).toContain('Prévision terminée le 23 décembre');
  });

  it('lists a route kept for the sea, completed from the route itself', async () => {
    const t = mount({ regions: [region({ name: 'Brest – Camaret', sources: [], layers: [], route: { track: [], answers: [] }, missing: ['x'] })] });
    await t.open();
    expect(t.row().textContent).toContain('Brest – Camaret');
    expect(t.row().textContent).toContain('Route\u00a0: elle se complète et s’actualise depuis l’itinéraire.');
    expect([...t.row().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Supprimer']);
  });

  it('asks before deleting and removes the row once the downloader has', async () => {
    const t = mount({ regions: [region()] });
    await t.open();
    t.button('Supprimer', t.row())!.click();
    expect(t.downloader.remove).not.toHaveBeenCalled();
    expect(t.row().textContent).toContain('Supprimer «\u00a0Glénan\u00a0»');
    t.button('Supprimer définitivement', t.row())!.click();
    await flush();
    expect(t.downloader.remove).toHaveBeenCalledWith('r1');
    expect(t.el.querySelector('li[data-id="r1"]')).toBeNull();
  });
});

describe('offline dialog: conditions', () => {
  it('shows the 7-day hint when storage is not persistent and the app is not installed', async () => {
    const t = mount();
    await t.open();
    const hint = t.el.querySelector<HTMLElement>('.offline-dialog__hint')!;
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toContain('7 jours');
  });

  it('hides the hint in the installed app', async () => {
    const t = mount({ deps: { standalone: () => true } });
    await t.open();
    expect(t.el.querySelector<HTMLElement>('.offline-dialog__hint')!.hidden).toBe(true);
  });

  it('shows a message instead of the form where regions cannot be saved', async () => {
    const t = mount({ unavailable: true });
    await t.open();
    expect(t.el.open).toBe(true);
    expect(t.text()).toContain('Ce navigateur ne permet pas d’enregistrer des zones hors ligne.');
    expect(t.el.querySelector('input')).toBeNull();
  });

  it('puts the list first offline and disables download, update and resume', async () => {
    const t = mount({ offline: true, regions: [region(), region({ id: 'r2', complete: false }), region({ id: 'r3', erased: true })] });
    await t.open();
    const text = t.text();
    expect(text.indexOf('Zones enregistrées')).toBeLessThan(text.indexOf('Connexion nécessaire pour télécharger'));
    expect(t.button('Télécharger')).toBeUndefined();
    expect(t.button('Mettre à jour', t.row())!.disabled).toBe(true);
    expect(t.button('Reprendre', t.row('r2'))!.disabled).toBe(true);
    expect(t.button('Télécharger à nouveau', t.row('r3'))!.disabled).toBe(true);
    expect(t.button('Supprimer', t.row())!.disabled).toBe(false);
    expect(t.downloader.plan).not.toHaveBeenCalled();
    t.connectivity.set(false);
    await flush();
    expect(t.button('Télécharger')!.disabled).toBe(false);
    expect(t.button('Mettre à jour', t.row())!.disabled).toBe(false);
  });
});

describe('offline dialog: asking again', () => {
  it('gives the list buttons back after « Réessayer » in the offline view', async () => {
    const t = mount({ regions: [region()] });
    // A failed request flagged the state while the browser still has a network
    t.connectivity.state = 'offline';
    await t.open();
    expect(t.button('Mettre à jour', t.row())!.disabled).toBe(true);
    t.button('Réessayer')!.click();
    await flush();
    expect(t.button('Mettre à jour', t.row())!.disabled).toBe(false);
  });
});

describe('offline badge', () => {
  it('is hidden online, shown offline, and names the region at the map centre', () => {
    const connectivity = fakeConnectivity();
    let centre = { lat: 47.7, lon: -4 };
    const announce = vi.fn();
    const onOpen = vi.fn();
    const badge = createOfflineBadge({ connectivity, regions: fakeStore([region()]), centre: () => centre, onOpen, announce });
    expect(badge.el.hidden).toBe(true);
    connectivity.set(true);
    expect(badge.el.hidden).toBe(false);
    expect(badge.el.textContent).toContain('Hors ligne');
    expect(badge.el.textContent).toContain('Glénan');
    expect(announce).toHaveBeenLastCalledWith('Hors ligne');
    centre = { lat: 10, lon: 10 };
    badge.refresh();
    expect(badge.el.textContent).not.toContain('Glénan');
    badge.el.click();
    expect(onOpen).toHaveBeenCalled();
    connectivity.set(false);
    expect(badge.el.hidden).toBe(true);
  });
});

describe('offline map notice', () => {
  it('is raised by an offline unavailable status and removed by a ready one', () => {
    const notices = new Notices();
    const update = createOfflineNotice(notices, fakeConnectivity(true));
    update({ kind: 'unavailable', reason: 'Hors ligne : ce pas de temps n’a pas été téléchargé' });
    expect(notices.el.textContent).toContain('n’a pas été téléchargé');
    update({ kind: 'loading', reason: undefined });
    expect(notices.has('offline-missing')).toBe(true);
    update({ kind: 'ready', reason: undefined });
    expect(notices.has('offline-missing')).toBe(false);
  });

  it('says nothing while online', () => {
    const notices = new Notices();
    createOfflineNotice(notices, fakeConnectivity())({ kind: 'unavailable', reason: 'Modèle non publié.' });
    expect(notices.has('offline-missing')).toBe(false);
  });
});
