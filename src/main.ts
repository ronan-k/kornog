/**
 * Kornog entry point: reads the shared view from the URL, builds the shell around the map and
 * wires every part to the one state store.
 */
import { L, LANG } from './i18n';
import { followTouch } from './ui/touch-focus';
import './styles/tokens.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/panels.css';
import './styles/skewt.css';
import './styles/tools.css';
import './styles/observations.css';
import './styles/live.css';
import './styles/nav.css';
import './styles/mobile.css';
import './styles/offline.css';
import './styles/race.css';
import './styles/night.css';
import './styles/chart.css';
import './styles/home.css';
import type { AppContext } from './app';
import { createCache } from './data/cache';
import { EarlyWeather, type EarlyStart } from './data/early';
import { PointClient } from './data/point-client';
import { RunResolver, storedRunsProvider } from './data/runs';
import { nearName } from './data/near-name';
import { settledWithin } from './data/timeout';
import { WEATHER_ANCHOR, loadBasemap, openBasemap, setBasemapRegionProvider, setPoleFade } from './map/basemap';
import { firstWeather } from './layers/first-weather';
import { basemapView, offerChartAtSea } from './map/chart-view';
import { flyTo } from './map/map';
import { Connectivity, reportingFetch } from './offline/connectivity';
import { blockCacheUrl, PinnedBlockCache, setPinnedFileStore } from './offline/pinned-blocks';
import { PinnedResponseCache, pin } from './offline/pinned-responses';
import { RegionStore } from './offline/store';
import { ScreenWakeLock } from './offline/wake-lock';
import { loadUPlot } from './panels/charts';
import { HomeCard } from './panels/home-card';
import { GO_THERE, GO_THERE_NAME, PointPanel } from './panels/point-panel';
import { HomePort } from './state/home';
import { HOME_ZOOM, openingView, saveView } from './state/last-view';
import { SettingsStore } from './state/settings';
import { DEFAULT_STATE, Store } from './state/store';
import { bindUrl, encodeState } from './state/url';
import { Favourites, createFavouriteToggle, createFavouritesMenu } from './tools/favourites';
import { createHomeToggle } from './tools/home-toggle';
import { MY_POSITION } from './tools/place-search';
import { placeRoutePoints, setStartFirst, toRouteHandoff } from './tools/waypoint-ops';
import { createSearch } from './tools/search';
import { createAboutDialog, createSettingsDialog } from './ui/dialogs';
import { debounced, h, icon } from './ui/dom';
import { BackGuard, holdWhile, LEAVE_MS, type Closable } from './ui/back-guard';
import { createHelpDialog } from './ui/help';
import { HomeQuestion } from './ui/home-question';
import { createNoMapBanner } from './ui/nomap';
import { attachSheet } from './ui/sheet';
import { ICONS, brandMarkElement } from './ui/icons';
import { LoadingBar, LoadingTracker } from './ui/loading-bar';
import { Notices } from './ui/notices';
import { PlaceHour } from './ui/place-hour';
import { createOfflineBadge, createOfflineNotice, isOffline } from './ui/offline-badge';
import { StartNote, StillShownNote } from './ui/start-note';
import { leaveLightMode, startBootGuard } from './boot-guard';
import { holdPublishedVersion, registerServiceWorker, watchStaleVersion } from './pwa';

followTouch();

function applyTheme(settings: SettingsStore) {
  document.documentElement.dataset.theme = settings.dark() ? 'dark' : 'light';
  document.documentElement.dataset.motion = settings.reducedMotion() ? 'reduce' : 'full';
}

/** The word shown with a tool's icon, on desktop and in the « Outils » sheet of phones. Its accessible name contains it. */
const worded = <T extends HTMLElement>(el: T, word: string): T => {
  el.dataset.label = word;
  return el;
};

/** Set for this tab: the home card does not open by itself (closed with its button, or a shared link). */
const CARD_OFF_KEY = 'kornog.home-card.off';

/** Phones: narrow screens, or a touch device turned sideways (short viewport). */
const COMPACT_QUERY = '(max-width: 767px), (pointer: coarse) and (max-height: 500px)';

/** How long the connection state must hold before the basemap follows it: a weak signal flaps. */
const BASEMAP_HOLD_MS = 5000;
/** Longest wait for the browser to say which saved regions it still holds. */
const RECONCILE_WAIT_MS = 2000;

/** The Cache API, or undefined where it is missing or refused (insecure context, private mode). */
function cacheStorage(): CacheStorage | undefined {
  try {
    return typeof caches === 'undefined' ? undefined : caches;
  } catch {
    return undefined;
  }
}

