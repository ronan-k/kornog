/**
 * Start screen. The clock band flies the flags that should be up at this moment; under it the time
 * rail places the boat between « late » and « early », its marker as wide as the GPS is unsure.
 */
import { h } from '../ui/dom';
import type { LineEndId } from './line';
import { rad as toRadians } from '../tools/geo';
import { bearingOf, MS_PER_KN, polar, toLocal } from './plane';
import { midpoint } from './course';
import { OLD_WIND_MS, type Snapshot } from './session';
import { formatClock, nextOfficial, sequenceMinutes, syncTarget } from './timer';
import { block, button, choice, deg3, duration, holdButton, note, num, readout, since, stepper, svg, type Tone } from './ui-parts';
import { canVibrate } from './ui-sound';
import type { RaceUi, RaceView } from './ui-types';

const END_NAMES: Record<LineEndId, string> = { pin: 'Bouée', committee: 'Comité' };
/** Seconds from the middle of the rail to its ends. */
const RAIL_S = 30;
/** Under this a phone does not know where the boat goes, knots. */
const STOPPED_KN = 0.8;
/** No committee lays a line this far from square to the wind: an end or the wind is wrong. */
const SKEWED_DEG = 40;

/** Class flag and preparatory flag, drawn when they should be flying. */
function flags(): { el: HTMLElement; set: (cls: boolean, prep: boolean) => void } {
  const cls = svg('svg', { viewBox: '0 0 30 22', class: 'race-flag race-flag--class', role: 'img', 'aria-label': 'Pavillon de classe envoyé' }, svg('rect', { width: 30, height: 22, class: 'race-flag__field' }), svg('circle', { cx: 15, cy: 11, r: 6, class: 'race-flag__disc' }));
  const prep = svg('svg', { viewBox: '0 0 30 22', class: 'race-flag race-flag--prep', role: 'img', 'aria-label': 'Pavillon préparatoire envoyé' }, svg('rect', { width: 30, height: 22, class: 'race-flag__field' }), svg('rect', { x: 9, y: 6, width: 12, height: 10, class: 'race-flag__centre' }));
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

const SIGNALS: Record<number, string> = { 300: 'Avertissement', 240: 'Préparatoire', 60: 'Une minute', 0: 'Départ' };

export function createStartView(ui: RaceUi): RaceView {
  const { session } = ui;

  /* ---------- clock band ---------- */
  const clock = h('p.race-clock', { role: 'timer', 'data-testid': 'race-clock', 'aria-live': 'off' });
  const hoist = flags();
  const next = h('p.race-next', { 'data-testid': 'race-next' });
  const band = h('div.race-band', null, hoist.el, clock, next);

  /* ---------- sequence controls ---------- */
  const seq = choice('Procédure de départ', [['5410', '5-4-1-0'], ['3210', '3-2-1-0'], ['free', 'Libre']], () => session.data.timer.sequence, (v) => session.choose(v));
  const free = stepper({ label: 'Durée', get: () => session.data.timer.freeMin, set: (v) => session.choose('free', v), step: 1, min: 1, max: 60, format: (v) => `${v} min` });
  const go = button('Lancer au signal', () => {
    ui.sound.unlock();
    session.start();
    ui.say(`Compte à rebours lancé, ${sequenceMinutes(session.data.timer.sequence, session.data.timer.freeMin)} minutes.`);
  }, { cls: 'race-btn--main', testId: 'race-go' });
  const prepare = button('Préparer : vent prévu pour la course', () => ui.prepare(), { testId: 'race-prepare' });
  const idle = h('div.race-controls', null, seq.el, free.el, go, prepare);
  const sync = button('', () => {
    const m = syncTarget(session.data.timer, Date.now());
    ui.sound.unlock();
    session.sync();
    ui.say(`Calé à ${m} minutes.`);
  }, { cls: 'race-btn--main', testId: 'race-sync' });
  const counting = h('div.race-controls.race-controls--count', null, button('−1 min', () => session.shiftMinutes(-1), { aria: 'Une minute de moins' }), sync, button('+1 min', () => session.shiftMinutes(1), { aria: 'Une minute de plus' }));
  const restart = holdButton('Relancer', () => {
    ui.sound.unlock();
    session.start();
    ui.say('Procédure relancée.');
  }, 'race-restart');
  const stop = holdButton('Arrêter', () => {
    session.cancel();
    ui.say('Compte à rebours arrêté.');
  }, 'race-cancel');
  const finish = holdButton('Arrivée', () => session.finish(), 'race-finish');
  const running = h('div.race-controls.race-controls--pair', null, restart, finish, stop);
  const mute = button('Le son est coupé : toucher pour l’activer', () => ui.sound.unlock(), { cls: 'race-btn--warn' });

  /* ---------- time rail ---------- */
  const burn = h('span.race-rail__value', { 'data-testid': 'race-burn' });
  const verdict = h('span.race-rail__verdict', { 'data-testid': 'race-verdict' });
  const marker = h('span.race-rail__marker');
  const rail = h(
    'div.race-rail',
    null,
    h('div.race-rail__head', null, verdict, burn),
    h('div.race-rail__track', { 'aria-hidden': 'true' }, h('span.race-rail__zero'), marker),
    h('div.race-rail__ends', { 'aria-hidden': 'true' }, h('span', null, 'en retard'), h('span', null, 'pile'), h('span', null, 'en avance'))
  );

  /* ---------- the line, drawn wind up ---------- */
  const scene = svg('svg', { viewBox: '-180 -60 360 160', class: 'race-scene', role: 'img', 'aria-label': 'Ligne de départ, vent en haut' });
  const pingButton = (end: LineEndId) => {
    const b = button('', () => {
      if (session.ping(end)) {
        ui.say(end === 'pin' ? 'Bouée enregistrée.' : 'Comité enregistré.');
        navigator.vibrate?.(80);
      } else ui.say('Pas de position GPS récente : approchez-vous d’une vue dégagée du ciel.');
    }, { cls: `race-ping race-ping--${end}`, testId: `race-ping-${end}` });
    return b;
  };
  const pings = { pin: pingButton('pin'), committee: pingButton('committee') };
  const bias = h('p.race-bias', { 'data-testid': 'race-bias', role: 'status' });
  const swapped = h('div.race-alert', { hidden: true }, h('span', null, 'La bouée et le comité semblent inversés par rapport au parcours.'), button('Échanger', () => session.swapEnds()));
  const line = h('div.race-lineup', null, bias, h('div.race-lineup__scene', null, scene, pings.pin, pings.committee), swapped);

  const dist = readout('Étrave à la ligne', 'race-dist');
  const time = readout('Temps à la ligne', 'race-time');
  const length = readout('Longueur', 'race-length');
  const speed = readout('Vitesse fond', 'race-sog');
  const grid = h('div.race-grid', null, dist.el, time.el);
  const more = h('div.race-grid', null, length.el, speed.el);

  /* ---------- settings ---------- */
  const bow = stepper({ label: 'Du téléphone à l’étrave', get: () => session.data.settings.bowM, set: (v) => session.setSetting('bowM', v), step: 1, min: 0, max: 30, format: (v) => `${v} m` });
  const toggle = (label: string, key: 'sound' | 'vibrate') => {
    const b = button(label, () => {
      session.setSetting(key, !session.data.settings[key]);
      if (key === 'sound') ui.sound.unlock();
    }, { pressed: session.data.settings[key] });
    return { b, sync: () => b.setAttribute('aria-pressed', String(session.data.settings[key])) };
  };
  const sound = toggle('Son', 'sound');
  const buzz = toggle('Vibreur', 'vibrate');
  const place = button('Placer les deux bouts sur la carte', () => {
    let first = true;
    ui.pick('Touchez la bouée, puis le comité.', (p) => {
      session.placeEnd(first ? 'pin' : 'committee', p);
      const more = first;
      first = false;
      return more;
    });
  }, { testId: 'race-place-line' });
  const settings = block(
    'Réglages du départ',
    bow.el,
    h('div.race-row', null, sound.b, canVibrate() ? buzz.b : null, button('Tester le son', () => (ui.sound.unlock(), ui.sound.play('signal', session.data.settings)))),
    h('div.race-row', null, ui.hasMap ? place : null, holdButton('Effacer la ligne', () => session.clearLine())),
    canVibrate() ? null : note('Ce navigateur ne sait pas vibrer (c’est le cas de Safari sur iPhone) : comptez sur le son et l’écran.'),
    note('Le pavillon fait foi, pas le son (RCV 26) : calez le compte à rebours sur les signaux visuels du comité.'),
    note('Un GPS de téléphone se trompe de quelques mètres, soit souvent plus d’une demi-longueur : dans la marge affichée, seul le comité sait qui est au-dessus.')
  );

  const rules = h('p.race-rules', null, 'Avant de courir, vérifiez dans l’avis de course et les instructions que cette aide électronique est autorisée (RCV 41, aide extérieure).');
  const el = h('div.race-view.race-view--start', null, h('div.race-start__main', null, band, idle, mute, counting, rail), h('div.race-start__line', null, grid, line, more), h('div.race-start__more', null, running, rules, settings));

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
    if (!pin && !committee) return 'Passez à chaque bout de la ligne et touchez son bouton.';
    if (!pin || !committee) return `Il manque ${pin ? 'le comité' : 'la bouée'}.`;
    const b = s.bias;
    if (!b) return 'Donnez le vent (onglet Vent) pour connaître le bon bout.';
    if (b.start === 'reach') return 'Premier bord au largue : le vent ne désigne pas de bon bout, regardez la marque.';
    const margin = `±${num(b.sigmaDeg)}°`;
    const wind = session.data.wind!;
    const old = s.now - wind.at > OLD_WIND_MS ? `. Vent relevé ${since(wind.at, s.now)}` : '';
    if (b.favoured === 'neutral') return `Ligne neutre, à la précision près (${num(b.deg)}° ${margin})${old}`;
    if (b.deg > SKEWED_DEG) return `Ligne à ${num(90 - b.deg)}° de l’axe du vent : vérifiez les deux bouts, ou le vent`;
    return `${END_NAMES[b.favoured]} favorable de ${num(b.deg)}° ${margin}, ${num(b.gainM)} m gagnés${old}`;
  }

  const VERDICTS: Record<string, [string, Tone]> = {
    over: ['Au-dessus de la ligne', 'bad'],
    doubt: ['Sur la ligne, à la précision du GPS', 'warn'],
    early: ['À perdre', 'warn'],
    'on-time': ['Pile, à la précision près', 'good'],
    late: ['En retard de', 'plain'],
    away: ['Cap hors de la ligne', 'plain']
  };

  function drawRail(s: Snapshot): void {
    const st = s.status;
    const show = s.phase === 'countdown' && session.line !== null;
    // Over at the gun: said by the banner every screen shows
    rail.hidden = !show;
    if (!st) {
      rail.dataset.tone = 'plain';
      verdict.textContent = s.stale ? 'GPS muet' : 'En attente du GPS';
      burn.textContent = '';
      marker.hidden = true;
      return;
    }
    const [text, tone] = VERDICTS[st.state] ?? ['', 'plain'];
    rail.dataset.tone = tone;
    const past = st.state === 'doubt' ? s.toLine?.beyond : null;
    const stopped = st.state === 'away' && (s.cog === null || (s.sogKn ?? 0) < STOPPED_KN);
    verdict.textContent = stopped ? 'À l’arrêt' : past ? `Hors de la ligne, ${past === 'pin' ? 'après la bouée' : 'après le comité'}` : text;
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
      next.textContent = s.phase === 'idle' ? 'À lancer au signal d’avertissement' : s.phase === 'finished' ? 'Course terminée' : n ? `${(official && SIGNALS[n.atS]) || (n.atS ? `${n.atS / 60} min` : 'Départ')} dans ${duration(n.inS)}` : session.data.startedAt ? `Ligne coupée ${num((session.data.startedAt - t.gunAt!) / 1000)} s après le signal` : 'Course lancée';
      const target = syncTarget(t, s.now);
      sync.textContent = `Caler à ${target ?? 0}:00`;
      mute.hidden = s.phase !== 'countdown' || !session.data.settings.sound || ui.sound.ready;
      const l = s.toLine;
      const state = s.status?.state;
      dist.set(l ? num(l.distM) : '—', l ? 'm' : '', l ? `±${num(l.sigmaM)} m` : s.stale ? 'GPS muet' : '', state === 'over' ? 'bad' : state === 'doubt' ? 'warn' : 'plain');
      const outside = l?.within === false;
      time.set(l?.timeS == null ? '—' : duration(l.timeS), '', l?.timeS == null ? (l && l.distM > 0 && (s.sogKn ?? 0) > 1 ? `au plus court ${duration(l.distM / (s.sogKn! * MS_PER_KN))}` : '') : `±${num(Math.max(1, l.sigmaS!))} s${outside ? ', hors des bouts' : ''}`, outside ? 'warn' : 'plain');
      length.set(s.geometry ? num(s.geometry.lengthM) : '—', s.geometry ? 'm' : '', s.geometry ? `relevé ${deg3(s.geometry.bearingDeg)} vrai` : '');
      speed.set(s.sogKn === null ? '—' : num(s.sogKn, 1), 'nd', s.accuracyM === null ? '' : `GPS ±${num(s.accuracyM)} m`);
      const b = biasText(s);
      if (bias.textContent !== b) bias.textContent = b;
      swapped.hidden = !s.bias?.swapped;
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
      seq.refresh();
      free.refresh();
      bow.refresh();
      sound.sync();
      buzz.sync();
      for (const end of ['pin', 'committee'] as const) {
        const e = session.data.line[end];
        pings[end].replaceChildren(h('strong', null, END_NAMES[end]), h('span', null, e ? (e.by === 'gps' ? `±${num(e.acc)} m` : 'carte') : 'toucher ici'));
        pings[end].dataset.set = String(Boolean(e));
      }
    }
  };
}
