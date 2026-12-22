/** On the leg: speed against the target, angle, the way to the layline, and which tack pays. */
import { h } from '../ui/dom';
import { BUILTIN_POLARS, loadPolarPrefs, MAX_EFFICIENCY, MIN_EFFICIENCY, resolvePolar, savePolarPrefs } from '../tools/polars';
import { MARK_KINDS } from './course';
import type { Snapshot } from './session';
import { block, button, deg3, distance, distanceText, duration, holdButton, note, num, readout, stepper, type Tone } from './ui-parts';
import type { RaceUi, RaceView } from './ui-types';

const TACK_NAMES = { starboard: 'Tribord amure', port: 'Bâbord amure' } as const;
/** A lift or a header under this is within what a phone can tell. */
const SHIFT_NOISE_DEG = 4;

/** What the course says of the wind, and what it cannot tell from the helm. Null when there is nothing to say. */
function shiftText(s: Snapshot): { text: string; tone: Tone } | null {
  const f = s.lift;
  const n = f ? Math.round(Math.abs(f.deg)) : 0;
  if (f && Math.abs(f.deg) >= SHIFT_NOISE_DEG) {
    const since = f.base === 'tack' ? ' depuis le début de ce bord' : '';
    if (f.deg > 0) return { tone: 'good', text: f.sure ? `Adonne de ${n}°${since} : restez sur ce bord` : `Adonne de ${n}°, ou vous pincez : la vitesse a chuté` };
    return { tone: 'warn', text: f.sure ? `Refuse de ${n}°${since} : ${since ? 'pensez à virer' : 'l’autre bord gagne'}` : `Refus de ${n}°, ou vous abattez : si vous êtes au près serré, virez` };
  }
  if (f?.base === 'mean') return { tone: 'plain', text: 'Vent au cap moyen sur ce bord' };
  // Before the tacking angle is known, a gap with the polar is no shift: it is this boat, or the wind entered
  if (s.low === null || Math.abs(s.low) < SHIFT_NOISE_DEG) return null;
  return { tone: 'plain', text: `Cap ${Math.round(Math.abs(s.low))}° plus ${s.low > 0 ? 'bas' : 'haut'} que la polaire (${num(s.leg!.targets!.twa)}°)` };
}