async function boot() {
  document.documentElement.lang = LANG;
  document.title = L('Kornog, carte météo libre', 'Kornog, free weather map');
  const settings = new SettingsStore();
  const notices = new Notices();
  applyTheme(settings);
  const compactMq = matchMedia(COMPACT_QUERY);
  const syncCompact = () => document.documentElement.toggleAttribute('data-compact', compactMq.matches);
  compactMq.addEventListener('change', syncCompact);
  syncCompact();

  const live = h('div.sr-only', { 'aria-live': 'polite', role: 'status' });
  // Persist the API budget ledger and the 429 block across reloads; storage can throw (private mode)
  let storage: Storage | undefined;
  try {
    storage = window.localStorage;
  } catch {
    storage = undefined;
  }
  const home = new HomePort(storage);
  // The address first, else the last view of this device, on the home port
  const opening = openingView(location.search, storage, home.get());
  const { invalid } = opening;
  const store = new Store({ ...DEFAULT_STATE, ...opening.state });
  // The first weather is asked for now, while the code that draws it is loading
  const early = new EarlyWeather({
    fetch: (u, i) => fetch(u, i),
    start: (window as unknown as { __kornogEarly?: EarlyStart }).__kornogEarly,
    // In the block cache or in a saved region
    held: async (file) => !!(await cacheStorage()?.match(blockCacheUrl(`${file}/block/0`)))
  });
  const first = navigator.onLine ? firstWeather(store.get()) : null;
  const firstFile = first ? early.begin(first.domain, store.get().time) : null;
  let session: Storage | undefined;
  try {
    session = window.sessionStorage;
  } catch {
    session = undefined;
  }
  const cardOff = (off: boolean) => {
    try {
      if (off) session?.setItem(CARD_OFF_KEY, '1');
      else session?.removeItem(CARD_OFF_KEY);
    } catch {
      // the card may open once more
    }
  };
  const cardIsOff = () => {
    try {
      return session?.getItem(CARD_OFF_KEY) === '1';
    } catch {
      return false;
    }
  };
  if (opening.centred) cardOff(false);
  else if (!opening.home) cardOff(true);
  const boot = startBootGuard(storage);
  watchStaleVersion(notices);
  if (boot.light) {
    notices.show({
      id: 'light-mode',
      kind: 'info',
      timeout: 12_000,
      text: boot.crashed
        ? L('La page s’est fermée toute seule, sans doute par manque de mémoire. Kornog passe en mode allégé : carte moins fine, sans particules.', 'The page closed by itself, probably for lack of memory. Kornog switches to light mode: coarser map, no particles.')
        : L('Mode allégé actif : carte moins fine, sans particules.', 'Light mode is on: coarser map, no particles.'),
      actions: [
        {
          label: L('Mode complet', 'Full mode'),
          run: () => {
            leaveLightMode(storage);
            location.reload();
          }
        }
      ]
    });
  }
  // Offline regions. The connection state and the index are on the context before any map
  // controller exists: it reads them from its first render.
  const cacheApi = cacheStorage();
  const regions = new RegionStore();
  setPinnedFileStore(regions);
  // A storage slow to answer must not keep the app from opening: the list is put right when it does
  if (cacheApi) await settledWithin(regions.reconcile(cacheApi), RECONCILE_WAIT_MS);
  const connectivity = new Connectivity(navigator, window);
  const network = reportingFetch(connectivity, early.fetcher);
  const runs = new RunResolver(network, storedRunsProvider(regions));
  const responses = createCache();
  const client = new PointClient({ cache: cacheApi ? new PinnedResponseCache(responses, regions, cacheApi) : responses, storage, fetcher: network, offline: () => isOffline(connectivity) });
  const ctx: AppContext = {
    store,
    settings,
    runs,
    connectivity,
    offline: regions,
    client,
    notices,
    loading: new LoadingTracker(),
    map: null,
    activeTool: null,
    announce: (text) => {
      live.textContent = '';
      requestAnimationFrame(() => (live.textContent = text));
    }
  };
  client.onRateLimited((e) => notices.rateLimited(e));
  // Development only: lets the browser checks inspect the running app
  if (import.meta.env.DEV) (window as unknown as { __kornog: AppContext }).__kornog = ctx;
  if (invalid.length) {
    notices.show({ id: 'invalid-link', kind: 'warning', text: L(`Une partie du lien partagé n’a pas pu être lue (${invalid.join(', ')}) : les réglages par défaut sont utilisés à la place.`, `Part of the shared link could not be read (${invalid.join(', ')}): the default settings are used instead.`) });
  }

  const app = document.getElementById('app')!;
  const mapHost = h('main.map', { id: 'map', 'aria-label': L('Carte météo', 'Weather map') });
  const chrome = h('div.chrome', { role: 'region', 'aria-label': L('Commandes de la carte', 'Map controls') });
  const loadingBar = new LoadingBar(ctx.loading, mapHost);
  // Chrome first: the keyboard meets the search before the map and its credits (z-index does the stacking)
  app.replaceChildren(chrome, mapHost, ...loadingBar.nodes, notices.el, live);

  // Offline and looking at a saved region, the basemap draws from the region's tiles
  const viewCentre = () => {
    const c = ctx.map?.getCenter().wrap();
    return c ? { lat: c.lat, lon: c.lng } : { lat: store.get().lat, lon: store.get().lon };
  };
  const basemapRegion = () => {
    // One failed request is not enough: a pinned basemap can leave blanks outside its region
    if (!connectivity.confirmedOffline) return null;
    const { lat, lon } = viewCentre();
    return regions.regionAt(lat, lon)?.basemap ?? null;
  };
  // What the basemap on screen was last built with
  let loadedRegion = JSON.stringify(null);
  setBasemapRegionProvider(() => {
    const region = basemapRegion();
    loadedRegion = JSON.stringify(region);
    return region;
  });

  // Point panel and tools work without the map
  const favourites = new Favourites();
  const nameNear = (lat: number, lon: number) => nearName(lat, lon, [...(home.get() ? [home.get()!] : []), ...favourites.list()]);
  const panel = new PointPanel(ctx, nameNear, {
    is: (lat, lon) => home.is(lat, lon) || favourites.has(lat, lon),
    subscribe: (f) => {
      const stops = [home.subscribe(f), favourites.subscribe(f)];
      return () => stops.forEach((stop) => stop());
    }
  });
  panel.headerActions.append(createHomeToggle(ctx, home, nameNear), createFavouriteToggle(ctx, favourites, nameNear));
  let stopTool: (() => void) | null = null;
  const toolHost = h('div.tool-host');
  // Phones: the tool panel is a bottom sheet. Its handle lives on this wrapper, outside toolHost,
  // which the tools clear and rebuild and which the observer below watches for being empty.
  const toolSheet = h('div.tool-sheet', null, toolHost);
  const toolSheetSnap = attachSheet(toolSheet, 'peek');
  toolSheet.append(h('button.btn.btn--icon.tool-sheet__close', { type: 'button', 'aria-label': L('Fermer l’outil', 'Close the tool'), onclick: () => stopTool?.() }, icon(ICONS.close)));
  // A tool can end from its own panel: when its panel is gone, release the toolbar buttons
  new MutationObserver(() => {
    toolSheet.toggleAttribute('data-open', toolHost.childElementCount > 0);
    if (toolHost.childElementCount > 0) homeCard.close();
    if (toolHost.childElementCount === 0 && !ctx.activeTool) {
      stopTool = null;
      const pressed = document.querySelectorAll<HTMLElement>('.toolbar [data-tool][aria-pressed="true"]');
      pressed.forEach((b) => b.setAttribute('aria-pressed', 'false'));
      // « Terminer » went away with its panel: the keyboard goes back to the button of the tool
      if (pressed[0] && (!document.activeElement || document.activeElement === document.body)) focusToolButton(pressed[0]);
    }
  }).observe(toolHost, { childList: true });

  const root = document.documentElement;
  const underWay = () => Boolean(root.dataset.navigating || root.dataset.race) || root.dataset.cockpit === 'on';
  const screenTaken = () => ctx.activeTool !== null || underWay();
  const homeCard = new HomeCard(ctx, {
    home,
    favourites,
    busy: screenTaken,
    onDismiss: () => cardOff(true),
    onToggle: (open) => chrome.classList.toggle('has-home-card', open),
    openPlace: (spot, tab, time) => {
      flyTo(ctx, spot.lon, spot.lat, HOME_ZOOM);
      store.update({ time, point: { lat: spot.lat, lon: spot.lon, tab, name: spot.name, region: spot.region } });
      // Keyboard users land on the forecast: the panel renders after the store update
      setTimeout(() => document.querySelector<HTMLElement>('.point-panel__title')?.focus({ preventScroll: true }), 0);
    }
  });
  // Navigation, race and cockpit take the screen
  new MutationObserver(() => {
    if (!underWay()) return;
    homeCard.close();
    homeQuestion.close(false);
  }).observe(root, { attributes: true, attributeFilter: ['data-navigating', 'data-race', 'data-cockpit'] });
  /** The home port in the part of the map that the card leaves free. */
  const centreOnHome = (animate: boolean) => {
    const place = home.get();
    const map = ctx.map;
    if (!place || !map) return;
    const card = homeCard.el.getBoundingClientRect();
    const host = mapHost.getBoundingClientRect();
    const wide = card.width < host.width * 0.8;
    const top = topLeft.getBoundingClientRect().bottom;
    const offset: [number, number] = !homeCard.isOpen() ? [0, 0] : wide ? [(card.right + host.right) / 2 - (host.left + host.width / 2), 0] : [0, (top + card.top) / 2 - (host.top + host.height / 2)];
    map.easeTo({ center: [place.lon, place.lat], zoom: HOME_ZOOM, offset, duration: animate && !settings.reducedMotion() ? 600 : 0 });
  };
  /** Back to the home port: whatever is open goes, the card answers. */
  const goHome = () => {
    stopTool?.();
    cardOff(false);
    store.update({ point: null, time: null });
    // After the panel has gone: the card is measured in its place
    setTimeout(() => {
      homeCard.open();
      centreOnHome(true);
    }, 0);
  };
  const homeQuestion = new HomeQuestion(ctx, { home, storage, nameNear, onChosen: goHome, busy: screenTaken });
  const settingsDialog = createSettingsDialog(ctx, { home, ask: () => (homeCard.close(), store.update({ point: null }), setTimeout(() => homeQuestion.open(), 0)) });
  const aboutDialog = createAboutDialog();
  const helpDialog = createHelpDialog(() => aboutDialog.showModal());
  const helpButton = () => h('button.btn.btn--icon.surface', { type: 'button', 'aria-label': L('Aide', 'Help'), title: L('Aide', 'Help'), onclick: () => helpDialog.showModal() }, icon(ICONS.help));
  const favMenu = createFavouritesMenu(ctx, favourites);
  // What browser Back closes, from the top one down (see ui/back-guard.ts)
  const closables: Closable[] = [
    { isOpen: () => Boolean(document.querySelector('dialog[open]')), close: () => document.querySelector<HTMLDialogElement>('dialog[open]')?.close() },
    { isOpen: () => ctx.activeTool !== null, close: () => ctx.toolBack?.() || stopTool?.() },
    { isOpen: () => Boolean(store.get().point), close: () => store.update({ point: null }) }
  ];
  const homeEntry = h('button.btn.btn--quiet.favs__home', { type: 'button', onclick: () => (closeFavourites(), goHome()) }, icon(ICONS.home), h('span'));
  const syncHomeEntry = () => {
    homeEntry.hidden = !home.get();
    homeEntry.lastElementChild!.textContent = L(`Mon port : ${home.get()?.name}`, `My port: ${home.get()?.name}`);
  };
  home.subscribe(syncHomeEntry);
  syncHomeEntry();
  const favPopover = h('div.popover.surface', { hidden: true, id: 'favourites-menu' }, homeEntry, favMenu);
  const closeFavourites = () => {
    favPopover.hidden = true;
    favButton.setAttribute('aria-expanded', 'false');
  };

  // Built with the map part; asked for earlier, it opens as soon as it can
  let offlineDialog: { el: HTMLElement; open: () => void } | null = null;
  let offlineAsked = false;
  const openOffline = () => {
    if (offlineDialog) offlineDialog.open();
    else offlineAsked = true;
  };
  const offlineBadge = createOfflineBadge({ connectivity, regions, centre: viewCentre, onOpen: openOffline, announce: ctx.announce });
  store.on(['lat', 'lon'], offlineBadge.refresh);
  const offlineButton = () =>
    h('button.btn.btn--icon.surface', { type: 'button', 'aria-label': L('Zones hors ligne', 'Offline areas'), title: L('Zones hors ligne', 'Offline areas'), onclick: openOffline }, icon(ICONS.offline));

  /** The toolbar button of a tool, or the « Plus » or « Outils » it is folded under. */
  const focusToolButton = (b: HTMLElement) => [b, ...document.querySelectorAll<HTMLElement>('.toolbar__more-btn, .tools-btn')].find((x) => x.offsetParent)?.focus({ preventScroll: true });
  const toolButton = (name: 'measure' | 'route', label: string, ic: keyof typeof ICONS, start: (ctx: AppContext, host: HTMLElement) => () => void) => {
    const b = h('button.btn.btn--icon.surface', {
      type: 'button',
      'aria-label': label,
      title: label,
      'aria-pressed': 'false',
      dataset: { tool: name },
      onclick: () => {
        const was = ctx.activeTool;
        stopTool?.();
        stopTool = null;
        if (was === name) return;
        store.update({ point: null });
        const stop = start(ctx, toolHost);
        toolSheetSnap.setSnap('peek');
        stopTool = () => {
          // Closed from inside its panel (Escape): the focus must not fall on the page
          const inTool = toolSheet.contains(document.activeElement);
          stop();
          b.setAttribute('aria-pressed', 'false');
          if (inTool) focusToolButton(b);
        };
        b.setAttribute('aria-pressed', 'true');
        // The panel is far from its button in the tab order: start reading it from its title
        toolHost.querySelector<HTMLElement>('.tool__title')?.focus({ preventScroll: true });
      }
    }, icon(ICONS[ic]));
    return b;
  };

  const share = async () => {
    const url = location.href;
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: 'Kornog', url });
      else {
        await navigator.clipboard.writeText(url);
        notices.show({ id: 'share', kind: 'info', text: L('Lien de cette vue copié.', 'Link to this view copied.') });
      }
    } catch (e) {
      // Closing the share sheet is not an error; a refusal is
      if ((e as { name?: string })?.name !== 'AbortError') notices.show({ id: 'share', kind: 'warning', text: L('Le lien n’a pas pu être copié : copiez l’adresse de la page, elle contient cette vue.', 'The link could not be copied: copy the address of the page, it contains this view.') });
    }
  };

  const favButton = h('button.btn.btn--icon.surface', {
    type: 'button',
    'aria-label': L('Favoris', 'Favourites'),
    title: L('Favoris', 'Favourites'),
    'aria-expanded': 'false',
    'aria-controls': 'favourites-menu',
    onclick: () => {
      favPopover.hidden = !favPopover.hidden;
      favButton.setAttribute('aria-expanded', String(!favPopover.hidden));
      // Phones: the list opens at the top of the sheet, under its title and its cross
      if (!favPopover.hidden) favPopover.closest('.sheet')?.scrollTo?.({ top: 0 });
    }
  }, icon(ICONS.star));

  const search = createSearch(ctx);
  const brand = h(
    'a.brand',
    {
      href: './',
      'aria-label': L('Kornog, revenir à l’accueil', 'Kornog, back to the start'),
      onclick: (e: MouseEvent) => {
        // With a home port the start is its card; without one, the page as it opens
        if (!home.get() || e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        goHome();
      }
    },
    brandMarkElement(),
    h('span.brand__name', null, 'Kornog')
  );

  const topLeft = h('div.top-left', null, brand, offlineBadge.el, search);
  const startNote = new StartNote();

  // Phones: the forecast is a bottom sheet with three snap points, from the start: added with the
  // map, it would undo the height chosen meanwhile
  const panelSheet = attachSheet(panel.el, 'half');
  // Back to half height when the panel opens or the place changes, not on a tab switch
  const placeKey = () => {
    const p = store.get().point;
    return p ? `${p.lat},${p.lon}` : null;
  };
  let sheetPlace = placeKey();
  store.on(['point'], () => {
    const place = placeKey();
    if (place && place !== sheetPlace) panelSheet.setSnap('half');
    sheetPlace = place;
  });

  // The search and the forecast of a place work at once, before the map is there
  chrome.append(topLeft, homeQuestion.el, homeCard.el, startNote.el, panel.el, settingsDialog, helpDialog, aboutDialog);

  if (opening.home && !cardIsOff()) homeCard.open();
  // A comparison was sent to be looked at, and its models are where the question stands
  else if (!store.get().split) homeQuestion.askOnce();

  // Before the map too: Back closes the place, and the address keeps it for a reload
  const back = new BackGuard(window, closables, () => `${location.pathname}?${encodeState(store.get())}`);
  back.watch(document.body);
  document.addEventListener('click', () => setTimeout(() => back.check()));
  store.on(['point'], () => back.check());
  /** Leaving the page ends the anchor watch or the navigation: never on one stray press. */
  const keepWatchOnBack = (live: { anchored: boolean; subscribe: (l: () => void) => unknown }, navigating: () => boolean) => {
    const busy = () => live.anchored || navigating();
    closables.push(
      holdWhile(busy, () => {
        notices.show({ id: 'leave', kind: 'warning', timeout: LEAVE_MS, text: live.anchored ? L('Le mouillage est surveillé. Quitter Kornog arrête l’alarme : appuyez encore sur Retour pour quitter.', 'The anchor watch is on. Leaving Kornog stops the alarm: press Back again to leave.') : L('La navigation est en cours. Appuyez encore sur Retour pour quitter Kornog.', 'Navigation is running. Press Back again to leave Kornog.') });
        setTimeout(() => back.check(), LEAVE_MS + 100);
      })
    );
    live.subscribe(() => back.check());
    // Reload, closed tab: the browser asks by itself where it can
    addEventListener('beforeunload', (e) => {
      if (busy()) e.preventDefault();
    });
  };

  const writeUrl = bindUrl(() => store.get(), 400);
  store.subscribe(() => writeUrl());
  // A view brought back from the last visit is in the address too, or « Partager » would send the default one
  if (!location.search && encodeState(store.get()) !== encodeState(DEFAULT_STATE)) writeUrl();
  const keepView = debounced(() => saveView(store.get(), storage), 500);
  store.subscribe(() => keepView());
  // A phone closes the page without a word
  addEventListener('pagehide', () => keepView.flush());

  const part = await import('./map-part').catch((e: unknown) => {
    console.error(e);
    return null;
  });
  if (!part) {
    startNote.done();
    // Said once, here: a new version online looks the same from this side
    notices.dismiss('sw-update');
    // A reload rather than a second import: browsers may remember that a module failed
    notices.show({ id: 'map-part', kind: 'error', timeout: 0, text: L('La carte n’a pas pu être chargée. La recherche et les prévisions d’un lieu fonctionnent.', 'The map could not be loaded. Search and place forecasts still work.'), actions: [{ label: L('Réessayer', 'Try again'), run: () => location.reload() }] });
    registerServiceWorker(notices);
    return;
  }
  const {
    defaultOmProtocolSettings,
    getProtocolInstance,
    resolveSource,
    omBlockCache,
    ChartOverlays,
    WeatherController,
    boundsOfView,
    firstViews,
    Observations,
    recoverContext,
    createMap,
    webgl2Available,
    bindPointMarker,
    SplitView,
    Downloader,
    createOfflineDialog,
    mountRace,
    Timeline,
    createAnchorLogControls,
    startMeasure,
    Navigator,
    keepRouteAtSea,
    lastNavRoute,
    onNavRoute,
    requestNavigation,
    setNavigator,
    LivePosition,
    createLiveControls,
    startRoute,
    ChartKey,
    Cockpit,
    LayerDrawer,
    Legend,
    ModelPicker,
    attachProbe,
    SeaGapNote,
    CoastGapNote,
    WindObserved
  } = part;

  // Saving a region needs storage for its index and the Cache API for its files
  const blocks = omBlockCache();
  // The part of the first field in view, read while the map is being built
  void firstFile?.then((file) => {
    if (!first || !file || !early.tail(file.url)) return;
    const s = store.get();
    firstViews(blocks).prepare(file.url, first.variable, boundsOfView(s, innerWidth, innerHeight), early.tail(file.url));
  });
  const protocol = { ...defaultOmProtocolSettings, fileReaderConfig: { ...defaultOmProtocolSettings.fileReaderConfig, cache: blocks } };
  const downloader =
    cacheApi && regions.available && blocks instanceof PinnedBlockCache
      ? new Downloader({
          fetch: (u, i) => fetch(u, i),
          caches: cacheApi,
          store: regions,
          warm: (url, variable, signal) => getProtocolInstance(protocol).omFileReader.prefetchVariable(url, variable, null, signal),
          blocks,
          client,
          pin,
          resolveSource: (model, variable, signal) => {
            // Runs rebuilt from a saved region are not a forecast to download
            if (!connectivity.browserOffline) runs.dropOffline();
            return resolveSource(runs, model, variable, signal);
          },
          storage: navigator.storage,
          now: Date.now,
          visibility: document,
          wakeLock: new ScreenWakeLock(navigator.wakeLock, document)
        })
      : null;
  // The route tool keeps a route with it, for a passage without network
  if (downloader) ctx.downloads = downloader;
  offlineDialog = createOfflineDialog({
    downloader,
    store: regions,
    connectivity,
    notices,
    announce: ctx.announce,
    area: () => {
      const bounds = ctx.map?.getBounds();
      if (!bounds) return null;
      // A map panned around the world reports longitudes past 180 degrees
      const turn = Math.floor((bounds.getWest() + 180) / 360) * 360;
      return [bounds.getWest() - turn, bounds.getSouth(), bounds.getEast() - turn, bounds.getNorth()];
    },
    models: () => store.get().models,
    places: () => ({ waypoints: lastNavRoute().map((p, i) => ({ name: L(`Étape ${i + 1}`, `Waypoint ${i + 1}`), lat: p.lat, lon: p.lon })), favourites: favourites.list() }),
    refreshRuns: async (domains) => {
      for (const d of domains) runs.retry(d);
      await Promise.all(domains.map((d) => runs.resolve(d)));
      await runs.poll(domains);
      runs.acceptPending(domains);
    },
    freeBytes: async () => {
      const { quota, usage } = (await navigator.storage?.estimate?.()) ?? {};
      return quota === undefined || usage === undefined ? undefined : Math.max(0, quota - usage);
    },
    persisted: async () => (await navigator.storage?.persisted?.()) ?? false,
    standalone: () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
  });
  chrome.append(offlineDialog.el);
  if (offlineAsked) offlineDialog.open();

  /** Set while our plain style stands in for the basemap (see openBasemap). */
  let basemapLate: Promise<void> | null = null;
  const noMap = !webgl2Available();
  if (noMap) {
    document.documentElement.dataset.nomap = '';
    mapHost.hidden = true;
    chrome.hidden = true;
  } else {
    try {
      const opened = await createMap(mapHost, store, settings.dark());
      ctx.map = opened.map;
      basemapLate = opened.late;
    } catch (e) {
      console.error(e);
      notices.show({ id: 'basemap', kind: 'error', text: L('Le fond de carte n’a pas pu être chargé. Vérifiez la connexion puis rechargez la page.', 'The base map could not be loaded. Check the connection, then reload the page.'), actions: [{ label: L('Recharger', 'Reload'), run: () => location.reload() }] });
    }
  }

  if (ctx.map) {
    const map = ctx.map;
    const controller = new WeatherController(ctx, map, WEATHER_ANCHOR);
    const observations = new Observations(ctx, WEATHER_ANCHOR);
    const chart = new ChartOverlays(ctx, map);
    const chartKey = new ChartKey(ctx, chart);
    if (opening.centred && homeCard.isOpen()) centreOnHome(false);
    const timeline = new Timeline(ctx, controller);
    // Phones: with a place open the timeline stays in sight, with the wind of that place
    const placeHour = new PlaceHour(ctx, () => compactMq.matches);
    timeline.onTime = (t) => placeHour.setTime(t);
    timeline.el.querySelector('.timeline__readout')!.append(placeHour.el);
    const legend = new Legend(ctx, controller);
    const drawer = new LayerDrawer(ctx);
    const picker = new ModelPicker(ctx, controller);
    const split = new SplitView(ctx, mapHost, controller);
    mapHost.append(split.el);
    attachProbe(ctx, controller, mapHost, (lat, lon) => chart.depthAt(lat, lon));
    bindPointMarker(ctx, map, panel.el, mapHost);
    new WindObserved(ctx, map);

    const dimForObs = (o: string) => controller.setBackdrop(o === 'radar' || o === 'satellite');
    dimForObs(store.get().obs);
    store.on(['obs'], (s) => dimForObs(s.obs));

    startNote.say(L('Chargement de la météo…', 'Loading the weather…'));
    const stillShown = new StillShownNote();
    startNote.el.after(stillShown.el);
    const offlineNotice = createOfflineNotice(notices, connectivity);
    controller.subscribe((s) => {
      offlineNotice(s);
      stillShown.update(s);
      if (s.kind !== 'loading' && s.kind !== 'resolving') startNote.done();
      if (s.kind === 'error') notices.show({ id: 'layer-error', kind: 'error', text: s.reason ?? L('Erreur de chargement.', 'Loading error.'), actions: [{ label: L('Réessayer', 'Try again'), run: () => controller.retry() }] });
      else notices.dismiss('layer-error');
      if (s.clamped) notices.show({ id: 'clamped', kind: 'info', text: L(`L’heure demandée dépasse la prévision de ${s.model.short} : la plus proche est affichée.`, `The time you asked for is past the end of the ${s.model.short} forecast: the nearest one is shown.`) });
    });

    // Two models on the map: beside the layers, and in the choice of the model
    const compareModels = () => store.update({ split: store.get().split ? null : { model: SplitView.defaultModel(ctx), time: null } });
    drawer.offerCompare(compareModels);
    picker.offerCompare(compareModels);

    const live = new LivePosition(ctx, map);
    chart.boat = () => live.state.fix;
    const liveControls = createLiveControls(ctx, live);
    liveControls.readout.append(createAnchorLogControls(ctx, live, map));
    const cockpit = new Cockpit(ctx, live, [chrome, mapHost]);
    app.append(cockpit.el);
    offerChartAtSea(ctx, live);
    const nav = new Navigator(ctx, live);
    setNavigator(nav);
    app.append(nav.el);
    cockpit.instead = () => nav.toggleLarge();
    keepRouteAtSea(ctx, nav);
    const race = mountRace(ctx, live, map);
    keepWatchOnBack(live, () => nav.active);
    // « Naviguer » is in the route tool; here it only shows once there is a route to follow
    const navButton = h('button.btn.btn--icon.surface', {
      type: 'button',
      'aria-label': L('Naviguer : démarrer la navigation', 'Navigate: start navigation'),
      title: L('Démarrer la navigation', 'Start navigation'),
      'data-testid': 'nav-start',
      onclick: () => requestNavigation(lastNavRoute())
    }, icon(ICONS.navigate));
    const syncNavButton = () => {
      const gone = nav.active || lastNavRoute().length < 2;
      // Pressed, it goes away: the focus moves to the panel it opened
      if (gone && document.activeElement === navButton) nav.el.querySelector<HTMLElement>('[data-testid="nav-collapse"]')?.focus({ preventScroll: true });
      navButton.hidden = gone;
      // One screen of large figures at a time
      if (nav.active) cockpit.setOpen(false);
    };
    onNavRoute(syncNavButton);
    syncNavButton();
    new MutationObserver(syncNavButton).observe(document.documentElement, { attributes: true, attributeFilter: ['data-navigating'] });

    // Point panel shortcuts: route to this place, or from it. The route tool opens in boat mode
    // with the points handed over (see tools/waypoint-ops.ts).
    const routeFromPlace = (kind: 'to' | 'from') => {
      const p = store.get().point;
      if (!p) return;
      const fix = live.state.fix;
      const { points, startFirst } = placeRoutePoints(kind, { lat: p.lat, lon: p.lon, ...(p.name ? { name: p.name } : {}) }, { gps: live.state.status === 'active' && fix ? { lat: fix.lat, lon: fix.lon, name: MY_POSITION, here: true } : null, last: null });
      // Saturday was looked at: Saturday is when the route leaves
      const { time } = store.get();
      toRouteHandoff('route', points, time ? new Date(time).getTime() : null);
      setStartFirst(startFirst);
      // The route toolbar button starts the tool (and closes this panel); a running route restarts with these points
      toolbar.querySelector<HTMLButtonElement>('[data-tool="route"]')?.click();
      if (ctx.activeTool !== 'route') toolbar.querySelector<HTMLButtonElement>('[data-tool="route"]')?.click();
    };
    panel.routeActions.append(
      h('button.btn.btn--primary.point-panel__route-btn', { type: 'button', 'data-action': 'route-to', 'aria-label': GO_THERE_NAME, onclick: () => routeFromPlace('to') }, icon(ICONS.route), GO_THERE),
      h('button.btn.point-panel__route-btn', { type: 'button', 'data-action': 'route-from', onclick: () => routeFromPlace('from') }, icon(ICONS.route), L('Partir d’ici', 'Leave from here'))
    );
    const [positionButton, anchorButton] = [...liveControls.button.children] as HTMLElement[];
    // Both need the map in sight, and the anchor panel grows from the bottom bar
    for (const b of [positionButton, anchorButton]) b.addEventListener('click', () => homeCard.close());
    // The tools used less often: a menu on desktop, more tiles in the « Outils » sheet of phones
    const moreButton = worded(h('button.btn.btn--icon.surface.toolbar__more-btn', { type: 'button', 'aria-label': L('Plus d’outils', 'More tools'), 'aria-expanded': 'false', 'aria-controls': 'more-tools', onclick: () => setMore(!moreMenu.classList.contains('is-open')) }, icon(ICONS.more)), L('Plus', 'More'));
    const moreMenu = h('div.toolbar__more', { id: 'more-tools', role: 'group', 'aria-label': L('Plus d’outils', 'More tools') });
    const setMore = (open: boolean) => {
      moreMenu.classList.toggle('is-open', open);
      moreButton.setAttribute('aria-expanded', String(open));
    };
    // Before the tool itself runs: a dialog gives the focus back to what had it, which must still be in sight
    moreMenu.addEventListener(
      'click',
      () => {
        if (!moreMenu.classList.contains('is-open')) return;
        moreButton.focus({ preventScroll: true });
        setMore(false);
      },
      { capture: true }
    );
    moreMenu.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !moreMenu.classList.contains('is-open')) return;
      e.stopPropagation();
      setMore(false);
      moreButton.focus();
    });
    moreButton.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !moreMenu.classList.contains('is-open')) return;
      e.stopPropagation();
      setMore(false);
    });
    document.addEventListener('click', (e) => {
      if (!moreMenu.contains(e.target as Node) && !moreButton.contains(e.target as Node)) setMore(false);
    });
    const toolbar = h('div.toolbar', { role: 'toolbar', 'aria-label': L('Outils', 'Tools') },
      worded(favButton, L('Favoris', 'Favourites')),
      worded(positionButton, L('Ma position', 'My position')),
      worded(toolButton('route', L('Itinéraire', 'Route'), 'route', startRoute), L('Itinéraire', 'Route')),
      worded(navButton, L('Naviguer', 'Navigate')),
      worded(anchorButton, L('Mouillage', 'Anchor')),
      worded(race.button, L('Régate', 'Race')),
      moreButton,
      moreMenu
    );
    // Phones: the first of these is one more tile, the others are lines under « Plus » (mobile.css)
    moreMenu.append(
      offlineButton(),
      h('p.toolbar__more-title', { 'aria-hidden': 'true' }, L('Plus', 'More')),
      cockpit.button,
      toolButton('measure', L('Mesurer une distance', 'Measure a distance'), 'ruler', startMeasure),
      h('button.btn.btn--icon.surface', { type: 'button', 'aria-label': L('Partager cette vue', 'Share this view'), title: L('Partager cette vue', 'Share this view'), onclick: share }, icon(ICONS.share)),
      h('button.btn.btn--icon.surface', { type: 'button', 'aria-label': L('Réglages', 'Settings'), title: L('Réglages', 'Settings'), onclick: () => settingsDialog.showModal() }, icon(ICONS.settings)),
      helpButton()
    );
    // Phones: the toolbar folds into one "Outils" bottom sheet, with the same words
    moreMenu.querySelectorAll<HTMLElement>('button').forEach((b) => (b.dataset.label = b.getAttribute('aria-label') ?? ''));
    const toolsTop = h('div.top-right');
    const toolsClose = h('button.btn.btn--icon.tools-sheet__close', { type: 'button', 'aria-label': L('Fermer les outils', 'Close the tools'), onclick: () => setToolsOpen(false, true) }, icon(ICONS.close));
    const toolsSheet = attachSheet(toolsTop, 'half');
    const toolsButton = h('button.btn.tools-btn', { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'tools-sheet', onclick: () => setToolsOpen(!toolsTop.classList.contains('is-open')) }, icon(ICONS.tools), L('Outils', 'Tools'));
    toolsTop.id = 'tools-sheet';
    const setToolsOpen = (open: boolean, restoreFocus = false) => {
      toolsTop.classList.toggle('is-open', open);
      toolsButton.setAttribute('aria-expanded', String(open));
      if (open) {
        drawer.setOpen(false);
        toolsSheet.setSnap('half');
        toolsClose.focus();
      } else if (restoreFocus) toolsButton.focus();
    };
    closables.splice(
      1,
      0,
      { isOpen: () => cockpit.isOpen(), close: () => cockpit.setOpen(false) },
      { isOpen: () => toolsTop.classList.contains('is-open'), close: () => setToolsOpen(false, true) },
      { isOpen: () => drawer.isOpen(), close: () => drawer.setOpen(false, true) }
    );
    // Picking a tool, settings or About closes the sheet so the map is free again
    toolbar.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (b && b !== favButton && compactMq.matches) setToolsOpen(false);
    });
    mapHost.addEventListener('pointerdown', () => setToolsOpen(false));
    toolsTop.addEventListener('keydown', (e) => e.key === 'Escape' && setToolsOpen(false, true));
    store.on(['point'], (s) => {
      if (s.point) setToolsOpen(false);
    });
    // Details toggle: the model chip and the legend stay out of the way until asked for
    const detailsButton = h('button.btn.btn--icon.details-btn', { type: 'button', 'aria-label': L('Modèle et légende', 'Model and legend'), 'aria-expanded': 'false', onclick: () => {
      const open = bottom.classList.toggle('is-expanded');
      detailsButton.setAttribute('aria-expanded', String(open));
    } }, icon(ICONS.chevron));
    const bottom = h('div.bottom', null, h('div.bottom__actions', null, drawer.mobileButton, toolsButton, detailsButton), liveControls.readout, observations.el, picker.note, new SeaGapNote(ctx, controller).el, new CoastGapNote(ctx, chart).el, h('div.bottom__row', null, timeline.el, picker.chip, legend.el, chartKey.el));
    new ResizeObserver(() => document.documentElement.style.setProperty('--bottom-h', `${bottom.offsetHeight}px`)).observe(bottom);
    // Phones: the layer drawer is a bottom sheet too
    attachSheet(drawer.drawer, 'half');
    // With the point panel open the toolbar slides left of it (wide screens, see shell.css). Where it
    // would sit under the panel instead (bottom sheet, or a panel too wide to leave room), it is made
    // inert so Tab and screen readers never land on a button nobody can see.
    const coveredByPanel = matchMedia('(max-width: 1099px)');
    const syncToolbar = () => {
      const open = Boolean(store.get().point);
      chrome.classList.toggle('has-point-panel', open);
      toolbar.inert = open && coveredByPanel.matches && !compactMq.matches;
    };
    store.on(['point'], syncToolbar);
    coveredByPanel.addEventListener('change', syncToolbar);
    syncToolbar();

    toolsTop.append(h('div.tools-sheet__head', null, h('h2.tools-sheet__title', null, L('Outils', 'Tools')), toolsClose), toolbar, favPopover);
    // The panel stays where it is: moving it would drop the focus of someone already reading it
    panel.el.before(toolsTop, drawer.rail, drawer.drawer, bottom, toolSheet);
    chrome.append(picker.dialog);
    // A reload or a shared link brings its route back
    if (store.get().route) toolbar.querySelector<HTMLButtonElement>('[data-tool="route"]')?.click();

    // `shown` is the theme of the basemap on screen, `requested` the latest one asked for. Swaps are
    // last-wins: a slow older style never lands over a newer one.
    let shown = settings.dark();
    let requested = shown;
    let swapSeq = 0;
    /** Put back everything the app draws on the basemap, after its style was replaced or restored. */
    const rebuildOverlays = (view?: ReturnType<typeof basemapView>) => {
      controller.rebuild();
      // Seamarks and depth figures went with the old style; the look may have changed meanwhile
      chart.rebuild(view);
      // Observation layers were dropped with the old style: re-add them
      const obs = store.get().obs;
      if (obs !== 'none') {
        store.update({ obs: 'none' });
        queueMicrotask(() => store.update({ obs }));
      }
    };
    recoverContext(
      map,
      () => {
        setPoleFade(map, store.get().projection === 'globe');
        notices.dismiss('map-stopped');
        rebuildOverlays();
      },
      () => notices.show({ id: 'map-stopped', kind: 'error', text: L('La carte s’est arrêtée (mémoire graphique reprise par le téléphone).', 'The map stopped (the phone took back its graphics memory).'), actions: [{ label: L('Recharger', 'Reload'), run: () => location.reload() }] })
    );
    const swapTheme = async (target: boolean) => {
      const mine = ++swapSeq;
      let failed = false;
      ctx.loading.begin('basemap');
      try {
        const view = basemapView(store.get());
        // The plain style has nothing to keep: another plain one may take its place
        const { style, late } = basemapLate ? await openBasemap(target, view) : { style: await loadBasemap(target, view), late: null };
        if (mine !== swapSeq) return;
        // Listen before setStyle so a fast style load cannot be missed
        const loaded = new Promise<void>((resolve) => map.once('style.load', () => resolve()));
        map.setStyle(style, { diff: false });
        await loaded;
        if (mine !== swapSeq) return;
        shown = target;
        basemapLate = late;
        takeBasemapWhenItComes();
        setPoleFade(map, store.get().projection === 'globe');
        notices.dismiss('basemap-swap');
        rebuildOverlays(view);
      } catch (e) {
        if (mine !== swapSeq) return;
        console.warn('[kornog] basemap swap failed', e);
        requested = shown;
        notices.show({ id: 'basemap-swap', kind: 'warning', text: L('Le fond de carte n’a pas pu être changé : l’ancien reste affiché.', 'The base map could not be changed: the old one stays on screen.') });
        failed = true;
      } finally {
        // Superseded swaps end their key here too
        if (failed) ctx.loading.fail('basemap');
        else ctx.loading.end('basemap');
      }
    };
    const takeBasemapWhenItComes = () => {
      const awaited = basemapLate;
      void awaited?.then(() => void (awaited === basemapLate && swapTheme(requested)));
    };
    takeBasemapWhenItComes();
    const onTheme = () => {
      applyTheme(settings);
      if (settings.dark() === requested) return;
      requested = settings.dark();
      void swapTheme(requested);
    };
    settings.subscribe(onTheme);
    // Pin or unpin the basemap once the connection state has held; without a saved region under
    // the map nothing changes and nothing is reloaded
    const followConnectivity = debounced(() => {
      if (JSON.stringify(basemapRegion()) !== loadedRegion) void swapTheme(requested);
    }, BASEMAP_HOLD_MS);
    connectivity.subscribe(followConnectivity);
    connectivity.onConfirmed(followConnectivity);
    // Offline, a view moved into a saved region takes its tiles. Leaving keeps them: nothing else loads
    store.on(
      ['lat', 'lon'],
      debounced(() => {
        const region = basemapRegion();
        if (region && JSON.stringify(region) !== loadedRegion) void swapTheme(requested);
      }, 1000)
    );
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', onTheme);
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => applyTheme(settings));
  } else {
    startNote.done();
    // No map: the forecast is the main page (see ui/nomap.ts). Nothing below may touch ctx.map.
    document.documentElement.dataset.nomap = '';
    mapHost.hidden = true;
    chrome.hidden = true;
    const live = new LivePosition(ctx, null);
    const liveControls = createLiveControls(ctx, live);
    liveControls.readout.append(createAnchorLogControls(ctx, live, null));
    const page = h('div.nomap');
    const cockpit = new Cockpit(ctx, live, [page]);
    app.append(cockpit.el);
    const race = mountRace(ctx, live, null);
    keepWatchOnBack(live, () => false);
    // "Ma position" has no map to show: the first fix opens that place's forecast instead
    let hadFix = false;
    live.subscribe((st) => {
      if (st.fix && !hadFix) store.update({ point: { lat: st.fix.lat, lon: st.fix.lon, tab: 'forecast', name: L('Ma position', 'My position') } });
      hadFix = Boolean(st.fix);
    });
    const intro = h('section.nomap__home', null, h('h2', null, L('Prévisions pour un lieu', 'Forecast for a place')), h('p.muted', null, L('Cherchez un port, une plage ou une ville, ou touchez « Ma position ». Vos favoris sont dans l’étoile.', 'Search for a port, a beach or a town, or tap “My position”. Your favourites are under the star.')));
    const syncHome = () => {
      intro.hidden = Boolean(store.get().point) || homeCard.isOpen();
      page.classList.toggle('has-point', Boolean(store.get().point));
    };
    store.on(['point'], () => {
      syncHome();
      if (store.get().point) page.scrollTo({ top: 0 });
    });
    new MutationObserver(syncHome).observe(homeCard.el, { attributes: true, attributeFilter: ['hidden'] });
    syncHome();
    const bar = h('div.nomap__bar', null, brand, offlineBadge.el, search);
    const tools = h(
      'div.nomap__tools',
      { role: 'toolbar', 'aria-label': L('Outils', 'Tools') },
      favButton,
      liveControls.button,
      cockpit.button,
      race.button,
      offlineButton(),
      h('button.btn.btn--icon.surface', { type: 'button', 'aria-label': L('Partager cette vue', 'Share this view'), title: L('Partager cette vue', 'Share this view'), onclick: share }, icon(ICONS.share)),
      h('button.btn.btn--icon.surface', { type: 'button', 'aria-label': L('Réglages', 'Settings'), title: L('Réglages', 'Settings'), onclick: () => settingsDialog.showModal() }, icon(ICONS.settings)),
      helpButton()
    );
    tools.querySelectorAll<HTMLElement>('button').forEach((b) => (b.dataset.label = b.getAttribute('aria-label') ?? ''));
    page.append(bar, createNoMapBanner(), h('div.nomap__toolwrap', null, tools, favPopover), liveControls.readout, homeQuestion.el, homeCard.el, intro, panel.el, settingsDialog, helpDialog, aboutDialog, offlineDialog.el);
    app.append(page);
  }

  // Global keys
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    const typing = t.closest('input, textarea, select, [contenteditable]');
    if (e.key === '/' && !typing) {
      e.preventDefault();
      (search.querySelector('input') as HTMLInputElement | null)?.focus();
    }
    if (e.key === 'Escape' && !t.closest('dialog')) {
      if (ctx.activeTool) stopTool?.();
      else if (!favPopover.hidden) {
        closeFavourites();
        favButton.focus();
      } else if (store.get().point && !typing && !t.closest('.point-panel')) {
        // Escape from the map closes the forecast too (from inside the panel it closes itself)
        store.update({ point: null });
      }
    }
  });
  document.addEventListener('click', (e) => {
    // The path of the click, not its target: a button of the list may be gone by now
    const path = e.composedPath();
    if (!favPopover.hidden && !path.includes(favPopover) && !path.includes(favButton)) {
      closeFavourites();
    }
  });

  // Charts and the two workers of the route come only when they are used: with a saved region, have
  // the service worker hold them even if nothing asked for them while there was a network
  let versionAsked = false;
  const keepChartCode = () => {
    if (!regions.list().length || isOffline(connectivity)) return;
    void loadUPlot().catch(() => {});
    // The list of regions changes at each step of a download: asked once
    if (versionAsked || !navigator.serviceWorker?.controller) return;
    versionAsked = true;
    void holdPublishedVersion().then((answered) => (versionAsked = answered));
  };
  regions.subscribe(keepChartCode);
  void navigator.serviceWorker?.ready.then(keepChartCode);

  registerServiceWorker(notices);
}

void boot();
