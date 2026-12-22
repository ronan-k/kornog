/**
 * « Zones hors ligne »: the form that saves the visible map area, its size estimate, the progress of
 * the download and the list of saved regions. A native <dialog>, like Réglages and À propos; a
 * download goes on when it is closed, and notices then report it.
 */
import { getModel, MODELS, type BBox } from '../data/catalogue';
import {
  OFFLINE_REASONS,
  type Downloader,
  type DownloadPlan,
  type DownloadResult,
  type DownloadState,
  type Part,
  type PlaceSources,
  type RefusalReason
} from '../offline/downloader';
import {
  forecastEnd,
  REGION_LIMITS,
  regionBytes,
  regionState,
  type RegionBBox,
  type RegionLayer,
  type RegionManifest,
  type WindowHours
} from '../offline/regions';
import type { Connectivity } from '../offline/connectivity';
import type { RegionStore } from '../offline/store';
import { markStore } from '../layers/marks/store';
import { clear, h, icon, uid } from './dom';
import { ICONS } from './icons';
import type { Notices } from './notices';
import { isOffline } from './offline-badge';

export type DialogDownloader = Pick<Downloader, 'plan' | 'planUpdate' | 'start' | 'resume' | 'cancel' | 'remove' | 'subscribe'>;

export interface OfflineDialogDeps {
  /** Null where regions cannot be saved: no storage or no Cache API. */
  downloader: DialogDownloader | null;
  store: Pick<RegionStore, 'list' | 'get' | 'subscribe'>;
  connectivity: Pick<Connectivity, 'state' | 'browserOffline' | 'subscribe'>;
  notices: Pick<Notices, 'show' | 'dismiss' | 'has'>;
  announce: (text: string) => void;
  /** The visible map area, or null without a map. */
  area: () => RegionBBox | null;
  /** The models the map is set to. */
  models: () => { atmosphere: string; waves: string };
  places: () => PlaceSources;
  /** Look for newer runs of these domains, so that an update does not download an older one again. */
  refreshRuns: (domains: string[]) => Promise<void>;
  freeBytes: () => Promise<number | undefined>;
  persisted: () => Promise<boolean>;
  /** The app runs from the home screen. */
  standalone: () => boolean;
  now?: () => number;
}

export interface OfflineDialog {
  el: HTMLDialogElement;
  open: () => void;
}

const PROGRESS_NOTICE = 'offline-download';
/** The progress notice is rewritten at these steps only: it is read aloud. */
const NOTICE_STEP = 10;

const PARTS: readonly [Part, string][] = [
  ['basemap', 'Carte'],
  ['weather', 'Météo'],
  ['points', 'Points']
];

const oneDecimal = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const dateTime = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const dayName = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' });
const dataDay = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'UTC' });
const runTime = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });

/** Megabytes, with one decimal under 10. */
export function formatMo(bytes: number): string {
  const mo = bytes / 1_000_000;
  return `${(mo < 10 ? oneDecimal : whole).format(mo)}\u00a0Mo`;
}

const formatFree = (bytes: number): string => (bytes >= 1e9 ? `${oneDecimal.format(bytes / 1e9)}\u00a0Go` : formatMo(bytes));
const modelName = (id: string): string => getModel(id)?.short ?? id;
const zone = (name: string): string => `Zone «\u00a0${name}\u00a0»`;

/** One line per model: a model can read two grids, and the forecast ends with the shorter one. */
function byModel(coverage: DownloadPlan['coverage']): DownloadPlan['coverage'] {
  const lines = new Map<string, DownloadPlan['coverage'][number]>();
  for (const c of coverage) {
    const key = `${c.kind}:${c.modelId}`;
    const held = lines.get(key);
    if (!held || c.end < held.end) lines.set(key, c);
  }
  return [...lines.values()];
}

type Estimate = { status: 'idle' } | { status: 'pending' } | { status: 'ready'; plan: DownloadPlan } | { status: 'failed'; message: string };

interface Active {
  id: string;
  name: string;
  cancelled: boolean;
  state: DownloadState | null;
}

