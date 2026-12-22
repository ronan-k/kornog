/**
 * « Mouillage » and « Journal de bord » inside the « Ma position » readout: an anchor alarm (circle
 * on the map, sound, vibration, screen kept on) and the track recorder with its GPX export. Both
 * only work while « Ma position » runs and the page is on screen: browsers stop the GPS of a hidden
 * page, which the panel says plainly.
 */
import * as maplibregl from 'maplibre-gl';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { AppContext } from '../app';
import { safeStorage } from '../state/storage';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { AnchorWatch, DEFAULT_RADIUS_M, loadAnchor, RADII_M, saveAnchor, type AnchorState } from './anchor';
import { KM_PER_NM } from './geo';
import { gpxFileName, Logbook, toGpx } from './logbook';
import { metersPerPixel, type LivePosition } from './position';

const nf = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
const timeFmt = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });

function duration(ms: number): string {
  const min = Math.round(ms / 60_000);
  const hh = Math.floor(min / 60);
  return hh > 0 ? `${hh} h ${String(min % 60).padStart(2, '0')}` : `${min} min`;
}

/** French line for the anchor state. */
export function anchorLine(s: AnchorState, radiusM: number): string {
  const d = s.distM === null ? 'distance inconnue' : `${Math.round(s.distM)} m de l’ancre`;
  switch (s.status) {
    case 'no-signal':
      return 'Plus de position GPS depuis plus d’une minute : la surveillance est aveugle.';
    case 'dragging':
      return `Chasse ! ${d}, hors du cercle de ${radiusM} m.`;
    case 'outside':
      return `Hors du cercle (${d}) : vérification à la prochaine position.`;
    default:
      return s.distM === null ? `Mouillage enregistré, cercle de ${radiusM} m : attente de la position.` : `Au mouillage, ${d} (cercle de ${radiusM} m).`;
  }
}

/** A short repeating beep through Web Audio; created on a click so browsers let it play. */
class Siren {
  private ctx: AudioContext | null = null;
  private timer: number | null = null;

