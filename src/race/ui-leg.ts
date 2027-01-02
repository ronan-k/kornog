/** On the leg: speed against the target, angle, the way to the layline, and which tack pays. */
import { L } from '../i18n';
import { advancedFold } from '../ui/advanced';
import { h } from '../ui/dom';
import { boatButton } from '../tools/boat-picker';
import { loadPolarPrefs, MAX_EFFICIENCY, MIN_EFFICIENCY, savePolarPrefs } from '../tools/polars';
import { courseLegs, hasTwoEnds, MARK_KINDS, markTarget, sailHint } from './course';
import { createNextMark } from './ui-next';
import type { Snapshot } from './session';
import { NO_SAIL_DEG } from './targets';
import { block, button, clockTime, deg3, distance, distanceText, duration, holdButton, note, num, readout, stepper, type Tone } from './ui-parts';
import type { RaceUi, RaceView } from './ui-types';

const TACK_NAMES = { starboard: L('Tribord amure', 'Starboard tack'), port: L('Bâbord amure', 'Port tack') } as const;
/** A lift or a header under this is within what a phone can tell. */
const SHIFT_NOISE_DEG = 4;
/** Longer than a tack: head to wind for this long, the boat is not sailing or the wind is wrong. */
const HEAD_TO_WIND_MS = 15_000;

/** What the course says of the wind, and what it cannot tell from the helm. Null when there is nothing to say. */
function shiftText(s: Snapshot): { text: string; tone: Tone } | null {
  const f = s.lift;
  const n = f ? Math.round(Math.abs(f.deg)) : 0;
  if (f && Math.abs(f.deg) >= SHIFT_NOISE_DEG) {
    const since = f.base === 'tack' ? L(' depuis le début de ce bord', ' since the start of this tack') : '';
    if (f.deg > 0) return { tone: 'good', text: f.sure ? L(`Adonne de ${n}°${since} : restez sur ce bord`, `Lifted ${n}°${since}: stay on this tack`) : L(`Adonne de ${n}°, ou vous pincez : la vitesse a chuté`, `Lifted ${n}°, or you are pinching: your speed has dropped`) };
    return { tone: 'warn', text: f.sure ? L(`Refuse de ${n}°${since} : ${since ? 'pensez à virer' : 'l’autre bord gagne'}`, `Headed ${n}°${since}: ${since ? 'think about tacking' : 'the other tack gains'}`) : L(`Refus de ${n}°, ou vous abattez : si vous êtes au près serré, virez`, `Headed ${n}°, or you are bearing away: if you are close-hauled, tack`) };
  }
  if (f?.base === 'mean') return { tone: 'plain', text: L('Vent au cap moyen sur ce bord', 'Wind at its mean, seen from this tack') };
  // Before the tacking angle is known, a gap with the polar is no shift: it is this boat, or the wind entered
  if (s.low === null || Math.abs(s.low) < SHIFT_NOISE_DEG) return null;
  return { tone: 'plain', text: L(`Cap ${Math.round(Math.abs(s.low))}° plus ${s.low > 0 ? 'bas' : 'haut'} que la polaire (${num(s.leg!.targets!.twa)}°)`, `Heading ${Math.round(Math.abs(s.low))}° ${s.low > 0 ? 'lower' : 'higher'} than the polar (${num(s.leg!.targets!.twa)}°)`) };
}

