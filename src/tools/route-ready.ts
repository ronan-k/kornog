/**
 * « Partir sans réseau »: one line between « Démarrer » and the plan that says what of this route is
 * on the device, what is missing, how old and how heavy it is, and one tap that completes it. The
 * route is kept as an offline region (see offline/route-pack.ts), listed with the others.
 */
import { L, LOCALE } from '../i18n';
import type { PointClient } from '../data/point-client';
import type { Connectivity } from '../offline/connectivity';
import { OFFLINE_REASONS, type Downloader, type RefusalReason, type StopReason } from '../offline/downloader';
import { regionBytes, type RegionManifest } from '../offline/regions';
import { KEPT_ROUTES, routeKey, type Answer } from '../offline/route-pack';
import type { RegionStore } from '../offline/store';
import { clear, h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { isOffline } from '../ui/offline-badge';
import { formatMo } from '../ui/offline-dialog';
import type { LatLon } from './geo';

const HOUR = 3_600_000;
/** The models give a new run every six hours: past that, a newer forecast is there to be had. */
const OLD_MS = 6 * HOUR;
/** The downloader takes an answer this recent as it is. */
const FRESH_MS = 30 * 60_000;

const dated = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const listed = new Intl.ListFormat(LOCALE, { type: 'conjunction' });

export interface ReadyPlan {
  name: string;
  /** The track really followed. */
  track: LatLon[];
  /** The forecast requests the plan was made from. */
  answers: Answer[];
  fetchedAt: number;
  /** Made from kept answers. */
  stale: boolean;
}

export interface ReadyDeps {
  downloads: Pick<Downloader, 'planRoute' | 'start' | 'cancel' | 'pruneRoutes' | 'subscribe'>;
  store: Pick<RegionStore, 'get' | 'subscribe'>;
  connectivity: Pick<Connectivity, 'state' | 'browserOffline' | 'subscribe'>;
  announce: (text: string) => void;
  /** Routes that must stay on the device: the one being sailed. */
  inUse: () => string[];
  /** Whether the marks of the whole route were surveyed. */
  marksKnown: (track: LatLon[]) => boolean;
  /** A newer forecast than that of the plan has been kept: the plan is to be made again. */
  onRenewed: () => void;
  now?: () => number;
}

export interface RouteReady {
  root: HTMLElement;
  show: (plan: ReadyPlan | null) => void;
  dispose: () => void;
}

/** A client that notes what it is asked: the plan made with it can then be kept with its answers. */
export function noting(client: PointClient, asked: Answer[]): PointClient {
  const get: PointClient['get'] = (url, options) => {
    if (!asked.some((a) => a.url === url)) asked.push({ url, cost: options.cost });
    return client.get(url, options);
  };
  return Object.assign(Object.create(client) as PointClient, { get });
}

/** « il y a 9 h », « il y a 3 jours »; nothing under an hour. */
function agoText(ms: number): string {
  const hours = Math.floor(ms / HOUR);
  if (hours < 1) return '';
  if (hours < 48) return L(`il y a ${hours}\u00a0h`, `${hours}\u00a0h ago`);
  const days = Math.floor(hours / 24);
  return L(`il y a ${days}\u00a0jours`, `${days} days ago`);
}

const isForecast = (url: string) => url.includes('open-meteo.com/');
const isMark = (url: string) => url.includes('/seamarks/');

/** What is not on the device for this plan. */
function gaps(plan: ReadyPlan, kept: RegionManifest | null): string[] {
  if (!kept) return [L('la carte autour de la route', 'the chart around the route'), L('les balises et dangers', 'the marks and dangers')];
  const { basemap } = kept.progress;
  const cut = basemap.total === 0 || (basemap.done < basemap.total && !kept.complete);
  // A plan made from kept answers has them, under the day they were asked
  const other = !plan.stale && plan.answers.some((a) => !kept.route?.answers.some((k) => k.url === a.url));
  return [
    cut || kept.missing.some((u) => !isForecast(u) && !isMark(u)) ? L('une partie de la carte', 'part of the chart') : '',
    kept.missing.some(isMark) ? L('des balises et dangers', 'some marks and dangers') : '',
    other ? L('la prévision de ce départ', 'the forecast for this departure') : !kept.complete || kept.missing.some(isForecast) ? L('la prévision en route', 'the forecast under way') : ''
  ].filter(Boolean);
}

export function createRouteReady(deps: ReadyDeps): RouteReady {
  const { downloads, store, connectivity } = deps;
  const now = deps.now ?? Date.now;
  const mark = h('span.route-ready__icon');
  const head = h('strong');
  const detail = h('span.small.route-ready__detail');
  const button = h('button.btn', { type: 'button', hidden: true, 'data-testid': 'route-keep' });
  const root = h('div.route-ready', { hidden: true, role: 'group', 'aria-label': L('Sans réseau', 'Without network'), 'data-testid': 'route-ready' }, mark, h('p.route-ready__text', { role: 'status' }, head, ' ', detail), button);

  let plan: ReadyPlan | null = null;
  let id = '';
  let size: number | null = null;
  let marks = true;
  let refusal: RefusalReason | null = null;
  let failure: StopReason | RefusalReason | null = null;
  /** What was removed to make room for this route. */
  let made = '';
  /** The download of this line, under way. */
  let working: { id: string; percent: number } | null = null;
  let sizing = 0;

  function put(tone: 'ok' | 'todo' | 'work', title: string, text: string, action: { label: string; run: () => void } | null) {
    root.dataset.tone = tone;
    clear(mark);
    mark.append(icon(tone === 'ok' ? ICONS.check : tone === 'work' ? ICONS.download : ICONS.info));
    // Read aloud: only touched when it changes
    if (head.textContent !== title) head.textContent = title;
    if (detail.textContent !== text) detail.textContent = text;
    button.hidden = !action;
    if (!action) return;
    if (button.textContent !== action.label) button.textContent = action.label;
    button.onclick = action.run;
  }

  /** What this route has on the device, dated. */
  function heldText(p: ReadyPlan, kept: RegionManifest | null, ago: string): string {
    const when = `${dated.format(p.fetchedAt)}${ago ? ` (${ago})` : ''}`;
    if (!kept) return L(`Déjà là\u00a0: prévision du ${when}, marées, plan et fiche.`, `Already here: forecast of ${when}, tides, plan and sheet.`);
    const chart = marks ? L('carte autour de la route, balises et dangers connus', 'chart around the route, known marks and dangers') : L('carte autour de la route (balises et dangers non relevés sur une partie de la route)', 'chart around the route (marks and dangers not surveyed on part of the route)');
    const what = L(`Prévision du ${when}, ${chart}, marées, plan et fiche.`, `Forecast of ${when}, ${chart}, tides, plan and sheet.`);
    const weight = L(`${formatMo(regionBytes(kept))}, gardé le ${dated.format(kept.savedAt)}.`, `${formatMo(regionBytes(kept))}, kept on ${dated.format(kept.savedAt)}.`);
    return `${what} ${weight} ${L('Sans les profondeurs ni le vent dessiné sur la carte.', 'Without the depths or the wind drawn on the map.')}`;
  }

  function render() {
    root.hidden = !plan;
    if (!plan) return;
    if (working) {
      const here = working.id === id;
      const title = here ? L(`Téléchargement\u00a0: ${working.percent}\u00a0%`, `Downloading: ${working.percent}%`) : L('Une autre route est en cours de téléchargement.', 'Another route is being downloaded.');
      return put('work', title, here ? L('Gardez Kornog à l’écran.', 'Keep Kornog on screen.') : '', { label: L('Annuler', 'Cancel'), run: () => downloads.cancel() });
    }
    const stored = store.get(id);
    const kept = stored && !stored.erased ? stored : null;
    const missing = gaps(plan, kept);
    const list = listed.format(missing);
    const age = now() - plan.fetchedAt;
    const ago = agoText(age);
    const held = heldText(plan, missing.length ? null : kept, ago);
    if (isOffline(connectivity)) {
      if (!missing.length) return put('ok', L('Hors ligne\u00a0: cette route est gardée sur l’appareil.', 'Offline: this route is kept on the device.'), held, null);
      return put('todo', L(`Hors ligne. Il manque ${list}.`, `Offline. Missing: ${list}.`), `${L('Il faut du réseau pour compléter.', 'A connection is needed to complete it.')} ${held}`, null);
    }
    const why = failure ?? refusal;
    const said = why && why !== 'cancelled' && why !== 'missing-items' ? `${OFFLINE_REASONS[why]} ` : '';
    if (missing.length) {
      const weight = size ? L(` (environ ${formatMo(size)})`, ` (about ${formatMo(size)})`) : '';
      const label = kept ? L('Compléter', 'Complete') : L(`Tout garder${weight}`, `Keep it all${weight}`);
      return put('todo', L(`Sans réseau, il manquera ${list}.`, `Without network, you will miss ${list}.`), said + held, refusal ? null : { label, run: () => void keep() });
    }
    // Older than the last run of the models, or kept before this plan was made
    const old = age > OLD_MS;
    if (old || plan.fetchedAt > kept!.savedAt + FRESH_MS) {
      const title = old ? L(`Prévision ancienne, reçue ${ago}.`, `Old forecast, received ${ago}.`) : L('La prévision gardée est plus ancienne que ce plan.', 'The forecast kept is older than this plan.');
      return put('todo', title, said + held, { label: L('Actualiser', 'Update'), run: () => void keep() });
    }
    put('ok', L('Prêt à partir sans réseau.', 'Ready to leave without network.'), said + made + held, null);
  }

  /** « Audierne – Le Guilvinec » a été retirée… */
  function removedText(names: string[]): string {
    if (!names.length) return '';
    const list = listed.format(names.map((n) => L(`«\u00a0${n}\u00a0»`, `“${n}”`)));
    const many = names.length > 1;
    return L(`${list} ${many ? 'ont été retirées' : 'a été retirée'} de l’appareil\u00a0: ${KEPT_ROUTES}\u00a0routes sont gardées au plus. `, `${list} ${many ? 'were' : 'was'} removed from the device: at most ${KEPT_ROUTES} routes are kept. `);
  }

  async function keep() {
    if (!plan || working) return;
    const mine = plan;
    failure = null;
    working = { id, percent: 0 };
    render();
    try {
      const r = await downloads.start(await downloads.planRoute(mine));
      failure = r.status === 'complete' ? null : r.status === 'refused' ? r.refusal : r.stopReason;
      if (!failure) made = removedText(await downloads.pruneRoutes(deps.inUse()).catch(() => []));
    } catch {
      failure = 'error';
    }
    working = null;
    deps.announce(failure ? OFFLINE_REASONS[failure] : `${L('Route gardée pour partir sans réseau.', 'Route kept to leave without network.')} ${made}`.trim());
    render();
    if (!failure && plan === mine && now() - mine.fetchedAt >= FRESH_MS) deps.onRenewed();
  }

  const offs = [
    downloads.subscribe((s) => {
      if (!working || s.regionId !== working.id) return;
      const { basemap, points } = s.progress;
      const share = [basemap, points].reduce((n, p) => n + (p.total ? p.done / p.total : 0), 0) / 2;
      // By steps of five: the line is read aloud
      const percent = Math.floor(share * 20) * 5;
      if (percent === working.percent) return;
      working.percent = percent;
      render();
    }),
    store.subscribe(() => {
      if (!working) render();
    }),
    connectivity.subscribe(() => render())
  ];

  return {
    root,
    show(next) {
      // The same plan shown again: its size is known
      if (next && next.track === plan?.track && next.fetchedAt === plan.fetchedAt) return render();
      plan = next && next.track.length > 1 ? next : null;
      size = null;
      refusal = null;
      failure = null;
      const mine = ++sizing;
      if (plan) {
        const key = routeKey(plan.track);
        if (key !== id) made = '';
        id = key;
        marks = deps.marksKnown(plan.track);
        void downloads.planRoute(plan).then(
          (p) => {
            if (mine !== sizing) return;
            size = p.estimate.total;
            refusal = p.refusal;
            render();
          },
          () => {}
        );
      }
      render();
    },
    dispose: () => offs.forEach((off) => off())
  };
}
