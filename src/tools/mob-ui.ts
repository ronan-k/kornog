/**
 * « Homme à la mer »: the button of every screen used under way, and the full screen it opens. The
 * mark outlives a reload and a closed screen (it then stays on a bar): only the long press on
 * « Terminer » ends it. The call comes first on the screen, before any figure.
 */
import '../styles/mob.css';
import { L, LANG, LOCALE } from '../i18n';
import * as maplibregl from 'maplibre-gl';
import type { AppContext } from '../app';
import { KN_PER_MS } from '../data/units';
import { h, icon } from '../ui/dom';
import { createHoldButton } from '../ui/hold-button';
import { ICONS } from '../ui/icons';
import { createBoatFields, loadBoat } from './boat-id';
import { putMark } from './log-marks';
import { ageText, COARSE_M, distanceText, fallErrorM, formatDm, lateBy, loadMob, markMob, mobReadout, saveMob, sinceText, takeAfter, withFix, type MobState } from './mob';
import { distressCall, type CallLang } from './mob-words';
import type { Fix, LivePosition, LiveState } from './position';

const MOB_ICON = '<circle cx="12" cy="7" r="3"/><path d="M12 10v4M12 12l-5-3M12 12l5-3"/><path d="M2 17c2.5 0 2.5-2 5-2s2.5 2 5 2 2.5-2 5-2 2.5 2 5 2"/><path d="M2 21c2.5 0 2.5-2 5-2s2.5 2 5 2 2.5-2 5-2 2.5 2 5 2"/>';
const ARROW = '<path d="M12 2l7 19-7-5-7 5z" fill="currentColor"/>';
const TITLE = L('Homme à la mer', 'Man overboard');

const clock = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
const degrees = (deg: number) => `${String(Math.round(deg) % 360).padStart(3, '0')}°`;
const metres = (m: number) => `± ${Math.max(1, Math.round(m))} m`;

/** « 90° sur tribord », « Droit devant ». */
export function sideText(relative: number): string {
  const a = Math.round(Math.abs(relative));
  if (a < 10) return L('Droit devant', 'Dead ahead');
  if (a > 170) return L('Droit derrière', 'Dead astern');
  return relative > 0 ? L(`${a}° sur tribord`, `${a}° to starboard`) : L(`${a}° sur bâbord`, `${a}° to port`);
}

/** How good the marked place is. */
export function markText(m: MobState): string {
  if (!m.fix) return L('Dès qu’une position arrive, elle est marquée ici.', 'As soon as a position comes, it is marked here.');
  const radius = fallErrorM(m);
  const error = `± ${distanceText(Math.max(1, radius))}`;
  const gap = ageText(Math.abs(m.atMs - m.fix.t));
  // Where the boat was by then: no figure of error would make it the place of the fall
  if (lateBy(m.atMs, m.fix.t)) {
    const at = clock.format(m.fix.t);
    return L(`Position du bateau à ${at}, ${gap} après l’appui : pas le lieu de la chute.`, `Position of the boat at ${at}, ${gap} after the press: not the place of the fall.`);
  }
  const where = !m.stale ? L(`Position au moment de l’appui, ${error}.`, `Position when the button was pressed, ${error}.`) : m.fix.t <= m.atMs ? L(`Dernière position connue, ${gap} avant l’appui, ${error}.`, `Last known position, ${gap} before the press, ${error}.`) : L(`Position du bateau ${gap} après l’appui, ${error}.`, `Position of the boat ${gap} after the press, ${error}.`);
  return `${where}${radius > COARSE_M ? L(' Peu précise : cherchez autour.', ' Not accurate: search around it.') : ''}`;
}

/** A mark never ended this long ago is that of another event: it stays in the logbook, the new fall is marked. */
const FORGOTTEN_MS = 6 * 3_600_000;

export class MobControl {
  private state: MobState | null = loadMob();
  private kept = true;
  private live_: LiveState;
  /** The last position seen, kept when the GPS is turned off. */
  private held: Fix | null = null;
  /** The speed at that position, m/s. */
  private heldSpeed: number | null = null;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private marker: maplibregl.Marker | null = null;
  private lang: CallLang = LANG;
  private r: Record<string, HTMLElement> = {};
  private callKey = '';
  private dialog: HTMLDialogElement;
  private bar: HTMLButtonElement;
  /** The button over the map, for when no screen under way carries its own. */
  private floating: HTMLButtonElement;