export function createLegView(ui: RaceUi, onPolar: () => void): RaceView {
  const { session } = ui;

  const target = h('p.race-leg__mark', { 'data-testid': 'race-leg-mark' });
  const head = h('div.race-leg__head', null, button('‹', () => session.moveLeg(-1), { aria: L('Marque précédente', 'Previous mark') }), target, button('›', () => session.moveLeg(1), { aria: L('Marque passée, suivante', 'Mark passed, next one'), testId: 'race-next-mark' }));

  const vmg = readout('VMG', 'race-vmg', 'race-num--hero');
  const percent = readout(L('De la cible', 'Of target'), 'race-percent', 'race-num--hero');
  const speed = readout(L('Vitesse fond', 'Speed over ground'), 'race-speed');
  const angle = readout(L('Angle au vent', 'Wind angle'), 'race-twa');
  const toMark = readout(L('À la marque', 'To the mark'), 'race-to-mark');
  const lay = readout(L('À la layline', 'To the layline'), 'race-layline');
  const key = h('div.race-grid.race-key', null, vmg.el, percent.el, speed.el, angle.el, toMark.el, lay.el);

  /* ---------- what is left on each tack ---------- */
  const bar = (t: 'starboard' | 'port') => {
    const fill = h('span.race-tacks__fill');
    const text = h('span.race-tacks__text');
    return { el: h('div.race-tacks__row', { dataset: { tack: t } }, h('span.race-tacks__name', null, TACK_NAMES[t]), h('span.race-tacks__track', null, fill), text), fill, text };
  };
  const bars = { starboard: bar('starboard'), port: bar('port') };
  const advice = h('p.race-tacks__advice', { 'data-testid': 'race-advice', role: 'status' });
  const tacks = h('div.race-tacks', null, bars.starboard.el, bars.port.el, advice);
  const shift = h('p.race-shift', { 'data-testid': 'race-shift' });
  const need = h('p.race-note', { role: 'status' });
  const arrival = h('p.race-leg__arrival', { 'data-testid': 'race-arrival' });

  /* ---------- polar ---------- */
  const prefs = () => loadPolarPrefs();
  const boat = boatButton({
    announce: ui.ctx.announce,
    onChange: () => {
      efficiency.refresh();
      sayShare();
      onPolar();
    }
  });
  const efficiency = stepper({
    label: L('Cible, en part de la polaire', 'Target, as a share of the polar'),
    get: () => prefs().efficiency * 100,
    set: (v) => {
      savePolarPrefs({ ...prefs(), efficiency: v / 100 });
      boat.refresh();
      sayShare();
      onPolar();
    },
    step: 1,
    min: MIN_EFFICIENCY * 100,
    max: MAX_EFFICIENCY * 100,
    format: (v) => L(`${num(v)} %`, `${num(v)}%`)
  });
  const share = h('p.race-note', { 'data-testid': 'race-target' });
  const polar = block(L('Polaire', 'Polar'), boat.root, share);
  const advanced = advancedFold({ testid: 'race-leg-advanced' }, efficiency.el, note(L('Les vitesses ORC d’un modèle sont celles d’un bateau bien mené : réglez la cible sur ce que le vôtre atteint.', 'The ORC speeds of a model are those of a well-sailed boat: set the target to what yours reaches.')));
  const finish = holdButton(L('Arrivée', 'Finish'), () => session.finish());

  const next = createNextMark(ui);
  const after = h('p.race-leg__after', { 'data-testid': 'race-after' });
  const el = h('div.race-view.race-view--leg', null, head, key, h('div.race-leg__say', null, after, need, shift, arrival, tacks), next.el, h('div.race-row', null, finish), polar, advanced.root);

  /** What to get ready for: the side to leave the mark on, then the leg that follows. */
  function thenText(): string {
    const { course, leg, wind } = session.data;
    const mark = course.marks[leg];
    if (!mark || mark.kind === 'finish') return '';
    const side = hasTwoEnds(mark.kind) ? '' : mark.side === 'port' ? L('À laisser à bâbord', 'Leave to port') : L('À laisser à tribord', 'Leave to starboard');
    const follows = course.marks[leg + 1];
    const l = courseLegs(course, session.line, wind?.twd ?? null)[leg + 1];
    if (!follows || !l || l.twa === null) return side;
    const what = follows.kind === 'finish' ? L('l’arrivée, ', 'the finish, ') : '';
    const then = L(`ensuite ${what}${l.point}, ${sailHint(l.twa, wind!.twsKn).toLowerCase()}`, `then ${what}${l.point}, ${sailHint(l.twa, wind!.twsKn).toLowerCase()}`);
    return side ? `${side} · ${then}` : then.charAt(0).toUpperCase() + then.slice(1);
  }
  const sayShare = () => (share.textContent = L(`Cible\u00a0: ${num(prefs().efficiency * 100)}\u00a0% de la polaire.`, `Target: ${num(prefs().efficiency * 100)}% of the polar.`));

  let headSince: number | null = null;
  function headToWind(s: Snapshot): string {
    const twa = (s.leg?.perf ?? s.free)?.twa;
    if (s.stale || twa === undefined || twa >= NO_SAIL_DEG) headSince = null;
    else headSince ??= s.now;
    if (headSince === null || s.now - headSince < HEAD_TO_WIND_MS) return '';
    return L(`À ${num(twa!)}° du vent, on n’avance pas à la voile : au moteur, ou vent à corriger (onglet Vent).`, `At ${num(twa!)}° to the wind, no boat sails: under engine, or the wind needs correcting (Wind tab).`);
  }

  function why(s: Snapshot): string {
    if (s.stale) return L('GPS muet : les chiffres reviendront avec la position.', 'GPS silent: the numbers will come back with the position.');
    if (!s.boat) return L('En attente du GPS.', 'Waiting for the GPS.');
    if (!s.leg) {
      const { wind, course, leg } = session.data;
      const none = course.marks.length === 0;
      if (course.marks[leg]?.brg !== undefined) return L('Cap seul : sans distance, ni heure d’arrivée ni layline.', 'Bearing only: with no distance, no arrival time and no layline.');
      if (!none && !course.marks[leg]) return L('Bouée passée. Désignez la prochaine dès qu’elle est connue.', 'Mark passed. Give the next one as soon as it is known.');
      if (!wind) return none ? L('Aucun parcours et vent inconnu. Donnez le vent (onglet Vent) pour avoir l’angle et la VMG.', 'No course and wind unknown. Enter the wind (Wind tab) to get the angle and the VMG.') : L('La prochaine marque n’est pas placée et le vent est inconnu.', 'The next mark has not been placed and the wind is unknown.');
      const against = wind.source === 'forecast' ? L('chiffres par rapport au vent prévu, non mesuré.', 'figures against the forecast wind, not measured.') : L('chiffres par rapport au vent.', 'figures against the wind.');
      return none ? L(`Aucun parcours : ${against} Donnez la prochaine bouée ci-dessous.`, `No course: ${against} Give the next mark below.`) : L(`La prochaine marque n’est pas placée : ${against}`, `The next mark has not been placed: ${against}`);
    }
    if (!session.data.wind) return L('Donnez le vent (onglet Vent) pour avoir les cibles et les laylines.', 'Enter the wind (Wind tab) to get targets and laylines.');
    if (session.data.wind.twsKn === null) return L('Donnez la force du vent (onglet Vent) pour avoir les cibles.', 'Enter the wind speed (Wind tab) to get targets.');
    return '';
  }

  return {
    el,
    update(s) {
      const l = s.leg;
      const free = s.free;
      const t = l?.targets ?? free?.targets ?? null;
      const p = l?.perf ?? free;
      const mark = session.data.course.marks[session.data.leg];
      const count = session.data.course.marks.length;
      // With marks given one at a time, nobody knows how many there will be
      const of = session.data.course.marks[count - 1]?.open ? '' : `/${count}`;
      target.textContent = mark ? `${session.data.leg + 1}${of} ${MARK_KINDS[mark.kind]}` : count ? L('Prochaine bouée ?', 'Next mark?') : L('Pas de marque', 'No mark');
      const text = headToWind(s) || why(s);
      if (need.textContent !== text) need.textContent = text;
      need.hidden = text === '';

      const reach = l !== null && t?.mode === 'reach';
      // On a reach the wind no longer matters: the speed toward the mark does
      vmg.el.firstElementChild!.textContent = reach ? L('Vers la marque', 'Towards the mark') : (free ? free.twa > 90 : t?.mode === 'run') ? L('VMG portant', 'Downwind VMG') : free ? L('VMG au vent', 'Upwind VMG') : 'VMG';
      angle.el.firstElementChild!.textContent = session.data.wind?.source === 'forecast' ? L('Angle au vent prévu', 'Angle to forecast wind') : L('Angle au vent', 'Wind angle');
      const placed = mark !== undefined && markTarget(mark) !== null;
      const brg = placed ? undefined : mark?.brg;
      toMark.el.hidden = !placed && brg === undefined;
      lay.el.hidden = !placed;
      key.dataset.free = String(!placed && brg === undefined);
      if (reach) vmg.set(l!.vmcKn === null ? '—' : num(l!.vmcKn, 1), L('nd', 'kn'), '');
      else vmg.set(p ? num(p.vmgKn, 1) : '—', p ? L('nd', 'kn') : '', t?.vmgKn ? L(`cible ${num(t.vmgKn, 1)}${session.data.current ? ' sur l’eau' : ''}`, `target ${num(t.vmgKn, 1)}${session.data.current ? ' through the water' : ''}`) : '');
      const tone: Tone = p?.percent == null ? 'plain' : p.percent >= 97 ? 'good' : p.percent < 88 ? 'warn' : 'plain';
      percent.set(p?.percent == null ? '—' : num(p.percent), p?.percent == null ? '' : '%', t?.mode === 'reach' ? L('vitesse', 'speed') : t ? 'VMG' : '', tone);
      speed.set(s.sogKn === null ? '—' : num(s.sogKn, 1), L('nd', 'kn'), t ? L(`cible ${num(t.speedKn, 1)}${session.data.current ? ' sur l’eau' : ''}`, `target ${num(t.speedKn, 1)}${session.data.current ? ' through the water' : ''}`) : '');
      angle.set(p ? num(p.twa) : '—', p ? '°' : '', t && !(free && t.mode === 'reach') ? (reach ? L(`route ${num(t.twa)}°`, `course ${num(t.twa)}°`) : L(`cible ${num(t.twa)}°`, `target ${num(t.twa)}°`)) : '');
      const d = l ? distance(l.distM) : null;
      if (brg !== undefined) toMark.set(deg3(brg), L('vrai', 'true'), L('distance inconnue', 'distance unknown'));
      else toMark.set(d ? d.value : '—', d?.unit ?? '', l ? L(`au ${deg3(l.bearing)} vrai`, `bearing ${deg3(l.bearing)} true`) : '');
      const then = thenText();
      if (after.textContent !== then) after.textContent = then;
      after.hidden = then === '';

      const left = l?.markTimeS ?? null;
      arrival.hidden = left === null;
      if (left !== null) {
        const how = t?.mode === 'beat' ? L('en louvoyant', 'beating') : t?.mode === 'run' ? L('en empannant', 'gybing') : L('en route directe', 'straight there');
        const said = L(`Marque vers ${clockTime(s.now + left * 1000)}, dans ${duration(left)} ${how}`, `Mark at about ${clockTime(s.now + left * 1000)}, in ${duration(left)} ${how}`);
        if (arrival.textContent !== said) arrival.textContent = said;
      }

      const y = l?.layline;
      if (t?.blocked) lay.set('—', '', t.speedKn < 0.3 ? L('vent trop faible', 'not enough wind') : L('courant trop fort', 'current too strong'), 'warn');
      else if (reach) lay.set(L('Direct', 'Direct'), '', L('la marque est dans l’angle', 'you can point at the mark'), 'good');
      else if (!y) lay.set('—', '', '');
      else if (y.state === 'fetching') lay.set(L('Passe', 'Laying'), '', L('sur ce bord', 'on this tack'), 'good');
      else if (y.state === 'past') lay.set(t?.mode === 'run' ? L('Empannez', 'Gybe') : L('Virez', 'Tack'), '', L('layline dépassée', 'past the layline'), 'warn');
      else lay.set(duration(y.timeS), '', L(`${y.maxS === null ? `dès ${duration(y.minS)}` : `${duration(y.minS)} à ${duration(y.maxS)}`}, ${distanceText(y.distM)}${l!.sailed ? '' : ', à la vitesse cible'}`, `${y.maxS === null ? `from ${duration(y.minS)}` : `${duration(y.minS)} to ${duration(y.maxS)}`}, ${distanceText(y.distM)}${l!.sailed ? '' : ', at target speed'}`), y.minS < 20 ? 'warn' : 'plain');

      const sol = l?.solution;
      tacks.hidden = !sol;
      if (sol) {
        const most = Math.max(sol.starboard.timeS, sol.port.timeS, 1);
        for (const k of ['starboard', 'port'] as const) {
          const time = Math.max(0, sol[k].timeS);
          bars[k].fill.style.width = `${(time / most) * 100}%`;
          bars[k].text.textContent = duration(time);
          bars[k].el.dataset.now = String(l!.tack === k);
        }
        const a = !sol.favoured ? L('Les deux bords se valent.', 'Both tacks are even.') : sol[sol.favoured === 'starboard' ? 'port' : 'starboard'].timeS <= 0 ? L(`${TACK_NAMES[sol.favoured]} : la marque passe.`, `${TACK_NAMES[sol.favoured]}: you can lay the mark.`) : L(`${TACK_NAMES[sol.favoured]} d’abord : c’est le grand bord.`, `${TACK_NAMES[sol.favoured]} first: it is the long tack.`);
        if (advice.textContent !== a) advice.textContent = a;
      }

      const f = shiftText(s);
      shift.hidden = !f;
      if (f) {
        shift.dataset.tone = f.tone;
        if (shift.textContent !== f.text) shift.textContent = f.text;
      }
    },
    hidden: () => next.close(),
    rebuild() {
      next.refresh();
      finish.hidden = session.phase !== 'racing';
      boat.refresh();
      efficiency.refresh();
      sayShare();
    }
  };
}
