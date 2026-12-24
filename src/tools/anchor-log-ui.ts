/**
 * « Mouillage » and « Journal de bord » inside the « Ma position » readout: an anchor alarm (circle
 * on the map, sound, vibration, screen kept on) and the track recorder with its GPX export. Both
 * only work while « Ma position » runs and the page is on screen: browsers stop the GPS of a hidden
 * page. With an anchor down one line, always visible, says whether it is watched right now, and a
 * spell without watch is reported afterwards.
 */
import { L, LOCALE } from '../i18n';
import * as maplibregl from 'maplibre-gl';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { AppContext } from '../app';
import { safeStorage } from '../state/storage';
import { advancedFold } from '../ui/advanced';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { anchorHealth, AnchorWatch, DEFAULT_RADIUS_M, loadAnchor, RADII_M, saveAnchor, STALE_MS, type AnchorLine, type AnchorState, type Interruption } from './anchor';
import { createScopeDialog, type Place, type WatchOrder } from './anchor-scope-ui';
import { destination, KM_PER_NM } from './geo';
import { harvest } from './lived-store';
import { connectLived } from './lived-ui';
import { gpxFileName, Logbook, toGpx } from './logbook';
import { metersPerPixel, type LivePosition } from './position';

const nf = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const timeFmt = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
const dayTimeFmt = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
/** The time last watched is stored this often, ms. */
const SEEN_SAVE_MS = 10_000;

function duration(ms: number): string {
  const min = Math.round(ms / 60_000);
  const hh = Math.floor(min / 60);
  return hh > 0 ? L(`${hh} h ${String(min % 60).padStart(2, '0')}`, `${hh} h ${min % 60} min`) : `${min} min`;
}

/** French line for the anchor state. */
export function anchorLine(s: AnchorState, radiusM: number): string {
  const d = s.distM === null ? L('distance inconnue', 'distance unknown') : L(`${Math.round(s.distM)} m de l’ancre`, `${Math.round(s.distM)} m from the anchor`);
  switch (s.status) {
    case 'no-signal':
      return L('Plus de position GPS depuis plus d’une minute : la surveillance est aveugle.', 'No GPS position for more than a minute: the anchor watch is blind.');
    case 'dragging':
      return L(`Chasse ! ${d}, hors du cercle de ${radiusM} m.`, `Dragging! ${d}, outside the ${radiusM} m circle.`);
    case 'outside':
      return L(`Hors du cercle (${d}) : vérification à la prochaine position.`, `Outside the circle (${d}): checking at the next position.`);
    default:
      return s.distM === null ? L(`Mouillage enregistré, cercle de ${radiusM} m : attente de la position.`, `Anchor position saved, ${radiusM} m circle: waiting for the position.`) : L(`Au mouillage, ${d} (cercle de ${radiusM} m).`, `At anchor, ${d} (${radiusM} m circle).`);
  }
}

/** What is out, beside the state of the watch. */
export function veeredLine(l: AnchorLine): string {
  const sameDay = new Date(l.readAt).toDateString() === new Date().toDateString();
  const at = (sameDay ? timeFmt : dayTimeFmt).format(l.readAt);
  return L(`${nf.format(l.outM)} m filés, ${nf.format(l.depthM)} m d’eau à ${at}`, `${nf.format(l.outM)} m out, ${nf.format(l.depthM)} m of water at ${at}`);
}

/** What to say after a spell without watch. */
export function interruptionLine(i: Interruption): string {
  const sameDay = new Date(i.fromMs).toDateString() === new Date(i.toMs).toDateString();
  return L(`Surveillance interrompue de ${(sameDay ? timeFmt : dayTimeFmt).format(i.fromMs)} à ${timeFmt.format(i.toMs)} (écran éteint, autre app ou GPS perdu) : vérifiez la position du bateau.`, `Anchor watch interrupted from ${(sameDay ? timeFmt : dayTimeFmt).format(i.fromMs)} to ${timeFmt.format(i.toMs)} (screen off, another app or GPS lost): check the boat’s position.`);
}

/** A short repeating beep through Web Audio; created on a click so browsers let it play. */
class Siren {
  private ctx: AudioContext | null = null;
  private timer: number | null = null;

  constructor(private onChange: () => void) {}