  /** What fills the screen gives it back to the map: each screen used under way adds its own way. */
  readonly frees = new Set<() => void>();
  /** The boat was followed before « Carte »: it is again at the end. */
  private follow = false;
  /** How many places the map is framed on; null when it is not. */
  private framed: number | null = null;

  constructor(private ctx: AppContext, private live: LivePosition) {
    this.live_ = live.state;
    this.dialog = this.build();
    this.bar = h('button.mob-bar', { type: 'button', hidden: true, 'data-testid': 'mob-bar', onclick: () => this.show() });
    this.floating = this.button('mob-float');
    this.floating.hidden = true;
    document.body.append(this.floating, this.bar);
    // Their height goes with the size of the text: what stands beside them makes room for it
    if (typeof ResizeObserver !== 'undefined') {
      const sizes = new ResizeObserver(() => {
        const { style } = document.documentElement;
        style.setProperty('--mob-bar-h', `${this.bar.offsetHeight}px`);
        if (!this.floating.offsetHeight) return;
        style.setProperty('--mob-float-h', `${this.floating.offsetHeight}px`);
        style.setProperty('--mob-float-w', `${this.floating.offsetWidth}px`);
      });
      sizes.observe(this.bar);
      sizes.observe(this.floating);
    }
    // Escape, Back: the screen closes, the mark stays
    this.dialog.addEventListener('close', () => {
      // Opened again before the event came
      if (!this.dialog.open) this.dialog.remove();
      this.render();
    });
    live.subscribe((s) => this.onLive(s));
    if (this.state) {
      this.watch();
      this.show();
    }
  }

  get active(): boolean {
    return this.state !== null;
  }

  /** A button for a screen used under way. */
  button(cls = ''): HTMLButtonElement {
    return createHoldButton({
      label: TITLE,
      name: L('Homme à la mer : garder appuyé une seconde', 'Man overboard: keep pressing for one second'),
      confirm: L('Confirmer : homme à la mer', 'Confirm: man overboard'),
      icon: MOB_ICON,
      class: `mob-btn ${cls}`.trim(),
      testid: 'mob-button',
      announce: this.ctx.announce,
      onHold: (at) => this.mark(at)
    });
  }

  private mark(pressMs: number): void {
    // Pressed again: the first place is the one that counts, unless that mark was forgotten long ago
    if (this.state && pressMs - this.state.atMs < FORGOTTEN_MS) return this.show();
    if (this.state) this.keep(pressMs);
    this.state = markMob(pressMs, this.live_.fix ?? this.held, this.heldSpeed);
    this.keep();
    try {
      navigator.vibrate?.([300, 100, 300]);
    } catch {
      // not supported
    }
    this.watch();
    this.show();
    this.ctx.announce(L('Homme à la mer marqué. Appelez sur la VHF, canal 16.', 'Man overboard marked. Call on VHF channel 16.'));
  }

  /** The GPS and the screen stay on as long as someone is in the water. */
  private watch(): void {
    if (this.live_.status === 'off' || this.live_.status === 'error') this.live.start();
    void this.live.setWakeLock(true);
    clearInterval(this.ticker);
    this.ticker = setInterval(() => this.render(), 1000);
    this.drawPlace();
  }

  private keep(endedAt: number | null = null): void {
    const m = this.state!;
    this.kept = saveMob(endedAt === null ? m : null);
    putMark({ kind: 'mob', atMs: m.atMs, endedAt, lat: m.fix?.lat ?? null, lon: m.fix?.lon ?? null, stale: m.stale, fixMs: m.fix?.t ?? null });
  }

  private end(): void {
    if (!this.state) return;
    this.keep(Date.now());
    this.state = null;
    clearInterval(this.ticker);
    this.marker?.remove();
    this.marker = null;
    this.dialog.close();
    if (this.framed !== null) this.letGo();
    delete document.documentElement.dataset.mobMap;
    if (this.follow && this.live.state.status !== 'off') this.live.setFollowing(true);
    this.follow = false;
    this.render();
    if (document.documentElement.dataset.navigating !== 'on') void this.live.setWakeLock(false);
    this.ctx.announce(L('Homme à la mer terminé. L’événement est dans le journal de bord.', 'Man overboard ended. The event is in the logbook.'));
  }

