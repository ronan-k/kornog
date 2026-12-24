/**
 * Start screen. The clock band flies the flags that should be up at this moment; under it the time
 * rail places the boat between « late » and « early », its marker as wide as the GPS is unsure.
 */
import { L } from '../i18n';
import { advancedFold, differing } from '../ui/advanced';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import type { LineEndId } from './line';
import { rad as toRadians } from '../tools/geo';
import { bearingOf, MS_PER_KN, polar, toLocal } from './plane';
import { courseName, hasTwoEnds, markTarget, midpoint } from './course';
import { OLD_WIND_MS, type Snapshot } from './session';
import { formatClock, nextOfficial, sequenceMinutes, syncTarget } from './timer';
import { button, choice, dayTime, deg3, duration, holdButton, minutesInWords, note, num, readout, since, stepper, svg, type Tone } from './ui-parts';
import { emptyRace } from './store';
import { startSentence } from './ui-gun';
import { createRelay, relayReason } from './ui-relay';
import { canVibrate } from './ui-sound';
import type { RaceUi, RaceView, ViewId } from './ui-types';

const END_NAMES: Record<LineEndId, string> = { pin: L('Bouée', 'Pin end'), committee: L('Comité', 'Committee boat') };
/** Seconds from the middle of the rail to its ends. */
const RAIL_S = 30;
/** Under this a phone does not know where the boat goes, knots. */
const STOPPED_KN = 0.8;
/** No committee lays a line this far from square to the wind: an end or the wind is wrong. */
const SKEWED_DEG = 40;

/** Class flag and preparatory flag, drawn when they should be flying. */
function flags(): { el: HTMLElement; set: (cls: boolean, prep: boolean) => void } {
  const cls = svg('svg', { viewBox: '0 0 30 22', class: 'race-flag race-flag--class', role: 'img', 'aria-label': L('Pavillon de classe envoyé', 'Class flag displayed') }, svg('rect', { width: 30, height: 22, class: 'race-flag__field' }), svg('circle', { cx: 15, cy: 11, r: 6, class: 'race-flag__disc' }));
  const prep = svg('svg', { viewBox: '0 0 30 22', class: 'race-flag race-flag--prep', role: 'img', 'aria-label': L('Pavillon préparatoire envoyé', 'Preparatory flag displayed') }, svg('rect', { width: 30, height: 22, class: 'race-flag__field' }), svg('rect', { x: 9, y: 6, width: 12, height: 10, class: 'race-flag__centre' }));
  return {
    el: h('div.race-flags', null, cls, prep),
    set(c, p) {
      cls.classList.toggle('is-down', !c);
      prep.classList.toggle('is-down', !p);
      cls.setAttribute('aria-hidden', String(!c));
      prep.setAttribute('aria-hidden', String(!p));
    }
  };
}

const SIGNALS: Record<number, string> = { 300: L('Avertissement', 'Warning signal'), 240: L('Préparatoire', 'Preparatory signal'), 60: L('Une minute', 'One-minute signal'), 0: L('Départ', 'Start') };