type RowAction = 'resume' | 'update' | 'again' | 'delete';
const ACTION_LABELS: Record<RowAction, string> = { resume: 'Reprendre', update: 'Mettre à jour', again: 'Télécharger à nouveau', delete: 'Supprimer' };

interface Row {
  id: string;
  name: string;
  state: string;
  lines: string[];
  actions: RowAction[];
}

function describe(r: RegionManifest, now: Date, downloading: boolean): Row {
  const state = regionState(r, now);
  const end = forecastEnd(r);
  const lines = [...new Set(r.sources.map((s) => `${modelName(s.modelId)}\u00a0: calcul du ${runTime.format(new Date(s.latest.reference))} UTC`))];
  if (state !== 'erased') {
    lines.push(`${r.complete ? 'Téléchargée le' : 'Commencée le'} ${dateTime.format(r.savedAt)}`);
    if (end !== null) lines.push(`${state === 'expired' ? 'Prévision terminée le' : 'Prévision jusqu’au'} ${dateTime.format(end)}`);
    lines.push(`Taille\u00a0: ${formatMo(regionBytes(r))}`);
    if (r.stopReason && !downloading) lines.push(OFFLINE_REASONS[r.stopReason as keyof typeof OFFLINE_REASONS] ?? r.stopReason);
  }
  const labels = { complete: 'Complète', incomplete: 'Incomplète', expired: 'Périmée', erased: 'Effacée par le navigateur' };
  // A failed update leaves the region complete, with the reason and the sources still to fetch
  const unfinished = state === 'incomplete' || (state !== 'erased' && (r.nextSources !== undefined || r.stopReason !== undefined));
  const actions: RowAction[] = state === 'erased' ? ['again', 'delete'] : unfinished ? ['resume', 'update', 'delete'] : ['update', 'delete'];
  return { id: r.id, name: r.name, state: downloading ? 'Téléchargement en cours' : labels[state], lines, actions: downloading ? ['delete'] : actions };
}