  private onLive(s: LiveState): void {
    this.live_ = s;
    if (s.fix && s.fix !== this.held) {
      this.held = s.fix;
      this.heldSpeed = s.motion?.sogKt == null ? null : s.motion.sogKt / KN_PER_MS;
      const next = this.state && withFix(this.state, s.fix, this.heldSpeed, Date.now());
      if (next && next !== this.state) this.replace(next);
    }
    this.frame();
    this.render();
  }

  private replace(next: MobState): void {
    this.state = next;
    this.keep();
    this.drawPlace();
    this.render();
  }

  private show(): void {
    if (!this.dialog.open) {
      // The colours of the screen it was opened from: a white flash at night blinds the crew
      this.setNight(document.querySelector(['.cockpit', '.nav-hud', '.race'].map((c) => `${c}[data-night="true"]:not([hidden])`).join(', ')) !== null);
      // In the page only while it is open: its texts are nobody else's
      document.body.append(this.dialog);
      this.dialog.showModal();
      this.r.title.focus({ preventScroll: true });
    }
    this.render();
  }

  private setNight(on: boolean): void {
    this.dialog.dataset.night = this.bar.dataset.night = String(on);
    this.r.night.setAttribute('aria-pressed', String(on));
  }

  /* ---------------------------------------------------------------- map */

  private drawPlace(): void {
    const { map } = this.ctx;
    const at = this.state?.fix;
    if (!map || !at) return;
    this.marker ??= new maplibregl.Marker({ element: h('div.mob-mark', { role: 'img', 'aria-label': TITLE }, icon(MOB_ICON)), anchor: 'center' }).setLngLat([at.lon, at.lat]).addTo(map);
    this.marker.setLngLat([at.lon, at.lat]);
  }

  /** The map itself, whatever filled the screen before, with the mark and the boat on it. */
  private showMap(): void {
    this.dialog.close();
    const { framing, state } = this.live;
    if (!framing) return;
    for (const free of this.frees) free();
    // The sheets and the race step aside until the end (mob.css)
    document.documentElement.dataset.mobMap = '';
    // A boat not found yet would be followed once it is
    this.follow ||= state.following || !state.fix;
    if (state.following) this.live.setFollowing(false);
    this.framed = 0;
    this.frame();
  }

  /** The mark and the boat stay in sight as it moves, until a hand moves the map. */
  private frame(): void {
    const { framing } = this.live;
    if (!framing || this.framed === null) return;
    // « Suivre » pressed meanwhile
    if (framing.active && this.live.state.following) return this.letGo();
    const places = [this.state?.fix, this.live.state.fix].filter((p) => p != null);
    if (!places.length) return;
    if (places.length > this.framed) framing.show(places);
    else framing.keep(places);
    this.framed = places.length;
  }

  private letGo(): void {
    this.framed = null;
    this.live.framing?.end();
  }

  /* ---------------------------------------------------------------- screen */