  /** Must be called from a user gesture once, before the alarm can sound. */
  unlock(): void {
    try {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      // iOS: play even with the ringer switch on silent, where the browser offers it
      const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = 'playback';
      if (!this.ctx && AC) {
        this.ctx = new AC();
        this.ctx.onstatechange = this.onChange;
      }
      void this.ctx?.resume().catch(() => undefined);
    } catch {
      this.ctx = null;
    }
  }

  /** The alarm can be heard now: a call or another app suspends the sound without a word. */
  get ready(): boolean {
    return this.ctx?.state === 'running';
  }

  /** Ask the sound back after an interruption, where the browser gives it without a tap. */
  wake(): void {
    if (this.ctx && !this.ready) void this.ctx.resume().catch(() => undefined);
  }

  /** One beep, from a click: proves the sound works and unlocks it. */
  test(): void {
    this.unlock();
    this.beep();
  }

  private beep() {
    navigator.vibrate?.([400, 200, 400]);
    const ac = this.ctx;
    if (!ac) return;
    // A call or a locked screen suspends the context: ask it back at every beep
    if (ac.state !== 'running') void ac.resume().catch(() => undefined);
    try {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'square';
      osc.frequency.value = 880;
      gain.gain.value = 0.25;
      osc.connect(gain).connect(ac.destination);
      osc.start();
      osc.stop(ac.currentTime + 0.35);
    } catch {
      // audio unavailable: vibration and the banner remain
    }
  }

  start(): void {
    if (this.timer !== null) return;
    this.beep();
    this.timer = window.setInterval(() => this.beep(), 1000);
  }

  stop(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
  }
}

/** The anchor and its circle on the map (a DOM marker sized from the zoom, like the accuracy circle). */
class AnchorMarker {
  private marker: maplibregl.Marker | null = null;
  private circle: HTMLElement | null = null;
  private lat = 0;
  private radiusM = DEFAULT_RADIUS_M;
  private onZoom = () => this.size();

  constructor(private map: MapLibreMap | null) {}

  show(lat: number, lon: number, radiusM: number, alarm: boolean): void {
    if (!this.map) return;
    this.lat = lat;
    this.radiusM = radiusM;
    if (!this.marker) {
      this.circle = h('span.anchor-mark__circle', { 'aria-hidden': 'true' });
      const el = h('div.anchor-mark', { role: 'img', 'aria-label': L('Ancre et cercle d’évitage', 'Anchor and swinging circle') }, this.circle, h('span.anchor-mark__glyph', { 'aria-hidden': 'true' }, '⚓'));
      this.marker = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lon, lat]).addTo(this.map);
      this.map.on('zoom', this.onZoom);
    }
    this.marker.setLngLat([lon, lat]);
    this.marker.getElement().classList.toggle('anchor-mark--alarm', alarm);
    this.size();
  }

  hide(): void {
    this.map?.off('zoom', this.onZoom);
    this.marker?.remove();
    this.marker = null;
    this.circle = null;
  }

  private size() {
    if (!this.map || !this.circle) return;
    const px = Math.min(4000, (2 * this.radiusM) / metersPerPixel(this.lat, this.map.getZoom()));
    this.circle.style.width = `${px}px`;
    this.circle.style.height = `${px}px`;
  }
}