export function createOfflineDialog(deps: OfflineDialogDeps): OfflineDialog {
  const { downloader, store, connectivity, notices, announce } = deps;
  const now = deps.now ?? Date.now;

  const titleId = uid('dlg');
  const body = h('div.dialog__body');
  const dialog: HTMLDialogElement = h(
    'dialog.dialog.offline-dialog',
    { 'aria-labelledby': titleId },
    h('div.dialog__head', null, h('h2', { id: titleId }, 'Zones hors ligne'), h('button.btn.btn--icon', { type: 'button', 'aria-label': 'Fermer', onclick: () => dialog.close() }, icon(ICONS.close))),
    body
  );
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });

  let estimate: Estimate = { status: 'idle' };
  let planSeq = 0;
  let active: Active | null = null;
  let confirming: string | null = null;
  let rendered = '';
  let persisted = false;
  let noticeAt = -1;
  let nameEdited = false;
  /** Duration or layers were chosen by hand: they are then left alone. */
  let chosen = false;
  /** What was taken off the first choice to keep it within the limit. */
  let fitted = '';

  /* The form */

  const nameInput = h('input.input', { type: 'text', maxlength: '60', autocomplete: 'off', oninput: () => (nameEdited = true) });
  const choose = () => {
    chosen = true;
    fitted = '';
    void refreshEstimate();
  };
  const windowName = uid('window');
  const windowRadio = (hours: WindowHours) => {
    const input = h('input.sr-only', { type: 'radio', name: windowName, value: String(hours), checked: hours === 48, onchange: choose });
    return h('label.segmented__opt', null, input, h('span', null, `${hours} h`));
  };
  const windowField = h('fieldset.settings__row', null, h('legend', null, 'Durée de prévision'), h('div.segmented', null, windowRadio(24), windowRadio(48)));
  const modelSelect = h('select.select', {
    onchange: () => {
      // Another model, another size: the first choice is tried again whole
      if (!chosen && fitted) {
        form.querySelector<HTMLInputElement>('input[type="radio"][value="48"]')!.checked = true;
        waves.input.checked = true;
        fitted = '';
      }
      void refreshEstimate();
    }
  });
  const check = (label: string, checked: boolean) => {
    const input = h('input', { type: 'checkbox', checked, onchange: choose });
    return { input, el: h('label.offline-dialog__check', null, input, h('span', null, label)) };
  };
  // Gusts start unticked: several models publish them only on their finest hourly grid (ECMWF:
  // about 117 MB a step), which alone exceeds the weather budget of a region
  const gusts = check('Rafales', false);
  const waves = check('Vagues', true);

  const estimateBox = h('div.offline-dialog__estimate', { role: 'status' });
  const download = h('button.btn.btn--primary', { type: 'button', disabled: true, onclick: () => startDownload() }, icon(ICONS.download), 'Télécharger');
  const hint = h(
    'p.small.offline-dialog__hint',
    { role: 'note' },
    'Sur iPhone, ajoutez d’abord Kornog à l’écran d’accueil et téléchargez depuis l’app installée : une zone enregistrée dans Safari n’y est pas reprise. Sans cela, Safari peut effacer la zone après 7 jours sans visite.'
  );
  const contents = h('p.small.offline-dialog__contents');
  const form = h(
    'section.offline-dialog__section',
    null,
    h('h3', null, 'Nouvelle zone'),
    h('p.small.muted', null, 'La zone enregistrée est celle que montre la carte.'),
    h('label.field', null, 'Nom', nameInput),
    windowField,
    h('label.field', null, 'Modèle météo', modelSelect),
    h('fieldset.settings__row', null, h('legend', null, 'Couches, en plus du vent'), h('div.offline-dialog__checks', null, gusts.el, waves.el)),
    contents,
    estimateBox,
    hint,
    download
  );
  const noMapNote = h('p', null, 'La carte est nécessaire pour choisir une nouvelle zone.');

  /* Progress */

  const progressTitle = h('h3', { tabindex: '-1' });
  const bar = h('progress.offline-dialog__bar', { max: '100', value: '0', 'aria-label': 'Avancement du téléchargement', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' });
  const counters = new Map(PARTS.map(([part]) => [part, h('dd', { dataset: { part } })]));
  const progressStatus = h('p.small', { role: 'status' });
  const cancel = h('button.btn', { type: 'button', onclick: () => cancelDownload() }, 'Annuler');
  const progress = h(
    'section.offline-dialog__section',
    null,
    progressTitle,
    bar,
    h('dl.offline-dialog__parts', null, PARTS.flatMap(([part, label]) => [h('dt', null, label), counters.get(part)!])),
    progressStatus,
    h('p.small.muted', null, 'Vous pouvez fermer cette fenêtre : le téléchargement continue tant que Kornog reste à l’écran.'),
    cancel
  );

  /* Offline, result, list */

  const retryOnline = h('button.btn', { type: 'button', onclick: () => void refreshEstimate(true) }, 'Réessayer');
  const offlineLine = h('div.offline-dialog__section', null, h('p', null, 'Connexion nécessaire pour télécharger.'), retryOnline);
  const result = h('p.offline-dialog__result', { role: 'status' });
  const listTitle = h('h3', { tabindex: '-1' }, 'Zones enregistrées');
  const list = h('ul.offline-dialog__list');
  const listSection = h('section.offline-dialog__section', null, listTitle, list);

  /* Which view */

  /**
   * The browser saying there is no network settles it. A mere failed request does not take the form
   * away once an estimate has been asked for: it must stay possible to try again.
   */
  const offlineView = () => connectivity.browserOffline || (isOffline(connectivity) && estimate.status === 'idle');

  function layout() {
    if (!downloader) {
      body.replaceChildren(h('p', null, OFFLINE_REASONS.unsupported));
      return;
    }
    const offline = offlineView();
    const main = active ? progress : offline ? offlineLine : deps.area() ? form : noMapNote;
    const order = offline && !active ? [result, listSection, main] : [main, result, listSection];
    // Moving a node drops its focus: only rearrange when the view changes
    if (order.length !== body.children.length || order.some((n, i) => body.children[i] !== n)) body.replaceChildren(...order);
    retryOnline.hidden = connectivity.browserOffline || !deps.area();
    result.hidden = !result.textContent;
    hint.hidden = deps.standalone() || persisted;
  }

  /* Estimate */

  function fillModels(area: RegionBBox) {
    const [west, south, east, north] = area;
    const covers = (b: BBox | null) => !b || (west >= b[0] && south >= b[1] && east <= b[2] && north <= b[3]);
    const offered = MODELS.filter((m) => m.kind === 'atmosphere' && covers(m.region));
    const previous = modelSelect.value;
    clear(modelSelect);
    for (const m of offered) modelSelect.append(h('option', { value: m.id }, m.short));
    const wanted = [previous, deps.models().atmosphere].find((id) => offered.some((m) => m.id === id));
    modelSelect.value = wanted ?? offered[0]?.id ?? '';
  }

  /** What the zone will hold besides the forecast, and what it will not. */
  function drawContents([west, south, east, north]: RegionBBox) {
    const box = { west, south, east, north };
    const files = markStore.cellsIn(box).length > 0;
    const all = markStore.covers(box);
    const date = dataDay.format(new Date(markStore.date));
    const marks = `balises, phares et dangers connus d’OpenStreetMap (données du ${date}, incomplètes)`;
    contents.textContent = files || all ? `Compris\u00a0: ${marks}${all ? '' : ', sur une partie de la zone seulement'}. Non compris\u00a0: les profondeurs.` : 'Non compris\u00a0: les profondeurs, les balises, les phares et les dangers.';
  }

  /** Take something off a first choice over the weather limit; false when nothing is left to take off. */
  function lighten(): boolean {
    if (selectedWindow() === 48) {
      form.querySelector<HTMLInputElement>('input[type="radio"][value="24"]')!.checked = true;
      fitted = 'Durée ramenée à 24 h';
    } else if (waves.input.checked) {
      waves.input.checked = false;
      fitted = fitted ? `${fitted}, sans les vagues` : 'Zone préparée sans les vagues';
    } else return false;
    return true;
  }

  const selectedWindow = (): WindowHours => (form.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value === '24' ? 24 : 48);

  function selectedLayers(): RegionLayer[] {
    const layers: RegionLayer[] = ['wind'];
    if (gusts.input.checked) layers.push('gust');
    if (waves.input.checked) layers.push('waves');
    return layers;
  }

  const zoneName = () => nameInput.value.trim() || `Zone du ${dayName.format(now())}`;

  async function refreshEstimate(forced = false) {
    const area = deps.area();
    const seq = ++planSeq;
    if (!downloader || !area || connectivity.browserOffline || (!forced && offlineView())) return;
    const atmosphereModel = getModel(modelSelect.value);
    const waveModel = getModel(deps.models().waves);
    if (!atmosphereModel || !waveModel) return;
    estimate = { status: 'pending' };
    drawEstimate();
    // Asking again leaves the offline view: the list buttons it had disabled come back
    drawList();
    layout();
    let next: Estimate;
    try {
      const [plan, free] = await Promise.all([
        downloader.plan({ name: zoneName(), bbox: area, windowHours: selectedWindow(), layers: selectedLayers(), atmosphereModel, waveModel, ...deps.places() }),
        deps.freeBytes().catch(() => undefined)
      ]);
      next = plan.refusal === 'network' || plan.refusal === 'offline' ? { status: 'failed', message: OFFLINE_REASONS[plan.refusal] } : { status: 'ready', plan };
      if (seq === planSeq) freeSpace = free;
    } catch {
      next = { status: 'failed', message: OFFLINE_REASONS.network };
    }
    if (seq !== planSeq) return;
    if (!chosen && next.status === 'ready' && next.plan.refusal === 'weather-budget' && lighten()) return refreshEstimate(forced);
    estimate = next;
    drawEstimate();
    layout();
  }

  let freeSpace: number | undefined;

  function drawEstimate() {
    const refused = estimate.status === 'ready' && estimate.plan.refusal !== null;
    download.disabled = estimate.status !== 'ready' || refused || active !== null;
    if (estimate.status === 'idle') return clear(estimateBox);
    if (estimate.status === 'pending') return estimateBox.replaceChildren(h('p.muted', null, 'Estimation en cours…'));
    if (estimate.status === 'failed') {
      return estimateBox.replaceChildren(
        h('p', null, `L’estimation a échoué. ${estimate.message}`),
        h('button.btn', { type: 'button', onclick: () => void refreshEstimate(true) }, 'Réessayer')
      );
    }
    const { plan } = estimate;
    const parts: (HTMLElement | null)[] = [];
    if (plan.estimate.total > 0) {
      parts.push(
        h('p.offline-dialog__sizes', null, PARTS.map(([part, label]) => `${label} ${formatMo(plan.estimate[part])}`).join(' · ')),
        h('p.offline-dialog__total', null, `Total estimé\u00a0: ${formatMo(plan.estimate.total)}`)
      );
    }
    for (const c of byModel(plan.coverage)) {
      const short = c.shortened ? ' (le modèle ne va pas plus loin)' : '';
      parts.push(h('p.small', null, `${c.kind === 'waves' ? 'Vagues' : 'Météo'}, ${modelName(c.modelId)}\u00a0: prévision jusqu’au ${dateTime.format(new Date(c.end))}${short}`));
    }
    if (freeSpace !== undefined) parts.push(h('p.small.muted', null, `Espace disponible sur cet appareil\u00a0: ${formatFree(freeSpace)}`));
    if (fitted && !plan.refusal) parts.push(h('p.small', null, `${fitted}\u00a0: au-delà, la météo dépasse la limite par région (${formatMo(REGION_LIMITS.maxWeatherBytes)}).`));
    if (plan.refusal) parts.push(h('p.offline-dialog__refusal', null, OFFLINE_REASONS[plan.refusal]));
    estimateBox.replaceChildren(...parts.filter((p): p is HTMLElement => p !== null));
  }

  /* Downloading */

  function percentOf(state: DownloadState): number {
    const weights = PARTS.map(([part]) => state.expected[part]);
    const all = weights.reduce((a, b) => a + b, 0);
    const done = PARTS.reduce((n, [part], i) => {
      const { done, total } = state.progress[part];
      return n + (total > 0 ? Math.min(1, done / total) : 0) * (all > 0 ? weights[i] / all : 1 / PARTS.length);
    }, 0);
    return Math.round(done * 100);
  }

  function drawProgress() {
    if (!active) return;
    const { state, name } = active;
    const percent = state ? percentOf(state) : 0;
    progressTitle.textContent = `Téléchargement de «\u00a0${name}\u00a0»`;
    bar.value = percent;
    bar.setAttribute('aria-valuenow', String(percent));
    for (const [part] of PARTS) {
      const p = state?.progress[part];
      counters.get(part)!.textContent = p && p.total > 0 ? `${p.done} sur ${p.total} · ${formatMo(p.bytes)}` : 'en attente';
    }
    const text = active.cancelled ? 'Annulation…' : state?.status === 'paused' ? 'En pause\u00a0: revenez sur Kornog pour reprendre.' : state ? '' : 'Préparation…';
    if (progressStatus.textContent !== text) progressStatus.textContent = text;
    cancel.disabled = active.cancelled;
  }

  const openAction = { label: 'Ouvrir', run: () => open() };

  function showProgressNotice(force: boolean) {
    if (!active || dialog.open) return;
    const percent = active.state ? percentOf(active.state) : 0;
    const step = percent - (percent % NOTICE_STEP);
    // A notice the user closed stays closed
    if (!force && (step === noticeAt || !notices.has(PROGRESS_NOTICE))) return;
    noticeAt = step;
    notices.show({ id: PROGRESS_NOTICE, kind: 'info', timeout: 0, text: `Téléchargement de «\u00a0${active.name}\u00a0»\u00a0: ${step}\u00a0%`, actions: [openAction] });
  }

  function cancelDownload() {
    if (!active) return;
    active.cancelled = true;
    downloader?.cancel();
    drawProgress();
  }

  function report(text: string, failed: boolean) {
    announce(text);
    notices.dismiss(PROGRESS_NOTICE);
    if (dialog.open) result.textContent = text;
    else notices.show({ id: PROGRESS_NOTICE, kind: failed ? 'warning' : 'info', timeout: 0, text, actions: [openAction] });
  }

  function outcome(name: string, r: DownloadResult): [string, boolean] {
    if (r.status === 'complete') return [`${zone(name)} enregistrée.`, false];
    if (r.status === 'refused') return [`${zone(name)}\u00a0: ${OFFLINE_REASONS[r.refusal]}`, true];
    if (r.stopReason === 'cancelled') return [`${zone(name)}\u00a0: téléchargement annulé.`, false];
    return [`${zone(name)}\u00a0: téléchargement interrompu. ${OFFLINE_REASONS[r.stopReason]}`, true];
  }

  /** Follow one download from the click to its end. */
  async function follow(id: string, name: string, job: (run: Active) => Promise<DownloadResult>) {
    if (active) return;
    const run: Active = { id, name, cancelled: false, state: null };
    active = run;
    confirming = null;
    noticeAt = -1;
    result.textContent = '';
    announce(`Téléchargement de «\u00a0${name}\u00a0» commencé.`);
    const done = job(run);
    refresh();
    if (dialog.open) progressTitle.focus();
    let ended: DownloadResult;
    try {
      ended = await done;
    } catch {
      ended = { status: 'incomplete', regionId: id, stopReason: 'error' };
    }
    active = null;
    // The next download is another zone, with another identifier
    estimate = { status: 'idle' };
    nameEdited = false;
    // Removed while downloading: nothing to report
    if (ended.status !== 'incomplete' || ended.stopReason !== 'cancelled' || store.get(id)) report(...outcome(name, ended));
    else notices.dismiss(PROGRESS_NOTICE);
    refresh();
    if (dialog.open) {
      prepare();
      listTitle.focus();
    }
  }

  const cancelled = (regionId: string): DownloadResult => ({ status: 'incomplete', regionId, stopReason: 'cancelled' });
  const refused = (regionId: string, refusal: RefusalReason): DownloadResult => ({ status: 'refused', regionId, refusal });

  function startDownload() {
    if (!downloader || estimate.status !== 'ready' || estimate.plan.refusal) return;
    const plan = estimate.plan;
    plan.manifest.name = zoneName();
    void follow(plan.manifest.id, plan.manifest.name, () => downloader.start(plan));
  }

  async function update(region: RegionManifest, run: Active): Promise<DownloadResult> {
    const domains = [...region.sources, ...(region.nextSources ?? [])].map((s) => s.domain);
    await deps.refreshRuns([...new Set(domains)]).catch(() => {});
    if (run.cancelled) return cancelled(region.id);
    const plan = await downloader!.planUpdate(region.id, deps.places());
    if (run.cancelled) return cancelled(region.id);
    return downloader!.start(plan);
  }

  /** An erased region is downloaded anew under its identifier: the runs it listed may be gone. */
  async function again(region: RegionManifest, run: Active): Promise<DownloadResult> {
    const atmosphereModel = getModel(region.sources.find((s) => s.kind === 'atmosphere')?.modelId ?? deps.models().atmosphere);
    const waveModel = getModel(region.sources.find((s) => s.kind === 'waves')?.modelId ?? deps.models().waves);
    if (!atmosphereModel || !waveModel) return refused(region.id, 'model-unavailable');
    const { name, bbox, windowHours, layers } = region;
    const plan = await downloader!.plan({ name, bbox, windowHours, layers, atmosphereModel, waveModel, ...deps.places() });
    if (run.cancelled) return cancelled(region.id);
    plan.manifest.id = region.id;
    plan.manifest.createdAt = region.createdAt;
    return downloader!.start(plan);
  }

  async function remove(id: string, name: string) {
    confirming = null;
    // An update still looking for runs must not bring the region back
    if (active?.id === id) active.cancelled = true;
    try {
      await downloader!.remove(id);
      result.textContent = `${zone(name)} supprimée.`;
    } catch {
      result.textContent = `${zone(name)}\u00a0: la suppression a échoué.`;
    }
    announce(result.textContent);
    refresh();
    listTitle.focus();
  }

  function act(action: RowAction, id: string) {
    const region = store.get(id);
    if (!downloader || !region) return;
    if (action === 'delete') {
      confirming = id;
      drawList();
      list.querySelector<HTMLButtonElement>(`[data-key="${id}:keep"]`)?.focus();
    } else if (action === 'resume') void follow(id, region.name, () => downloader.resume(id));
    else if (action === 'update') void follow(id, region.name, (run) => update(region, run));
    else void follow(id, region.name, (run) => again(region, run));
  }

  /* The list */

  function drawList() {
    const at = new Date(now());
    const offline = offlineView();
    const rows = store.list().map((r) => describe(r, at, active?.id === r.id));
    const signature = JSON.stringify([rows, confirming, offline, active?.id ?? null]);
    if (signature === rendered) return;
    rendered = signature;
    const focused = (document.activeElement as HTMLElement | null)?.dataset.key;
    clear(list);
    for (const row of rows) {
      const button = (key: string, label: string, disabled: boolean, onclick: () => void, cls = '') =>
        h(`button.btn${cls}`, { type: 'button', disabled, onclick, dataset: { key: `${row.id}:${key}` }, 'aria-label': `${label}\u00a0: ${row.name}` }, label);
      const actions =
        confirming === row.id
          ? [
              h('p.offline-dialog__confirm', null, `Supprimer «\u00a0${row.name}\u00a0»\u00a0? Il faudra la télécharger à nouveau.`),
              button('confirm', 'Supprimer définitivement', false, () => void remove(row.id, row.name), '.offline-dialog__danger'),
              button('keep', 'Conserver', false, () => {
                confirming = null;
                drawList();
                list.querySelector<HTMLButtonElement>(`[data-key="${row.id}:delete"]`)?.focus();
              })
            ]
          : row.actions.map((a) => button(a, ACTION_LABELS[a], a !== 'delete' && (offline || active !== null), () => act(a, row.id)));
      list.append(
        h(
          'li.offline-dialog__row',
          { dataset: { id: row.id } },
          h('h4', null, row.name),
          h('p.offline-dialog__state', null, row.state),
          row.lines.map((line) => h('p.small.muted', null, line)),
          h('div.offline-dialog__actions', null, actions)
        )
      );
    }
    if (!rows.length) list.append(h('li.muted', null, 'Aucune zone enregistrée.'));
    if (focused) list.querySelector<HTMLButtonElement>(`[data-key="${focused}"]`)?.focus();
  }

  function refresh() {
    if (!downloader) return layout();
    drawList();
    drawProgress();
    drawEstimate();
    layout();
  }

  /** What is read afresh at each opening and after each download. */
  function prepare() {
    const area = deps.area();
    if (area) {
      fillModels(area);
      drawContents(area);
    }
    if (!nameEdited) nameInput.value = `Zone du ${dayName.format(now())}`;
    void deps.persisted().then(
      (p) => {
        persisted = p;
        layout();
      },
      () => {}
    );
    if (!active) void refreshEstimate();
  }

  function open() {
    notices.dismiss(PROGRESS_NOTICE);
    if (!active) estimate = { status: 'idle' };
    if (!dialog.open) dialog.showModal();
    refresh();
    if (downloader) prepare();
  }

  dialog.addEventListener('close', () => {
    result.textContent = '';
    confirming = null;
    showProgressNotice(true);
  });
  downloader?.subscribe((state) => {
    if (!active) return;
    active.state = state;
    drawProgress();
    drawList();
    showProgressNotice(false);
  });
  store.subscribe(() => {
    if (dialog.open) drawList();
  });
  connectivity.subscribe(() => {
    if (!dialog.open) return;
    // Back online: size the area again
    if (!isOffline(connectivity) && !active && (estimate.status === 'idle' || estimate.status === 'failed')) void refreshEstimate(true);
    refresh();
  });

  return { el: dialog, open };
}