  private render(): void {
    const m = this.state;
    this.floating.hidden = this.live_.status === 'off' || m !== null;
    this.bar.hidden = !m || this.dialog.open;
    if (!m) return;
    const now = Date.now();
    const fix = this.live_.fix ?? this.held;
    const w = mobReadout(m, { fix, motion: this.live_.motion }, now);
    const { r } = this;
    const text = (k: string, v: string) => {
      if (r[k].textContent !== v) r[k].textContent = v;
    };
    const since = sinceText(now - m.atMs);
    const bearing = w.bearing === null ? '—' : degrees(w.bearing);
    const distance = w.distM === null ? '—' : distanceText(w.distM);
    text('since', since);
    text('bearing', bearing);
    text('distance', distance);
    r.dial.dataset.from = w.bearing === null ? 'none' : w.relative === null ? 'north' : 'course';
    r.dial.style.setProperty('--to', `${w.relative ?? w.bearing ?? 0}deg`);
    text('side', this.sideLine(m, w));
    // The state of the boat's own position
    r.fix.dataset.bad = String(w.silent || (fix?.accuracy ?? 0) > COARSE_M);
    text('fix', !fix ? this.live_.status === 'error' ? L('Le téléphone ne donne pas la position : lisez-la sur le GPS du bord.', 'The phone gives no position: read it on the boat’s GPS.') : L('Pas encore de position GPS du bateau.', 'No GPS position of the boat yet.') : w.silent ? L(`GPS muet depuis ${ageText(w.fixAgeMs!)}.`, `GPS silent for ${ageText(w.fixAgeMs!)}.`) + (w.last ? L(` À ce moment-là : marque au ${degrees(w.last.bearing)}, à ${distanceText(w.last.distM)}.`, ` At that moment: mark at ${degrees(w.last.bearing)}, ${distanceText(w.last.distM)} away.`) : '') : L(`GPS du bateau : ${metres(fix.accuracy)}, il y a ${ageText(w.fixAgeMs!)}.`, `The boat’s GPS: ${metres(fix.accuracy)}, ${ageText(w.fixAgeMs!)} ago.`));
    r.restart.hidden = this.live_.status !== 'off' && this.live_.status !== 'error';
    // The place
    const dm = m.fix ? formatDm(m.fix.lat, m.fix.lon) : null;
    text('lat', dm ? dm.lat : L('Aucune position GPS connue', 'No GPS position known'));
    text('lon', dm ? dm.lon : '');
    text('mark', !m.fix && this.live_.status === 'error' ? L('Aucune marque : notez l’heure et la position du bord.', 'No mark: write down the time and the boat’s position.') : markText(m));
    text('drift', !m.stale && fallErrorM(m) <= COARSE_M ? L('La marque est le lieu de la chute : la personne dérive avec le courant et le vent.', 'The mark is the place of the fall: the person drifts with the stream and the wind.') : L('La personne dérive avec le courant et le vent.', 'The person drifts with the stream and the wind.'));
    r.after.hidden = !m.after;
    if (m.after) {
      const gap = ageText(Math.abs(m.after.t - m.atMs));
      const late = m.after.t >= m.atMs;
      text('after', L(`Marquer plutôt la position lue ${gap} ${late ? 'après' : 'avant'} l’appui`, `Mark the position read ${gap} ${late ? 'after' : 'before'} the press instead`));
    }
    r.unsaved.hidden = this.kept;
    this.renderCall(m);
    if (!this.bar.hidden) this.bar.replaceChildren(icon(MOB_ICON), h('strong', null, TITLE), h('span', null, `${since} · ${bearing} · ${distance}`), h('span.mob-bar__back', null, L('Revenir', 'Return')));
  }

  private sideLine(m: MobState, w: ReturnType<typeof mobReadout>): string {
    if (!m.fix) return L('Aucune place marquée pour l’instant', 'No place marked yet');
    if (w.unplaced) return L('Lieu de la chute inconnu : pas de direction', 'Place of the fall unknown: no direction');
    if (w.silent && w.fixAgeMs !== null) return L('Direction et distance inconnues', 'Direction and distance unknown');
    if (w.coarse) return L('Position trop imprécise pour une direction', 'Position not accurate enough for a direction');
    if (w.near && fallErrorM(m) > COARSE_M) return L('Vous êtes à la marque : la chute a pu avoir lieu plus loin', 'You are at the mark: the fall may have been farther away');
    if (w.near) return L('Tout près, dans l’erreur du GPS : cherchez des yeux', 'Very close, within the GPS error: look around you');
    if (w.bearing === null) return L('Direction inconnue sans position récente du bateau', 'Direction unknown without a recent position of the boat');
    return w.relative === null ? L('Flèche depuis le nord : cap du bateau inconnu', 'Arrow from north: the boat’s course is not known') : sideText(w.relative);
  }

  private renderCall(m: MobState): void {
    const boat = loadBoat();
    const key = JSON.stringify([this.lang, boat, m.fix, m.stale]);
    if (key === this.callKey) return;
    this.callKey = key;
    for (const k of ['fr', 'en'] as const) this.r[k].setAttribute('aria-pressed', String(k === this.lang));
    this.r.call.lang = this.lang;
    this.r.call.replaceChildren(...distressCall(this.lang, boat, m).map((line) => h('li', null, line)));
  }