  /** Must be called from a user gesture once, before the alarm can sound. */
  unlock(): void {
    try {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!this.ctx && AC) this.ctx = new AC();
      void this.ctx?.resume();
    } catch {
      this.ctx = null;
    }
  }

  start(): void {
    if (this.timer !== null) return;
    const beep = () => {
      navigator.vibrate?.([400, 200, 400]);
      const ac = this.ctx;
      if (!ac) return;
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
    };
    beep();
    this.timer = window.setInterval(beep, 1000);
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
      const el = h('div.anchor-mark', { role: 'img', 'aria-label': 'Ancre et cercle d’évitage' }, this.circle, h('span.anchor-mark__glyph', { 'aria-hidden': 'true' }, '⚓'));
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
  const watch = new AnchorWatch();
  const log = new Logbook(storage);
  const siren = new Siren();
  const mark = new AnchorMarker(map);
  const stored = loadAnchor(storage);
  if (stored) watch.set(stored);
  let radiusM = stored?.radiusM ?? DEFAULT_RADIUS_M;
  let ticker: number | null = null;
  let lastAnnounced: string | null = null;

  /* ---------- Alarm banner (always visible, outside the folded sections) ---------- */
  const alarmText = h('span');
  const silence = h('button.btn', { type: 'button', onclick: () => {
    watch.silence();
    render();
  } }, 'Couper l’alarme');
  const alarm = h('div.anchor-alarm', { role: 'alert', hidden: true, 'data-testid': 'anchor-alarm' }, icon(ICONS.alert), alarmText, silence);

  /* ---------- Mouillage ---------- */
  const radius = h(
    'select.anchor__radius',
    { 'aria-label': 'Rayon du cercle d’évitage', onchange: () => {
      radiusM = Number(radius.value);
      watch.setRadius(radiusM);
      if (watch.anchor) saveAnchor(storage, watch.anchor);
      refresh();
    } },
    ...RADII_M.map((r) => h('option', { value: String(r), selected: r === radiusM }, `${r} m`))
  );
  const anchorStatus = h('p.anchor__status', { 'data-testid': 'anchor-status' });
  const drop = h('button.btn.live__btn', { type: 'button', 'data-testid': 'anchor-drop', onclick: () => {
    const fix = live.state.fix;
    if (!fix) return;
    siren.unlock();
    watch.set({ lat: fix.lat, lon: fix.lon, radiusM, setAt: Date.now() });
    saveAnchor(storage, watch.anchor);
    watch.update(fix, Date.now());
    // The watch needs the screen on: browsers stop the GPS of a sleeping page
    if (live.wakeLockSupported && !live.state.wakeLock) void live.setWakeLock(true);
    ctx.announce(`Mouillage enregistré, cercle de ${radiusM} mètres.`);
    refresh();
  } }, icon(ICONS.check), 'Mouiller ici');
  const weigh = h('button.btn.live__btn', { type: 'button', 'data-testid': 'anchor-weigh', onclick: () => {
    watch.clear();
    saveAnchor(storage, null);
    siren.stop();
    mark.hide();
    ctx.announce('Ancre levée : surveillance arrêtée.');
    refresh();
  } }, 'Lever l’ancre');
  const anchorSection = h(
    'details.live__more',
    { open: Boolean(stored) },
    h('summary', null, 'Mouillage'),
    h('div.anchor__row', null, h('label.small', null, 'Rayon ', radius), drop, weigh),
    anchorStatus,
    h('p.live__sub', null, 'Gardez Kornog ouvert, écran allumé : un téléphone verrouillé ou une autre app au premier plan coupe le GPS de la page, et l’alarme ne sonne plus. Ne remplace pas une veille.')
  );

  /* ---------- Journal de bord ---------- */
  const logStatus = h('p.anchor__status', { 'data-testid': 'log-status' });
  const record = h('button.btn.live__btn', { type: 'button', 'aria-pressed': 'false', 'data-testid': 'log-record', onclick: () => {
    if (log.recording) {
      log.stop();
      ctx.announce('Enregistrement de la trace arrêté.');
    } else {
      log.start();
      const fix = live.state.fix;
      if (fix) log.add(fix);
      ctx.announce(log.recording ? 'Enregistrement de la trace démarré.' : 'Journal plein : exportez puis effacez la trace.');
    }
    refresh();
  } }, 'Enregistrer la trace');
  const exportLink = h('a.btn.live__btn', { href: '#', 'data-testid': 'log-export', onclick: (e: Event) => {
    if (!log.points.length) {
      e.preventDefault();
      return;
    }
    const url = URL.createObjectURL(new Blob([toGpx(log.points, 'Trace Kornog')], { type: 'application/gpx+xml' }));
    exportLink.setAttribute('href', url);
    exportLink.setAttribute('download', gpxFileName(log.points, Date.now()));
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } }, icon(ICONS.download), 'Exporter GPX');
  const wipe = h('button.btn.live__btn', { type: 'button', 'data-testid': 'log-clear', onclick: () => {
    if (!log.points.length) return;
    if (!window.confirm('Effacer la trace enregistrée sur cet appareil ? Exportez-la d’abord pour la garder.')) return;
    log.clear();
    ctx.announce('Trace effacée.');
    refresh();
  } }, icon(ICONS.trash), 'Effacer');
  const logSection = h(
    'details.live__more',
    { open: log.recording },
    h('summary', null, 'Journal de bord'),
    logStatus,
    h('div.live__actions', null, record, exportLink, wipe),
    h('p.live__sub', null, 'La trace reste sur cet appareil (un point par minute ou tous les 15 m) ; l’export GPX s’ouvre dans les traceurs et les autres apps de navigation.')
  );

  const root = h('div.anchor-log', null, alarm, anchorSection, logSection);

  function render() {
    const s = watch.state;
    const a = watch.anchor;
    const active = live.state.status === 'active' || live.state.status === 'locating';
    drop.hidden = Boolean(a);
    drop.disabled = !live.state.fix;
    weigh.hidden = !a;
    anchorStatus.textContent = a ? (active ? anchorLine(s, a.radiusM) : 'Mouillage enregistré : relancez « Ma position » pour le surveiller.') : live.state.fix ? 'Mouillez, puis touchez « Mouiller ici » au-dessus de l’ancre.' : 'Attente de la position GPS…';
    if (a && s.imprecise && active) anchorStatus.textContent += ` Position imprécise (±${Math.round(s.accuracyM ?? 0)} m) : agrandissez le cercle.`;
    anchorStatus.classList.toggle('anchor__status--alarm', Boolean(a) && (s.status === 'dragging' || s.status === 'no-signal'));
    const sounding = Boolean(a) && active && s.alarm;
    alarm.hidden = !sounding;
    alarmText.textContent = a ? anchorLine(s, a.radiusM) : '';
    if (sounding) siren.start();
    else siren.stop();
    if (a) mark.show(a.lat, a.lon, a.radiusM, sounding);
    else mark.hide();
    // Speak a change of state once, not at every fix
    const key = a ? s.status : null;
    if (key && key !== lastAnnounced && (key === 'dragging' || key === 'no-signal')) ctx.announce(anchorLine(s, a!.radiusM));
    lastAnnounced = key;

    const st = log.stats;
    record.setAttribute('aria-pressed', String(log.recording));
    record.textContent = log.recording ? 'Arrêter l’enregistrement' : log.points.length ? 'Reprendre l’enregistrement' : 'Enregistrer la trace';
    record.disabled = !log.recording && !live.state.fix;
    exportLink.hidden = wipe.hidden = log.points.length === 0;
    const since = log.points.length ? ` depuis ${timeFmt.format(log.points[0].t)}` : '';
    logStatus.textContent = log.points.length
      ? `${log.recording ? 'Enregistrement en cours' : 'Trace enregistrée'}${since} : ${nf.format(st.distanceKm / KM_PER_NM)} NM en ${duration(st.durationMs)}, ${log.points.length} points.${log.full ? ' Journal plein : exportez puis effacez.' : ''}`
      : 'Aucune trace enregistrée.';
  }

  function refresh() {
    const want = Boolean(watch.anchor) && live.state.status !== 'off';
    if (want && ticker === null) ticker = window.setInterval(() => {
      watch.tick(Date.now());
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
      if (watch.anchor) watch.update(s.fix, Date.now());
      log.add(s.fix);
    }
    if (s.status === 'off') siren.stop();
    refresh();
  });
  // The last points must survive a closed tab
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') log.save();
  });
  window.addEventListener('pagehide', () => log.save());
  return root;
}