export function createAnchorLogControls(ctx: AppContext, live: LivePosition, map: MapLibreMap | null): HTMLElement {
  const storage = safeStorage();
  connectLived(ctx);
  const watch = new AnchorWatch();
  const log = new Logbook(storage);
  const siren = new Siren(() => render());
  const mark = new AnchorMarker(map);
  const stored = loadAnchor(storage);
  if (stored) watch.set(stored);
  let radiusM = stored?.radiusM ?? DEFAULT_RADIUS_M;
  /** The radius nobody chose: the usual one, or the one worked out with the chain. */
  let usualM = stored?.line ? stored.radiusM : DEFAULT_RADIUS_M;
  let ticker: number | null = null;
  let lastAnnounced: string | null = null;
  let dropNote = '';
  let savedSeenAt = 0;

  /* ---------- Alarm banner (on the body: above the navigation, race and cockpit screens) ---------- */
  const alarmText = h('span');
  const silence = h('button.btn', { type: 'button', onclick: () => {
    watch.silence(Date.now());
    render();
    // The button disappears with the banner: keep the focus in the panel
    health.tabIndex = -1;
    health.focus();
  } }, L('Couper l’alarme', 'Silence the alarm'));
  const alarm = h('div.anchor-alarm', { role: 'alert', hidden: true, 'data-testid': 'anchor-alarm' }, icon(ICONS.alert), alarmText, silence);
  document.body.append(alarm);

  /* ---------- State of the watch: always visible with an anchor down ---------- */
  const resumeWatch = () => {
    siren.unlock();
    if (live.state.status === 'error') live.stop(true);
    if (live.state.status === 'off') live.start();
    if (live.wakeLockSupported && !live.state.wakeLock) void live.setWakeLock(true);
    refresh();
  };
  const healthText = h('span');
  // Apart from the announced text: it changes at every fix
  const healthDist = h('span.anchor-health__dist', { 'aria-hidden': 'true' });
  const healthLine = h('span.anchor-health__line', { hidden: true, 'data-testid': 'anchor-line' });
  const resume = h('button.btn', { type: 'button', 'data-testid': 'anchor-resume', onclick: resumeWatch }, L('Reprendre la surveillance', 'Resume the watch'));
  const health = h('div.anchor-health', { role: 'status', hidden: true, 'data-testid': 'anchor-health' }, icon(ICONS.alert), healthText, healthDist, healthLine, resume);
  const gapText = h('span');
  const gapSeen = h('button.btn', { type: 'button', onclick: () => {
    watch.acknowledge();
    render();
  } }, L('C’est vu', 'Got it'));
  const gap = h('div.anchor-gap', { role: 'status', hidden: true, 'data-testid': 'anchor-gap' }, gapText, gapSeen);

  /* ---------- Mouillage ---------- */
  const radius = h(
    'select.anchor__radius',
    { 'aria-label': L('Rayon du cercle d’évitage', 'Radius of the swinging circle'), onchange: () => setRadius(Number(radius.value)) }
  );
  const setRadius = (r: number) => {
    radiusM = r;
    watch.setRadius(r);
    if (watch.anchor) saveAnchor(storage, watch.anchor);
    refresh();
  };
  const listRadii = () => radius.replaceChildren(...[...new Set([...RADII_M, radiusM])].sort((a, b) => a - b).map((r) => h('option', { value: String(r), selected: r === radiusM }, `${r} m`)));
  listRadii();
  const anchorStatus = h('p.anchor__status', { 'data-testid': 'anchor-status' });
  /** The anchor goes down where the boat is now; false when no recent position says where. */
  const dropHere = (line?: AnchorLine): boolean => {
    const fix = live.state.fix;
    if (!fix || !fresh(fix.t)) {
      dropNote = L('Position trop ancienne pour mouiller : attendez la prochaine, puis touchez à nouveau « Mouiller ici ».', 'Position too old to drop the anchor: wait for the next one, then tap “Drop anchor here” again.');
      ctx.announce(dropNote);
      render();
      return false;
    }
    dropNote = '';
    siren.unlock();
    preview = null;
    watch.set({ lat: fix.lat, lon: fix.lon, radiusM, setAt: Date.now(), ...(line ? { line } : {}) });
    saveAnchor(storage, watch.anchor);
    watch.update(fix, Date.now());
    // The watch needs the screen on: browsers stop the GPS of a sleeping page
    if (live.wakeLockSupported && !live.state.wakeLock) void live.setWakeLock(true);
    ctx.announce(L(`Mouillage enregistré, cercle de ${radiusM} mètres.`, `Anchor position saved, ${radiusM} metre circle.`));
    refresh();
    return true;
  };
  const drop = h('button.btn.live__btn', { type: 'button', 'data-testid': 'anchor-drop', onclick: () => dropHere() }, icon(ICONS.check), L('Mouiller ici', 'Drop anchor here'));

  /* ---------- Combien de chaîne ? (built at the first use) ---------- */
  /** The circle shown before the anchor is down. */
  let preview: (Place & { radiusM: number }) | null = null;
  let scope: ReturnType<typeof createScopeDialog> | null = null;
  const startWatch = (o: WatchOrder): boolean => {
    const before = radiusM;
    radiusM = o.radiusM;
    if (watch.anchor) {
      siren.unlock();
      watch.anchor = { ...watch.anchor, radiusM, line: o.line };
      saveAnchor(storage, watch.anchor);
    } else if (!dropHere(o.line)) {
      radiusM = before;
      return false;
    }
    usualM = radiusM;
    listRadii();
    anchorSection.open = true;
    refresh();
    // The state of the watch first, folded or not
    const panel = root.closest('.live');
    if (panel) panel.scrollTop = 0;
    showCircle(watch.anchor!, radiusM);
    return true;
  };
  const showCircle = (at: Place, r: number) => {
    if (!map) return;
    // The circle fills about half of the short side
    const side = Math.min(map.getContainer().clientWidth, map.getContainer().clientHeight) || 400;
    const zoom = Math.min(18, map.getZoom() + Math.log2((metersPerPixel(at.lat, map.getZoom()) * side * 0.5) / (2 * r)));
    live.setFollowing(false);
    map.easeTo({ center: [at.lon, at.lat], zoom, offset: live.offset, duration: ctx.settings.reducedMotion() ? 0 : 500 });
  };
  const showPreview = (at: Place, r: number) => {
    preview = { ...at, radiusM: r };
    radiusM = usualM = r;
    listRadii();
    // Where the anchor goes down, or the question comes back
    anchorSection.open = true;
    render();
    showCircle(at, r);
    map?.once('click', () => {
      preview = null;
      render();
    });
  };
  const openScope = (at?: Place) => {
    if (!scope) {
      scope = createScopeDialog({ ctx, live, onWatch: startWatch, onAlarmOnly: openWatch, ...(map ? { onPreview: showPreview } : {}) });
      document.body.append(scope.el);
    }
    preview = null;
    render();
    scope.open(at);
  };
  const howMuch = h('button.btn.live__btn', { type: 'button', 'data-testid': 'anchor-scope', onclick: () => openScope() }, L('Combien de chaîne ?', 'How much chain?'));
  const weigh = h('button.btn.live__btn', { type: 'button', 'data-testid': 'anchor-weigh', onclick: () => {
    watch.clear();
    saveAnchor(storage, null);
    siren.stop();
    mark.hide();
    ctx.announce(L('Ancre levée : surveillance arrêtée.', 'Anchor weighed: the watch is stopped.'));
    refresh();
  } }, L('Lever l’ancre', 'Weigh anchor'));
  const testSound = h('button.btn.live__btn', { type: 'button', onclick: () => siren.test() }, L('Tester le son', 'Test the sound'));
  const anchorSection = h(
    'details.live__more',
    { open: Boolean(stored) },
    h('summary', null, L('Mouillage', 'Anchor')),
    h('div.anchor__row', null, drop, howMuch, weigh, testSound),
    anchorStatus,
    h('p.live__sub', null, L('Gardez Kornog ouvert, écran allumé et téléphone branché : verrouillé, ou avec une autre app au premier plan, le téléphone coupe le GPS de la page et l’alarme NE SONNE PLUS. Ne remplace pas une veille.', 'Keep Kornog open, the screen on and the phone plugged in: when it is locked, or with another app in front, the phone cuts off the page’s GPS and the alarm NO LONGER SOUNDS. It does not replace an anchor watch.'))
  );

  /* ---------- Journal de bord ---------- */
  const logStatus = h('p.anchor__status', { 'data-testid': 'log-status' });
  const record = h('button.btn.live__btn', { type: 'button', 'aria-pressed': 'false', 'data-testid': 'log-record', onclick: () => {
    if (log.recording) {
      log.stop();
      // Now, while the boat chosen is the one just sailed
      harvest(storage);
      ctx.announce(L('Enregistrement de la trace arrêté.', 'Track recording stopped.'));
    } else {
      log.start();
      const fix = live.state.fix;
      if (fix) log.add(fix);
      ctx.announce(log.recording ? L('Enregistrement de la trace démarré.', 'Track recording started.') : L('Journal plein : exportez puis effacez la trace.', 'Logbook full: export the track, then delete it.'));
    }
    refresh();
  } }, L('Enregistrer la trace', 'Record the track'));
  const exportLink = h('a.btn.live__btn', { href: '#', 'data-testid': 'log-export', onclick: (e: Event) => {
    if (!log.points.length) {
      e.preventDefault();
      return;
    }
    const url = URL.createObjectURL(new Blob([toGpx(log.points, L('Trace Kornog', 'Kornog track'))], { type: 'application/gpx+xml' }));
    exportLink.setAttribute('href', url);
    exportLink.setAttribute('download', gpxFileName(log.points, Date.now()));
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } }, icon(ICONS.download), L('Exporter GPX', 'Export GPX'));
  const wipe = h('button.btn.live__btn', { type: 'button', 'data-testid': 'log-clear', onclick: () => {
    if (!log.points.length) return;
    if (!window.confirm(L('Effacer la trace enregistrée sur cet appareil ? Exportez-la d’abord pour la garder. Les vitesses mesurées pour « Mon bateau » restent.', 'Delete the track saved on this device? Export it first if you want to keep it. The speeds measured for “My boat” stay.'))) return;
    log.save();
    harvest(storage);
    log.clear();
    ctx.announce(L('Trace effacée.', 'Track deleted.'));
    refresh();
  } }, icon(ICONS.trash), L('Effacer', 'Delete'));
  /* « Régate idéale », loaded at its first use */
  const idealBox = h('div', { hidden: true });
  let ideal: { destroy(): void } | null = null;
  const closeIdeal = () => {
    ideal?.destroy();
    ideal = null;
    idealBox.replaceChildren();
    idealBox.hidden = true;
  };
  const compare = h('button.btn.live__btn', { type: 'button', 'aria-expanded': 'false', 'data-testid': 'log-ideal', onclick: async () => {
    if (!idealBox.hidden) {
      closeIdeal();
      return refresh();
    }
    idealBox.hidden = false;
    refresh();
    try {
      const { createIdealPanel } = await import('./ideal/ui');
      // Closed again meanwhile
      if (idealBox.hidden || ideal) return;
      const panel = createIdealPanel({ client: ctx.client, map, settings: ctx.settings, announce: ctx.announce, loading: ctx.loading, points: log.points.slice(), release: () => live.setFollowing(false) });
      ideal = panel;
      idealBox.replaceChildren(panel.root);
      panel.root.scrollIntoView?.({ block: 'start' });
    } catch {
      idealBox.replaceChildren(h('p.anchor__status', { role: 'alert' }, L('Régate idéale non chargée : il faut une connexion.', 'Ideal race not loaded: it needs a connection.')));
    }
  } }, L('Régate idéale', 'Ideal race'));
  const logSection = h(
    'details.live__more',
    { open: log.recording },
    h('summary', null, L('Journal de bord', 'Logbook')),
    logStatus,
    h('div.live__actions', null, record, compare, exportLink, wipe),
    idealBox,
    h('p.live__sub', null, L('La trace reste sur cet appareil (un point par minute ou tous les 15 m) ; l’export GPX s’ouvre dans les traceurs et les autres apps de navigation.', 'The track stays on this device (one point a minute or every 15 m); the GPX export opens in chartplotters and other navigation apps.'))
  );

  const wake = h('button.btn.live__btn', { type: 'button', 'aria-pressed': 'false', onclick: () => void live.setWakeLock(!live.state.wakeLock, true) }, L('Écran allumé', 'Screen on'));
  const advanced = advancedFold(
    { testid: 'live-advanced', changed: () => Number(radiusM !== usualM), reset: () => {
      setRadius(usualM);
      listRadii();
    } },
    h('label.anchor__row', null, L('Alarme de mouillage au-delà de', 'Anchor alarm beyond'), radius),
    h('div.anchor__row', null, wake)
  );
  const root = h('div.anchor-log', null, health, gap, anchorSection, logSection, advanced.root);
  /** Anchor down: its watch. Otherwise the question that comes first. */
  live.openAnchor = (at) => {
    if (live.state.status === 'off' || live.state.status === 'error') live.start();
    if (watch.anchor && !at) openWatch();
    else openScope(at);
  };
  function openWatch() {
    if (live.state.status === 'off' || live.state.status === 'error') live.start();
    root.dispatchEvent(new CustomEvent('live:expand', { bubbles: true }));
    anchorSection.open = true;
    anchorSection.querySelector('summary')!.focus({ preventScroll: true });
    const panel = root.closest('.live');
    if (panel) panel.scrollTop = anchorSection.offsetTop;
  }

  function render() {
    const s = watch.state;
    const a = watch.anchor;
    // An armed anchor keeps alarming through GPS errors: only « off » stops the watch
    const watching = Boolean(a) && live.state.status !== 'off';
    drop.hidden = Boolean(a);
    drop.disabled = !live.state.fix;
    testSound.hidden = !a;
    weigh.hidden = !a;
    anchorStatus.textContent = a ? (watching ? anchorLine(s, a.radiusM) : L('Mouillage enregistré.', 'Anchor position saved.')) : dropNote || (live.state.fix ? L('À l’aplomb de l’ancre, touchez « Mouiller ici ».', 'When you are right above the anchor, tap “Drop anchor here”.') + L(` Alarme au-delà de ${radiusM} m.`, ` Alarm beyond ${radiusM} m.`) : L('Attente de la position GPS…', 'Waiting for the GPS position…'));
    if (watching && s.imprecise) anchorStatus.textContent += L(` Position imprécise (±${Math.round(s.accuracyM ?? 0)} m) : agrandissez le cercle (réglages avancés).`, ` Position not accurate (±${Math.round(s.accuracyM ?? 0)} m): make the circle larger (advanced settings).`);
    anchorStatus.classList.toggle('anchor__status--alarm', Boolean(a) && (s.status === 'dragging' || s.status === 'no-signal'));
    const sounding = watching && s.alarm;
    // The alert text changes with the state only, so screen readers do not repeat it at every fix
    const alarmLine = a ? (s.status === 'no-signal' ? anchorLine(s, a.radiusM) : L(`Chasse ! Le bateau est sorti du cercle de ${a.radiusM} m.`, `Dragging! The boat has left the ${a.radiusM} m circle.`)) : '';
    if (alarmText.textContent !== alarmLine) alarmText.textContent = alarmLine;
    alarm.hidden = !sounding;

    const gps = watching && !(live.state.status === 'error' && !live.state.fix);
    const now = anchorHealth({ gps, fixAgeMs: watch.fixAgeMs(Date.now()), sound: siren.ready, screenKept: live.state.wakeLock, imprecise: s.imprecise, outside: s.status === 'dragging' });
    health.hidden = !a;
    health.dataset.level = now.level;
    if (healthText.textContent !== now.text) healthText.textContent = now.text;
    healthDist.textContent = a && gps && s.distM !== null ? `${Math.round(s.distM)} / ${a.radiusM} m` : '';
    healthLine.hidden = !a?.line;
    healthLine.textContent = a?.line ? veeredLine(a.line) : '';
    resume.hidden = gps && siren.ready;
    resume.textContent = gps ? L('Activer le son', 'Turn on the sound') : L('Reprendre la surveillance', 'Resume the watch');
    gap.hidden = !a || !watch.interruption;
    const gapLine = watch.interruption ? interruptionLine(watch.interruption) : '';
    if (gapText.textContent !== gapLine) gapText.textContent = gapLine;
    // A modal window would cover the alarm and its button
    if (sounding && scope?.el.open) scope.el.close();
    if (sounding) siren.start();
    else siren.stop();
    frameAlarm(sounding);
    if (a) mark.show(a.lat, a.lon, a.radiusM, sounding);
    else if (preview) mark.show(preview.lat, preview.lon, preview.radiusM, false);
    else mark.hide();
    // Speak a change of state once, not at every fix
    const key = a ? s.status : null;
    if (key && key !== lastAnnounced && (key === 'dragging' || key === 'no-signal')) ctx.announce(anchorLine(s, a!.radiusM));
    lastAnnounced = key;

    advanced.sync();
    wake.setAttribute('aria-pressed', String(live.state.wakeLock));
    wake.parentElement!.hidden = !live.wakeLockSupported || !live.state.fix;

    const st = log.stats;
    record.setAttribute('aria-pressed', String(log.recording));
    record.textContent = log.recording ? L('Arrêter l’enregistrement', 'Stop recording') : log.points.length ? L('Reprendre l’enregistrement', 'Resume recording') : L('Enregistrer la trace', 'Record the track');
    record.disabled = !log.recording && !live.state.fix;
    const gpsOn = live.state.status === 'active' || live.state.status === 'locating';
    if (!idealBox.hidden && (log.recording || !log.points.length)) closeIdeal();
    compare.hidden = log.recording || log.points.length < 2;
    compare.setAttribute('aria-expanded', String(!idealBox.hidden));
    exportLink.hidden = wipe.hidden = log.points.length === 0;
    const since = log.points.length ? L(` depuis ${timeFmt.format(log.points[0].t)}`, ` since ${timeFmt.format(log.points[0].t)}`) : '';
    logStatus.textContent = log.points.length
      ? L(`${log.recording ? (gpsOn ? 'Enregistrement en cours' : 'Enregistrement en pause (GPS arrêté)') : 'Trace enregistrée'}${since} : ${nf.format(st.distanceKm / KM_PER_NM)} NM en ${duration(st.durationMs)}, ${log.points.length} point${log.points.length > 1 ? 's' : ''}.${log.full ? ' Journal plein : exportez puis effacez.' : ''}${log.saved ? '' : ' Mémoire de l’appareil pleine : la trace n’est plus sauvegardée, exportez-la.'}`, `${log.recording ? (gpsOn ? 'Recording' : 'Recording paused (GPS stopped)') : 'Track saved'}${since}: ${nf.format(st.distanceKm / KM_PER_NM)} NM in ${duration(st.durationMs)}, ${log.points.length} point${log.points.length > 1 ? 's' : ''}.${log.full ? ' Logbook full: export, then delete.' : ''}${log.saved ? '' : ' The device’s storage is full: the track is no longer being saved, export it.'}`)
      : L('Aucune trace enregistrée.', 'No track saved.');
  }

  let sounded = false;
  let framed = false;
  let followed = false;
  /** When it sounds, the map shows the circle and the boat, and keeps them until a hand moves it. */
  function frameAlarm(sounding: boolean) {
    const rings = sounding && !sounded;
    sounded = sounding;
    const { framing } = live;
    const a = watch.anchor;
    if (!framing || (!rings && !framed)) return;
    const screen = document.documentElement.dataset;
    // The navigation and the race have the map for themselves
    const taken = [screen.navigating, screen.race, screen.cockpit].includes('on');
    const places = a ? [...[0, 90, 180, 270].map((b) => destination(a, b, a.radiusM / 1000)), ...(live.state.fix ? [live.state.fix] : [])] : [];
    if (rings && a && !taken) {
      followed ||= live.state.following;
      if (live.state.following) live.setFollowing(false);
      framed = true;
      framing.show(places, 18);
    } else if (!framed) return;
    else if (a && !taken && framing.active && !live.state.following) framing.keep(places);
    else {
      framed = false;
      const giveBack = !a && !taken && framing.active && followed;
      followed = false;
      if (!taken) framing.end();
      if (giveBack) live.setFollowing(true);
    }
  }

  function fresh(t: number): boolean {
    return Date.now() - t < 15_000;
  }

  function refresh() {
    live.setAnchored(Boolean(watch.anchor));
    const want = Boolean(watch.anchor) && live.state.status !== 'off';
    if (want && ticker === null) ticker = window.setInterval(() => {
      watch.tick(Date.now());
      siren.wake();
      render();
    }, 5000);
    if (!want && ticker !== null) {
      window.clearInterval(ticker);
      ticker = null;
    }
    render();
  }

  let lastFix: unknown = null;
  let wasRunning = false;
  live.subscribe((s) => {
    const running = s.status === 'locating' || s.status === 'active';
    if (running && !wasRunning) watch.resume(Date.now());
    wasRunning = running;
    if (s.fix && s.fix !== lastFix) {
      lastFix = s.fix;
      if (fresh(s.fix.t)) dropNote = '';
      if (watch.anchor) {
        watch.update(s.fix, Date.now());
        if (Date.now() - savedSeenAt >= SEEN_SAVE_MS) saveSeen();
      }
      log.add(s.fix);
    }
    if (s.status === 'off') siren.stop();
    refresh();
  });
  function saveSeen() {
    if (!watch.anchor) return;
    savedSeenAt = Date.now();
    saveAnchor(storage, watch.anchor);
  }
  // The last points and the time last watched must survive a closed tab
  const leave = () => {
    log.save();
    saveSeen();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') return leave();
    siren.wake();
    const age = watch.fixAgeMs(Date.now());
    // The page was frozen: say so at once, and give the GPS its minute before the alarm
    if (watch.state.status !== 'no-signal' && age !== null && age > STALE_MS) watch.resume(Date.now());
    refresh();
  });
  window.addEventListener('pagehide', leave);
  return root;
}