  private build(): HTMLDialogElement {
    const { r } = this;
    const el = (k: string, tag: 'p' | 'span', cls: string, testid?: string) => (r[k] = h(`${tag}.${cls}`, { 'data-testid': testid }));
    const button = (k: string, label: string, onclick: () => void, ic?: string) => (r[k] = h('button.mob__btn', { type: 'button', onclick }, ic ? icon(ic) : null, h('span', null, label)));
    const speak = (lang: CallLang, label: string) => {
      const b = button(lang, label, () => {
        this.lang = lang;
        this.render();
      });
      b.lang = lang;
      return b;
    };
    r.title = h('h2.mob__title', { tabindex: '-1' }, TITLE);
    r.dial = h('div.mob__dial', { 'aria-hidden': 'true' }, h('span.mob__north', null, 'N'), icon(ARROW));
    r.after = h('button.mob__btn', { type: 'button', hidden: true, onclick: () => this.state && this.replace(takeAfter(this.state)) });
    r.unsaved = h('p.mob__warn', { hidden: true, role: 'alert' }, L('Cet appareil ne garde pas la marque : notez la position, ne fermez pas Kornog.', 'This device does not keep the mark: write the position down, do not close Kornog.'));
    r.call = h('ol.mob__call', { 'data-testid': 'mob-call' });
    const tel = (n: string, label: string) => h('a.mob__btn', { href: `tel:${n}` }, h('strong', null, n), h('span', null, label));
    const hold = createHoldButton({
      label: L('Terminer : garder appuyé', 'End: keep pressing'),
      confirm: L('Confirmer : personne à bord, terminer', 'Confirm: person back on board, end'),
      class: 'mob__btn mob__end',
      testid: 'mob-end',
      holdMs: 1500,
      announce: this.ctx.announce,
      onHold: () => this.end()
    });
    return h(
      'dialog.mob',
      { 'aria-label': TITLE, 'data-testid': 'mob', 'data-night': 'false' },
      h('header.mob__head', null, r.title, h('span', null, h('span.sr-only', null, L('Depuis ', 'For ')), el('since', 'span', 'mob__clock', 'mob-since'))),
      h(
        'div.mob__body',
        null,
        h('p.mob__first', null, h('strong', null, L('Appelez d’abord : VHF, canal 16.', 'Call first: VHF, channel 16.')), L(' VHF ASN : gardez DISTRESS appuyé jusqu’à l’envoi, puis parlez sur le 16 après 15 secondes. Quelqu’un ne quitte jamais la personne des yeux.', ' DSC radio: hold DISTRESS until the alert is sent, then speak on 16 after 15 seconds. Someone never takes their eyes off the person.')),
        h(
          'section.mob__way',
          { 'aria-label': L('Retour vers la personne', 'Way back to the person') },
          r.dial,
          h('div.mob__figure', null, h('span.mob__label', null, L('Relèvement', 'Bearing')), el('bearing', 'span', 'mob__big', 'mob-bearing')),
          h('div.mob__figure', null, h('span.mob__label', null, L('Distance', 'Distance')), el('distance', 'span', 'mob__big', 'mob-distance')),
          el('side', 'p', 'mob__side', 'mob-side'),
          el('fix', 'p', 'mob__fix', 'mob-fix'),
          button('restart', L('Relancer le GPS', 'Start the GPS again'), () => this.live.start(), ICONS.locate)
        ),
        h('section.mob__place', { 'aria-label': L('Position marquée', 'Marked position') }, h('p.mob__position', { 'data-testid': 'mob-position' }, el('lat', 'span', 'mob__dm'), ' ', el('lon', 'span', 'mob__dm')), el('mark', 'p', 'mob__note', 'mob-mark'), r.after, r.unsaved),
        h(
          'section.mob__say',
          { 'aria-label': L('Mots à dire sur la VHF', 'Words to say on the VHF') },
          h('div.mob__sayhead', null, h('h3', null, L('À dire sur le canal 16', 'To say on channel 16')), h('div.mob__langs', null, speak('fr', 'Français'), speak('en', 'English'))),
          r.call,
          h('p.mob__note', null, L('Relâchez le bouton du micro et écoutez. Répétez jusqu’à ce qu’on réponde.', 'Release the microphone button and listen. Repeat until someone answers.'))
        ),
        h('section.mob__phones', { 'aria-label': L('Par téléphone', 'By phone') }, h('p.mob__note', null, L('Sans VHF seulement : le téléphone n’alerte pas les bateaux autour.', 'Only without a VHF: the phone does not alert the boats around.')), tel('196', L('secours en mer, France', 'sea rescue, France')), tel('112', L('ailleurs en Europe', 'elsewhere in Europe'))),
        el('drift', 'p', 'mob__note', 'mob-drift'),
        createBoatFields(() => this.render())
      ),
      h('footer.mob__foot', null, button('map', this.ctx.map ? L('Carte', 'Map') : L('Réduire', 'Minimise'), () => this.showMap(), this.ctx.map ? ICONS.map : ICONS.chevron), button('night', L('Nuit', 'Night'), () => this.setNight(this.dialog.dataset.night !== 'true'), ICONS.moon), hold)
    );
  }
}