export function createStartView(ui: RaceUi): RaceView {
  const { session } = ui;

  /* ---------- clock band ---------- */
  const clock = h('p.race-clock', { role: 'timer', 'data-testid': 'race-clock', 'aria-live': 'off' });
  const hoist = flags();
  const next = h('p.race-next', { 'data-testid': 'race-next' });
  const band = h('div.race-band', null, hoist.el, clock, next);

  /* ---------- sequence controls ---------- */
  const seq = choice(L('Procédure de départ', 'Starting sequence'), [['5410', '5-4-1-0'], ['3210', '3-2-1-0'], ['free', L('Libre', 'Custom')]], () => session.data.timer.sequence, (v) => session.choose(v));
  const free = stepper({ label: L('Durée', 'Duration'), get: () => session.data.timer.freeMin, set: (v) => session.choose('free', v), step: 1, min: 1, max: 60, format: (v) => `${v} min` });
  const go = button(L('Lancer au signal', 'Start timer on the signal'), () => {
    ui.sound.unlock();
    session.start();
    const lasts = minutesInWords(sequenceMinutes(session.data.timer.sequence, session.data.timer.freeMin));
    ui.say(L(`Compte à rebours lancé, ${lasts}.`, `Countdown started, ${lasts}.`));
  }, { cls: 'race-btn--main', testId: 'race-go' });

  /* ---------- the hour the committee announced ---------- */
  const hour = h('input.race-input.race-hour__time', {
    type: 'time',
    'data-testid': 'race-hour',
    'aria-label': L('Heure du départ annoncée', 'Announced start time'),
    onchange: () => {
      const [hh, mm] = hour.value.split(':').map(Number);
      if (!hour.value || !Number.isFinite(hh) || !Number.isFinite(mm)) return ui.plan(null);
      // The day already planned stays; an hour gone by is the next day's
      const now = Date.now();
      const d = new Date(Math.max(now, session.data.plannedAt ?? 0));
      d.setHours(hh, mm, 0, 0);
      if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      ui.plan(d.getTime());
    }
  });
  const countTo = button('', () => {
    ui.sound.unlock();
    if (session.startPlanned()) ui.say(L('Compte à rebours lancé. Calez-le sur les pavillons.', 'Countdown started. Sync it to the flags.'));
    else ui.say(L('Cette heure est passée.', 'That time has passed.'));
  }, { testId: 'race-count-to' });
  const announced = h('div.race-hour', null, h('span.race-step__label', null, L('Départ annoncé à', 'Start announced for')), h('div.race-hour__row', null, hour, countTo));

  /* ---------- what is ready ---------- */
  const readyRow = (label: string, id: ViewId, testId: string) => {
    const value = h('span.race-ready__value');
    const b = h('button.race-ready__row', { type: 'button', 'data-testid': testId, onclick: () => ui.show(id) }, h('strong', null, label), value, icon(ICONS.chevron));
    return {
      b,
      set(text: string, ok: boolean) {
        value.textContent = text;
        b.dataset.ok = String(ok);
      }
    };
  };
  const ready = { wind: readyRow(L('Vent', 'Wind'), 'wind', 'race-prepare'), course: readyRow(L('Parcours', 'Course'), 'course', 'race-ready-course'), boat: readyRow(L('Bateau', 'Boat'), 'leg', 'race-ready-boat') };
  const idle = h('div.race-controls', null, seq.el, free.el, go, announced, h('div.race-ready', { role: 'group', 'aria-label': L('Préparer la course', 'Prepare the race') }, ready.wind.b, ready.course.b, ready.boat.b));

  function paintReady(): void {
    const w = session.data.wind;
    ready.wind.set(!w ? L('inconnu', 'unknown') : `${deg3(w.twd)}${w.twsKn === null ? '' : L(`, ${num(w.twsKn)} nd`, `, ${num(w.twsKn)} kn`)}${w.source === 'forecast' ? L(', prévision', ', forecast') : ''}`, w !== null);
    const { name, marks } = session.data.course;
    const missing = marks.filter((m) => !markTarget(m) || (hasTwoEnds(m.kind) && !(m.at && m.at2))).length;
    const count = L(`${marks.length} marque${marks.length > 1 ? 's' : ''}`, `${marks.length} mark${marks.length > 1 ? 's' : ''}`);
    ready.course.set(!marks.length ? L('à poser', 'to be laid') : missing ? L(`${missing} marque${missing > 1 ? 's' : ''} à placer`, `${missing} mark${missing > 1 ? 's' : ''} to be placed`) : name ? `${courseName(name)}, ${count}` : count, marks.length > 0 && !missing);
    const { laid } = session.data;
    if (w && laid && !missing && relayReason(session.data) === 'wind') ready.course.set(L(`posé sur ${deg3(laid.twd!)}, vent actuel ${deg3(w.twd)}`, `laid on ${deg3(laid.twd!)}, wind now ${deg3(w.twd)}`), false);
    ready.boat.set(ui.boatName(), true);
    const { plannedAt } = session.data;
    const ahead = plannedAt !== null && plannedAt > Date.now();
    if (document.activeElement !== hour) hour.value = ahead ? new Date(plannedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
    countTo.disabled = !ahead;
    countTo.textContent = ahead ? L(`Décompter jusqu’à ${dayTime(plannedAt)}`, `Count down to ${dayTime(plannedAt)}`) : L('Décompter', 'Count down');
  }
  const sync = button('', () => {
    const m = syncTarget(session.data.timer, Date.now());
    ui.sound.unlock();
    session.sync();
    if (m !== null) ui.say(L(`Calé à ${minutesInWords(m)}.`, `Synced to ${minutesInWords(m)}.`));
  }, { cls: 'race-btn--main', testId: 'race-sync' });
  const counting = h('div.race-controls.race-controls--count', null, button('−1 min', () => session.shiftMinutes(-1), { aria: L('Une minute de moins', 'One minute less') }), sync, button('+1 min', () => session.shiftMinutes(1), { aria: L('Une minute de plus', 'One minute more') }));
  const restart = holdButton(L('Relancer', 'Restart'), () => {
    ui.sound.unlock();
    session.start();
    ui.say(L('Procédure relancée.', 'Starting sequence restarted.'));
  }, 'race-restart');
  const stop = holdButton(L('Arrêter', 'Stop'), () => {
    session.cancel();
    ui.say(L('Compte à rebours arrêté.', 'Countdown stopped.'));
  }, 'race-cancel');
  const finish = holdButton(L('Arrivée', 'Finish'), () => session.finish(), 'race-finish');
  const running = h('div.race-controls.race-controls--pair', null, restart, finish, stop);
  const mute = button(L('Le son est coupé : toucher pour l’activer', 'Sound is off: tap to turn it on'), () => ui.sound.unlock(), { cls: 'race-btn--warn' });

  /* ---------- time rail ---------- */
  const burn = h('span.race-rail__value', { 'data-testid': 'race-burn' });
  const verdict = h('span.race-rail__verdict', { 'data-testid': 'race-verdict' });
  const marker = h('span.race-rail__marker');
  const rail = h(
    'div.race-rail',
    null,
    h('div.race-rail__head', null, verdict, burn),
    h('div.race-rail__track', { 'aria-hidden': 'true' }, h('span.race-rail__zero'), marker),
    h('div.race-rail__ends', { 'aria-hidden': 'true' }, h('span', null, L('en retard', 'late')), h('span', null, L('pile', 'on time')), h('span', null, L('en avance', 'early')))
  );

  /* ---------- the line, drawn wind up ---------- */
  const scene = svg('svg', { viewBox: '-180 -60 360 160', class: 'race-scene', role: 'img', 'aria-label': L('Ligne de départ, vent en haut', 'Start line, wind at the top') });
  const pingButton = (end: LineEndId) => {
    const b = button('', () => {
      if (session.ping(end)) {
        ui.say(end === 'pin' ? L('Bouée enregistrée.', 'Pin end saved.') : L('Comité enregistré.', 'Committee boat end saved.'));
        navigator.vibrate?.(80);
      } else ui.say(L('Pas de position GPS récente : approchez-vous d’une vue dégagée du ciel.', 'No recent GPS position: move to where the sky is clear.'));
    }, { cls: `race-ping race-ping--${end}`, testId: `race-ping-${end}` });
    return b;
  };
  const pings = { pin: pingButton('pin'), committee: pingButton('committee') };
  const bias = h('p.race-bias', { 'data-testid': 'race-bias', role: 'status' });
  /** The line whose ends the sailor said are right: a committee boat may well lie to port. */
  let meant = '';
  const lineKey = () => JSON.stringify(session.data.line);
  const swapped = h(
    'div.race-alert',
    { hidden: true, 'data-testid': 'race-swapped' },
    h('span', null, L('Bouée et comité inversés ? Vue vers le premier bord, la bouée est à droite.', 'Pin and committee boat swapped? Looking up the first leg, the pin is on the right.')),
    h('div.race-row', null, button(L('Les échanger', 'Swap them'), () => session.swapEnds(), { testId: 'race-swap' }), button(L('C’est bien ça', 'That is right'), () => {
      meant = lineKey();
      swapped.hidden = true;
    }, { testId: 'race-swap-no' }))
  );
  const relay = createRelay(ui, () => session.layAgain());
  const line = h('div.race-lineup', null, relay.el, swapped, bias, h('div.race-lineup__scene', null, scene, pings.pin, pings.committee));

  const dist = readout(L('Étrave à la ligne', 'Bow to the line'), 'race-dist');
  const time = readout(L('Temps à la ligne', 'Time to the line'), 'race-time');
  const length = readout(L('Longueur', 'Line length'), 'race-length');
  const speed = readout(L('Vitesse fond', 'Speed over ground'), 'race-sog');
  const grid = h('div.race-grid', null, dist.el, time.el);
  const more = h('div.race-grid', null, length.el, speed.el);

  /* ---------- settings ---------- */
  const bow = stepper({ label: L('Du téléphone à l’étrave', 'From the phone to the bow'), get: () => session.data.settings.bowM, set: (v) => session.setSetting('bowM', v), step: 1, min: 0, max: 30, format: (v) => `${v} m` });
  const toggle = (label: string, key: 'sound' | 'vibrate') => {
    const b = button(label, () => {
      session.setSetting(key, !session.data.settings[key]);
      if (key === 'sound') ui.sound.unlock();
    }, { pressed: session.data.settings[key] });
    return { b, sync: () => b.setAttribute('aria-pressed', String(session.data.settings[key])) };
  };
  const sound = toggle(L('Son', 'Sound'), 'sound');
  const buzz = toggle(L('Vibreur', 'Vibration'), 'vibrate');
  const place = button(L('Placer les deux bouts sur la carte', 'Place both ends on the map'), () => {
    let first = true;
    ui.pick(L('Touchez la bouée, puis le comité.', 'Tap the pin end, then the committee boat end.'), (p) => {
      session.placeEnd(first ? 'pin' : 'committee', p);
      const more = first;
      first = false;
      return more;
    });
  }, { testId: 'race-place-line' });
  const erase = holdButton(L('Effacer la ligne', 'Clear the line'), () => session.clearLine());
  const lineRow = h('div.race-row', null, ui.hasMap ? place : null, erase);
  /** Over the line or not depends on it: said, its setting being folded. */
  const bowNote = h('p.race-note', { 'data-testid': 'race-bow' });
  const { settings: usual } = emptyRace();
  const settings = advancedFold(
    {
      testid: 'race-start-advanced',
      changed: () => differing(session.data.settings, usual, ['bowM', 'sound', 'vibrate']),
      reset: () => {
        for (const k of ['bowM', 'sound', 'vibrate'] as const) session.setSetting(k, usual[k]);
      }
    },
    bow.el,
    h('div.race-row', null, sound.b, canVibrate() ? buzz.b : null, button(L('Tester le son', 'Test the sound'), () => (ui.sound.unlock(), ui.sound.play('signal', session.data.settings)))),
    canVibrate() ? null : note(L('Ce navigateur ne sait pas vibrer (c’est le cas de Safari sur iPhone) : comptez sur le son et l’écran.', 'This browser cannot vibrate (Safari on iPhone is one of them): rely on the sound and the screen.')),
    note(L('Le pavillon fait foi, pas le son (RCV 26) : calez le compte à rebours sur les signaux visuels du comité.', 'Times are taken from the flags, not the sound (RRS 26): sync the countdown to the race committee’s visual signals.')),
    note(L('Un GPS de téléphone se trompe de quelques mètres, soit souvent plus d’une demi-longueur : dans la marge affichée, seul le comité sait qui est au-dessus.', 'A phone GPS is a few metres out, often more than half a boat length: within the margin shown, only the race committee knows who is over the line.')),
    note(L('Pavillon X (rappel individuel, RCV 29.1) : il reste envoyé jusqu’au retour des bateaux concernés, quatre minutes au plus. Sous pavillon I, on revient par un prolongement de la ligne (RCV 30.1). Sous pavillon U ou noir, il n’est pas envoyé (RCV 30.3, 30.4).', 'Flag X (individual recall, RRS 29.1): it stays up until the boats concerned are back, four minutes at most. Under flag I, go back across an extension of the line (RRS 30.1). Under flag U or the black flag, it is not displayed (RRS 30.3, 30.4).'))
  );

  const rules = h('p.race-rules', null, L('Avant de courir, vérifiez dans l’avis de course et les instructions que cette aide électronique est autorisée (RCV 41, aide extérieure).', 'Before racing, check in the notice of race and the sailing instructions that this electronic aid is allowed (RRS 41, outside help).'));
  const el = h('div.race-view.race-view--start', null, h('div.race-start__main', null, band, idle, mute, counting, rail), h('div.race-start__line', null, grid, bowNote, line, lineRow, more), h('div.race-start__more', null, running, rules, settings.root));

  /* ---------------------------------------------------------------- readings */

  function drawScene(s: Snapshot): void {
    const l = session.line;
    const w = session.data.wind;
    const up = w?.twd ?? (s.geometry ? s.geometry.bearingDeg - 90 : 0);
    const nodes: SVGElement[] = [];
    // Wind arrow, always pointing down the screen
    if (w) nodes.push(svg('path', { d: 'M-160 -52 V-22 M-168 -31 L-160 -21 L-152 -31', class: 'race-scene__wind' }));
    scene.toggleAttribute('hidden', !l);
    if (l && s.geometry) {
      const mid = midpoint(l.pin, l.committee);
      // The whole line fits, however far it leans from square to the wind
      const lean = toRadians(s.geometry.bearingDeg - up);
      const half = Math.max(s.geometry.lengthM, 10) / 2;
      const scale = Math.min(115 / (half * Math.abs(Math.sin(lean)) + 1e-6), 55 / (half * Math.abs(Math.cos(lean)) + 1e-6));
      const at = (p: { lat: number; lon: number }) => {
        const v = toLocal(mid, p);
        const r = polar(bearingOf(v) - up, Math.hypot(v.x, v.y) * scale);
        return { x: r.x, y: 22 - r.y };
      };
      const [a, b] = [at(l.pin), at(l.committee)];
      const best = s.bias?.favoured;
      nodes.push(
        svg('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: 'race-scene__line' }),
        svg('circle', { cx: a.x, cy: a.y, r: best === 'pin' ? 11 : 7, class: `race-scene__end${best === 'pin' ? ' is-best' : ''}` }),
        svg('rect', { x: b.x - (best === 'committee' ? 11 : 7), y: b.y - (best === 'committee' ? 11 : 7), width: best === 'committee' ? 22 : 14, height: best === 'committee' ? 22 : 14, class: `race-scene__end${best === 'committee' ? ' is-best' : ''}` })
      );
      if (s.boat) {
        const p = at(s.boat);
        const x = Math.max(-168, Math.min(168, p.x));
        const y = Math.max(-46, Math.min(86, p.y));
        const off = x !== p.x || y !== p.y;
        if (!off) nodes.push(svg('circle', { cx: x, cy: y, r: Math.max(4, (s.accuracyM ?? 0) * scale), class: 'race-scene__error' }));
        nodes.push(
          s.cog === null ? svg('circle', { cx: x, cy: y, r: 7, class: 'race-scene__boat' }) : svg('path', { d: 'M0 -13 C6 -4 6 5 4 11 H-4 C-6 5 -6 -4 0 -13Z', transform: `translate(${x} ${y}) rotate(${s.cog - up})`, class: `race-scene__boat${off ? ' is-off' : ''}` })
        );
      }
    }
    scene.replaceChildren(...nodes);
  }

  function biasText(s: Snapshot): string {
    const { pin, committee } = session.data.line;
    if (!pin && !committee) return L('Passez à chaque bout de la ligne et touchez son bouton.', 'Go to each end of the line and tap its button.');
    if (!pin || !committee) return L(`Il manque ${pin ? 'le comité' : 'la bouée'}.`, `The ${pin ? 'committee boat end' : 'pin end'} is missing.`);
    const b = s.bias;
    if (!b) return L('Donnez le vent (onglet Vent) pour connaître le bon bout.', 'Enter the wind (Wind tab) to find the favoured end.');
    if (b.start === 'reach') return L('Premier bord au largue : le vent ne désigne pas de bon bout, regardez la marque.', 'The first leg is a reach: the wind favours neither end, look at the mark.');
    const margin = `±${num(b.sigmaDeg)}°`;
    const wind = session.data.wind!;
    const old = s.now - wind.at > OLD_WIND_MS ? L(`. Vent relevé ${since(wind.at, s.now)}`, `. Wind taken ${since(wind.at, s.now)}`) : '';
    if (b.favoured === 'neutral') return L(`Ligne neutre, à la précision près (${num(b.deg)}° ${margin})${old}`, `Neither end favoured, within accuracy (${num(b.deg)}° ${margin})${old}`);
    if (b.deg > SKEWED_DEG) return L(`Ligne à ${num(90 - b.deg)}° de l’axe du vent : vérifiez les deux bouts, ou le vent`, `Line ${num(90 - b.deg)}° from the wind axis: check both ends, or the wind`);
    return L(`${END_NAMES[b.favoured]} favorable de ${num(b.deg)}° ${margin}, ${num(b.gainM)} m gagnés${old}`, `${b.favoured === 'pin' ? 'Pin end' : 'Committee boat end'} favoured by ${num(b.deg)}° ${margin}, ${num(b.gainM)} m gained${old}`);
  }

  const VERDICTS: Record<string, [string, Tone]> = {
    over: [L('Au-dessus de la ligne', 'Over the line'), 'bad'],
    doubt: [L('Sur la ligne, à la précision du GPS', 'On the line, within GPS accuracy'), 'warn'],
    early: [L('À perdre', 'Time to burn'), 'warn'],
    'on-time': [L('Pile, à la précision près', 'On time, within accuracy'), 'good'],
    late: [L('En retard de', 'Late by'), 'plain'],
    away: [L('Cap hors de la ligne', 'Not heading for the line'), 'plain']
  };

  function drawRail(s: Snapshot): void {
    const st = s.status;
    const show = s.phase === 'countdown' && session.line !== null;
    // Over at the gun: said by the banner every screen shows
    rail.hidden = !show;
    if (!st) {
      rail.dataset.tone = 'plain';
      verdict.textContent = s.stale ? L('GPS muet', 'GPS silent') : L('En attente du GPS', 'Waiting for the GPS');
      burn.textContent = '';
      marker.hidden = true;
      return;
    }
    const [text, tone] = VERDICTS[st.state] ?? ['', 'plain'];
    rail.dataset.tone = tone;
    const past = st.state === 'doubt' ? s.toLine?.beyond : null;
    const stopped = st.state === 'away' && (s.cog === null || (s.sogKn ?? 0) < STOPPED_KN);
    verdict.textContent = stopped ? L('À l’arrêt', 'Stopped') : past ? L(`Hors de la ligne, ${past === 'pin' ? 'après la bouée' : 'après le comité'}`, `Outside the line, past the ${past === 'pin' ? 'pin end' : 'committee boat end'}`) : text;
    const sigma = Math.max(1, s.toLine?.sigmaS ?? 1);
    burn.textContent = st.burnS === null || st.state === 'over' || st.state === 'doubt' ? '' : `${duration(Math.abs(st.burnS))} ±${num(sigma)} s`;
    marker.hidden = st.burnS === null;
    if (st.burnS !== null) {
      const at = (v: number) => 50 + (Math.max(-RAIL_S, Math.min(RAIL_S, v)) / RAIL_S) * 50;
      marker.style.left = `${at(st.burnS - sigma)}%`;
      marker.style.width = `${Math.max(3, at(st.burnS + sigma) - at(st.burnS - sigma))}%`;
    }
  }

  return {
    el,
    update(s) {
      const t = session.data.timer;
      clock.textContent = s.remainingMs === null ? formatClock(sequenceMinutes(t.sequence, t.freeMin) * 60_000) : formatClock(s.phase === 'finished' ? t.gunAt! - session.data.finishedAt! : s.remainingMs);
      const digits = clock.textContent.length;
      clock.dataset.size = digits > 6 ? 'hours' : digits > 5 ? 'tens' : '';
      band.dataset.phase = s.phase;
      band.dataset.last = String(s.remainingMs !== null && s.remainingMs > 0 && s.remainingMs <= 60_000);
      const left = (s.remainingMs ?? -1) / 1000;
      const official = t.sequence === '5410';
      hoist.el.hidden = !official || s.phase !== 'countdown';
      // Rule 26: class flag from 5 to 0, preparatory flag from 4 to 1
      hoist.set(left > 0 && left <= 300, left > 60 && left <= 240);
      const n = nextOfficial(t, s.now);
      const signal = n && ((official && SIGNALS[n.atS]) || (n.atS ? L(`${n.atS / 60} min`, `${n.atS / 60}-minute signal`) : L('Départ', 'Start')));
      next.textContent = s.phase === 'idle' ? L('À lancer au signal d’avertissement', 'Start it at the warning signal') : s.phase === 'finished' ? L('Course terminée', 'Race finished') : n ? L(`${signal} dans ${duration(n.inS)}`, `${signal} in ${duration(n.inS)}`) : startSentence(session.data, session.gunDoubt);
      const target = syncTarget(t, s.now);
      sync.textContent = L(`Caler à ${target ?? 0}:00`, `Sync to ${target ?? 0}:00`);
      mute.hidden = s.phase !== 'countdown' || !session.data.settings.sound || ui.sound.ready;
      const l = s.toLine;
      const state = s.status?.state;
      dist.set(l ? num(l.distM) : '—', l ? 'm' : '', l ? `${l.distM < 0 ? L('côté parcours, ', 'course side, ') : ''}±${num(l.sigmaM)} m` : s.stale ? L('GPS muet', 'GPS silent') : '', state === 'over' ? 'bad' : state === 'doubt' ? 'warn' : 'plain');
      const outside = l?.within === false;
      time.set(l?.timeS == null ? '—' : duration(l.timeS), '', l?.timeS == null ? (l && l.distM > 0 && (s.sogKn ?? 0) > 1 ? L(`au plus court ${duration(l.distM / (s.sogKn! * MS_PER_KN))}`, `at best ${duration(l.distM / (s.sogKn! * MS_PER_KN))}`) : '') : `±${num(Math.max(1, l.sigmaS!))} s${outside ? L(', hors des bouts', ', outside the ends') : ''}`, outside ? 'warn' : 'plain');
      length.set(s.geometry ? num(s.geometry.lengthM) : '—', s.geometry ? 'm' : '', s.geometry ? L(`relevé ${deg3(s.geometry.bearingDeg)} vrai`, `bearing ${deg3(s.geometry.bearingDeg)} true`) : '');
      speed.set(s.sogKn === null ? '—' : num(s.sogKn, 1), L('nd', 'kn'), s.accuracyM === null ? '' : `GPS ±${num(s.accuracyM)} m`);
      const b = biasText(s);
      if (bias.textContent !== b) bias.textContent = b;
      // Under way the start screen is for starting: the course screen still offers it
      const early = relay.update(session.line !== null && s.phase !== 'finished' && session.data.startedAt === null) === 'line';
      // Laid from the line, the course may well put the ends right by itself
      swapped.hidden = early || !s.bias?.swapped || meant === lineKey();
      drawRail(s);
      drawScene(s);
    },
    rebuild() {
      const phase = session.phase;
      idle.hidden = phase !== 'idle';
      counting.hidden = phase !== 'countdown';
      running.hidden = phase === 'idle';
      finish.hidden = phase !== 'racing';
      free.el.hidden = session.data.timer.sequence !== 'free';
      paintReady();
      seq.refresh();
      free.refresh();
      bow.refresh();
      const { bowM } = session.data.settings;
      bowNote.textContent = bowM ? L(`Étrave comptée ${bowM}\u00a0m devant le téléphone.`, `Bow counted ${bowM}\u00a0m ahead of the phone.`) : L('Téléphone supposé à l’étrave.', 'Phone assumed to be at the bow.');
      settings.sync();
      sound.sync();
      buzz.sync();
      erase.hidden = !session.data.line.pin && !session.data.line.committee;
      for (const end of ['pin', 'committee'] as const) {
        const e = session.data.line[end];
        pings[end].replaceChildren(h('strong', null, END_NAMES[end]), h('span', null, e ? (e.by === 'gps' ? `±${num(e.acc)} m` : L('carte', 'map')) : L('toucher ici', 'tap here')));
        pings[end].dataset.set = String(Boolean(e));
      }
    }
  };
}