export function createLegView(ui: RaceUi, onPolar: () => void): RaceView {
  const { session } = ui;

  const target = h('p.race-leg__mark', { 'data-testid': 'race-leg-mark' });
  const head = h('div.race-leg__head', null, button('‹', () => session.moveLeg(-1), { aria: 'Marque précédente' }), target, button('›', () => session.moveLeg(1), { aria: 'Marque passée, suivante', testId: 'race-next-mark' }));

  const vmg = readout('VMG', 'race-vmg', 'race-num--hero');
  const percent = readout('De la cible', 'race-percent', 'race-num--hero');
  const speed = readout('Vitesse fond', 'race-speed');
  const angle = readout('Angle au vent', 'race-twa');
  const toMark = readout('À la marque', 'race-to-mark');
  const lay = readout('À la layline', 'race-layline');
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

  /* ---------- polar ---------- */
  const prefs = () => loadPolarPrefs();
  const profile = h('select.race-select', {
    'aria-label': 'Polaire du bateau',
    onchange: () => {
      savePolarPrefs({ ...prefs(), profile: profile.value });
      onPolar();
    }
  });
  const efficiency = stepper({
    label: 'Cible, en part de la polaire',
    get: () => prefs().efficiency * 100,
    set: (v) => {
      savePolarPrefs({ ...prefs(), efficiency: v / 100 });
      onPolar();
    },
    step: 1,
    min: MIN_EFFICIENCY * 100,
    max: MAX_EFFICIENCY * 100,
    format: (v) => `${num(v)} %`
  });
  const polar = block('Polaire', profile, efficiency.el, note('Les polaires fournies sont génériques. Importez celle de votre bateau dans l’outil Itinéraire pour des cibles justes.'));
  const finish = holdButton('Arrivée', () => session.finish());

  const el = h('div.race-view.race-view--leg', null, head, key, h('div.race-leg__say', null, need, shift, tacks), h('div.race-row', null, finish), polar);

  function why(s: Snapshot): string {
    if (s.stale) return 'GPS muet : les chiffres reviendront avec la position.';
    if (!session.data.course.marks.length) return 'Aucun parcours : posez les marques dans l’onglet Parcours.';
    if (!s.boat) return 'En attente du GPS.';
    if (!s.leg) return 'La prochaine marque n’est pas placée.';
    if (!session.data.wind) return 'Donnez le vent (onglet Vent) pour avoir les cibles et les laylines.';
    if (session.data.wind.twsKn === null) return 'Donnez la force du vent (onglet Vent) pour avoir les cibles.';
    return '';
  }

  return {
    el,
    update(s) {
      const l = s.leg;
      const t = l?.targets ?? null;
      const p = l?.perf ?? null;
      const mark = session.data.course.marks[session.data.leg];
      target.textContent = mark ? `${session.data.leg + 1}/${session.data.course.marks.length} ${MARK_KINDS[mark.kind]}` : 'Pas de marque';
      const text = why(s);
      if (need.textContent !== text) need.textContent = text;
      need.hidden = text === '';

      const reach = t?.mode === 'reach';
      // On a reach the wind no longer matters: the speed toward the mark does
      vmg.el.firstElementChild!.textContent = reach ? 'Vers la marque' : t?.mode === 'run' ? 'VMG portant' : 'VMG';
      if (reach) vmg.set(l!.vmcKn === null ? '—' : num(l!.vmcKn, 1), 'nd', '');
      else vmg.set(p ? num(p.vmgKn, 1) : '—', p ? 'nd' : '', t?.vmgKn ? `cible ${num(t.vmgKn, 1)}${session.data.current ? ' sur l’eau' : ''}` : '');
      const tone: Tone = p?.percent == null ? 'plain' : p.percent >= 97 ? 'good' : p.percent < 88 ? 'warn' : 'plain';
      percent.set(p?.percent == null ? '—' : num(p.percent), p?.percent == null ? '' : '%', reach ? 'vitesse' : t ? 'VMG' : '', tone);
      speed.set(s.sogKn === null ? '—' : num(s.sogKn, 1), 'nd', t ? `cible ${num(t.speedKn, 1)}${session.data.current ? ' sur l’eau' : ''}` : '');
      angle.set(p ? num(p.twa) : '—', p ? '°' : '', t ? (reach ? `route ${num(t.twa)}°` : `cible ${num(t.twa)}°`) : '');
      const d = l ? distance(l.distM) : null;
      toMark.set(d ? d.value : '—', d?.unit ?? '', l ? `au ${deg3(l.bearing)} vrai` : '');

      const y = l?.layline;
      if (t?.blocked) lay.set('—', '', t.speedKn < 0.3 ? 'vent trop faible' : 'courant trop fort', 'warn');
      else if (reach) lay.set('Direct', '', 'la marque est dans l’angle', 'good');
      else if (!y) lay.set('—', '', '');
      else if (y.state === 'fetching') lay.set('Passe', '', 'sur ce bord', 'good');
      else if (y.state === 'past') lay.set('Virez', '', 'layline dépassée', 'warn');
      else lay.set(duration(y.timeS), '', `${y.maxS === null ? `dès ${duration(y.minS)}` : `${duration(y.minS)} à ${duration(y.maxS)}`}, ${distanceText(y.distM)}${l!.sailed ? '' : ', à la vitesse cible'}`, y.minS < 20 ? 'warn' : 'plain');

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
        const a = !sol.favoured ? 'Les deux bords se valent.' : sol[sol.favoured === 'starboard' ? 'port' : 'starboard'].timeS <= 0 ? `${TACK_NAMES[sol.favoured]} : la marque passe.` : `${TACK_NAMES[sol.favoured]} d’abord : c’est le grand bord.`;
        if (advice.textContent !== a) advice.textContent = a;
      }

      const f = shiftText(s);
      shift.hidden = !f;
      if (f) {
        shift.dataset.tone = f.tone;
        if (shift.textContent !== f.text) shift.textContent = f.text;
      }
    },
    rebuild() {
      finish.hidden = session.phase !== 'racing';
      const p = prefs();
      const list = [...BUILTIN_POLARS.map((b) => ({ id: b.id, label: b.label })), ...(p.custom ? [{ id: 'custom', label: p.custom.label }] : [])];
      const label = resolvePolar(p).label;
      if (profile.dataset.for !== `${p.profile}${label}`) {
        profile.dataset.for = `${p.profile}${label}`;
        profile.replaceChildren(...list.map((o) => h('option', { value: o.id, selected: o.id === p.profile }, o.id === p.profile ? label : o.label)));
      }
      efficiency.refresh();
    }
  };
}
