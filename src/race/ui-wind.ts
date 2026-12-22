/** Wind screen: the wind now, from the tacks or by hand, its shifts so far, and the forecast briefing. */
import { h } from '../ui/dom';
import { angleDiff } from '../tools/nav-math';
import type { Briefing } from './briefing';
import { norm360 } from './plane';
import type { WindSource } from './store';
import { SIGMA_MANUAL } from './session';
import { throughWater } from './targets';
import { block, button, clockTime, dayTime, deg3, holdButton, note, num, since, stepper, svg } from './ui-parts';
import type { RaceUi, RaceView } from './ui-types';

const SOURCES: Record<WindSource, string> = { forecast: 'prévision', manual: 'saisi à bord', tacks: 'mesuré par les deux bords' };

/** Swings under this are the lot of every course. */
const SWING_DEG = 15;
/** Most races start in the late morning: a first guess for tomorrow, to be stepped to the hour of the notice. */
const RACE_HOUR = 11;

export type BriefingState = { status: 'idle' | 'loading' | 'error' } | { status: 'ready'; briefing: Briefing | null; stale: boolean; at: number };

export interface WindDeps {
  /** Race window of the briefing, ms. */
  window: () => { from: number; to: number };
  /** Null goes back to « as soon as possible ». */
  setStart: (ms: number | null) => void;
  hours: () => number;
  setHours: (h: number) => void;
  state: () => BriefingState;
  reload: () => void;
  /** Hands the current back to the ocean model. */
  forecastCurrent: () => void;
}

export function createWindView(ui: RaceUi, deps: WindDeps): RaceView {
  const { session } = ui;
  const w = () => session.data.wind;

  /* ---------- now ---------- */
  const now = h('p.race-wind__now', { 'data-testid': 'race-wind-now' });
  const from = h('p.race-note');
  const dir = stepper({ label: 'Direction vraie (d’où il vient)', get: () => w()?.twd ?? null, initial: () => 270, set: (v) => session.setWind({ twd: v, twsKn: w()?.twsKn ?? null, sigma: SIGMA_MANUAL, source: 'manual' }), step: 1, bigStep: 10, wrap: true, format: deg3, testId: 'race-twd' });
  const force = stepper({ label: 'Force', get: () => w()?.twsKn ?? null, initial: () => 10, set: (v) => void (session.setStrength(v) || ui.say('Donnez d’abord la direction du vent.')), step: 1, bigStep: 5, min: 0, max: 60, format: (v) => `${num(v)} nd`, testId: 'race-tws' });
  const useForecast = button('Reprendre la prévision', () => {
    const s = deps.state();
    if (s.status === 'ready' && s.briefing) session.setWind({ twd: s.briefing.twd, twsKn: s.briefing.twsKn, sigma: Math.max(10, s.briefing.spreadDeg), source: 'forecast', for: deps.window().from });
  });

  /* ---------- both tacks ---------- */
  const caps: { a: number | null; b: number | null } = { a: null, b: null };
  const result = h('p.race-note', { role: 'status', 'data-testid': 'race-tacks-result' });
  const heading = (k: 'a' | 'b', label: string, guess: () => number) => {
    const s = stepper({ label, get: () => caps[k], initial: guess, set: (v) => (caps[k] = v), step: 1, bigStep: 10, wrap: true, format: deg3, testId: `race-cap-${k}` });
    const take = button('Prendre mon cap', () => {
      const { cog, sogKn } = session.snapshot();
      if (cog === null || sogKn === null) {
        ui.say('Pas de cap GPS : le bateau doit avancer.');
        return;
      }
      // The GPS course is true and over the ground: the steppers hold what the compass reads
      caps[k] = norm360(throughWater(cog, sogKn, session.data.current).dir - session.data.settings.declination);
      s.refresh();
    });
    return { el: h('div.race-cap', null, s.el, take), refresh: s.refresh };
  };
  const capA = heading('a', 'Près tribord amure, au compas', () => norm360((w()?.twd ?? 0) - 45));
  const capB = heading('b', 'Près bâbord amure, au compas', () => norm360((w()?.twd ?? 0) + 45));
  const compute = button('Calculer le vent', () => {
    if (caps.a === null || caps.b === null) {
      result.textContent = 'Il faut les deux caps.';
      return;
    }
    const r = session.setTackHeadings(caps.a, caps.b);
    result.textContent = r ? `Vent du ${deg3(r.twd)} vrai, angle de virement ${num(r.angle)}°.` : 'Ces deux caps ne sont pas deux bords de près : il faut de 50 à 130° entre eux.';
  }, { cls: 'race-btn--main', testId: 'race-compute-wind' });
  const declination = stepper({ label: 'Déclinaison du compas (est +)', get: () => session.data.settings.declination, set: (v) => session.setSetting('declination', v), step: 1, min: -40, max: 40, format: (v) => `${v > 0 ? '+' : ''}${num(v)}°` });

  const angle = h('p.race-note', { 'data-testid': 'race-tack-angle' });
  const forget = button('Oublier l’angle mesuré', () => {
    session.clearTackAngle();
    result.textContent = '';
  }, { testId: 'race-forget-angle' });

  /* ---------- shifts, latest at the top, left is left ---------- */
  const chart = h('div.race-shifts');
  const stats = h('p.race-shifts__stats', { 'data-testid': 'race-shift-stats' });

  function drawShifts(): void {
    const log = session.shiftLog;
    const s = session.snapshot().shifts;
    chart.hidden = stats.hidden = !s || log.length < 2;
    if (!s || log.length < 2) return;
    const W = 320;
    const H = 170;
    const span = Math.max(10, ...log.map((e) => Math.abs(angleDiff(s.mean, e.twd)))) * 1.15;
    const t0 = log[0].t;
    const t1 = Math.max(log[log.length - 1].t, t0 + 60_000);
    const x = (d: number) => W / 2 + (angleDiff(s.mean, d) / span) * (W / 2 - 12);
    const y = (t: number) => H - 22 - ((t - t0) / (t1 - t0)) * (H - 44);
    const dots = log.map((e) => svg('circle', { cx: x(e.twd), cy: y(e.t), r: 5, class: 'race-shifts__dot' }));
    const step = Math.max(5, Math.round(span / 2 / 5) * 5);
    const ticks = [-step, 0, step].map((d) => svg('text', { x: W / 2 + (d / span) * (W / 2 - 12), y: 12, class: 'race-shifts__tick', 'text-anchor': 'middle' }, deg3(s.mean + d)));
    chart.replaceChildren(
      svg(
        'svg',
        { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Direction du vent de ${clockTime(t0)} à ${clockTime(t1)}, gauche à gauche` },
        svg('rect', { x: x(s.left), y: 18, width: Math.max(1, x(s.right) - x(s.left)), height: H - 36, class: 'race-shifts__range' }),
        svg('line', { x1: W / 2, x2: W / 2, y1: 18, y2: H - 18, class: 'race-shifts__mean' }),
        svg('polyline', { points: log.map((e) => `${x(e.twd)},${y(e.t)}`).join(' '), class: 'race-shifts__path' }),
        ...dots,
        ...ticks,
        svg('text', { x: 4, y: H - 4, class: 'race-shifts__tick' }, clockTime(t0)),
        svg('text', { x: 4, y: 28, class: 'race-shifts__tick' }, clockTime(t1))
      )
    );
    const last = log[log.length - 1];
    const off = angleDiff(s.mean, last.twd);
    const side = Math.abs(off) < 2 ? 'à la moyenne' : `${num(Math.abs(off))}° à ${off > 0 ? 'droite' : 'gauche'} de la moyenne`;
    const trend = s.trendDegPerH === null ? '' : Math.abs(s.trendDegPerH) < 3 ? ' Pas de rotation de fond.' : ` Tendance : ${num(Math.abs(s.trendDegPerH))}° par heure vers la ${s.trendDegPerH > 0 ? 'droite' : 'gauche'}.`;
    stats.textContent = `Moyenne ${deg3(s.mean)} vrai, de ${deg3(s.left)} à ${deg3(s.right)} (${num(s.rangeDeg)}°). Dernier relevé ${side}.${trend}`;
  }

  /* ---------- briefing ---------- */
  const startAt = stepper({ label: 'Départ prévu (minutes)', get: () => deps.window().from / 60_000, set: (v) => deps.setStart(v * 60_000), step: 15, bigStep: 60, format: (v) => dayTime(v * 60_000), testId: 'race-start-at' });
  const shortcuts = h(
    'div.race-row',
    null,
    button('Au plus tôt', () => (deps.setStart(null), rebuild()), { testId: 'race-now' }),
    button('Demain', () => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      // Already planned for tomorrow: the hour chosen stays
      if (new Date(deps.window().from).toDateString() !== d.toDateString()) deps.setStart(d.setHours(RACE_HOUR, 0, 0, 0));
      rebuild();
    }, { testId: 'race-tomorrow' })
  );
  const hours = stepper({ label: 'Durée de course prévue', get: deps.hours, set: deps.setHours, step: 1, min: 1, max: 12, format: (v) => `${v} h`, testId: 'race-hours' });
  const headline = h('p.race-brief__headline', { 'data-testid': 'race-briefing', role: 'status' });
  const table = h('div.race-brief__table');
  const retry = button('Réessayer', deps.reload);

  function drawBriefing(): void {
    const s = deps.state();
    retry.hidden = s.status !== 'error';
    if (s.status !== 'ready' || !s.briefing) {
      table.replaceChildren();
      headline.textContent = s.status === 'loading' ? 'Chargement des modèles…' : s.status === 'error' ? 'Prévision indisponible : pas de réseau, ou quota atteint. Saisissez le vent à la main.' : s.status === 'ready' ? 'Aucun modèle ne couvre cette plage horaire.' : '';
      return;
    }
    const b = s.briefing;
    const { from: a, to } = deps.window();
    const apart = Math.max(b.spreadDeg / 10, b.spreadKn / 2);
    const agree = apart <= 1 ? 'les modèles sont d’accord' : apart <= 2.5 ? 'accord moyen entre modèles' : 'les modèles divergent, fiez-vous à l’eau';
    const turn = { right: 'rotation à droite', left: 'rotation à gauche', steady: 'direction stable', split: 'rotation incertaine, les modèles se contredisent' }[b.rotation];
    headline.textContent = `De ${dayTime(a)} à ${clockTime(to)} : vent du ${deg3(b.twd)} vrai, ${num(b.twsKn)} nd, ${turn}${b.swingDeg >= SWING_DEG ? `, avec des bascules jusqu’à ${num(b.swingDeg)}°` : ''}. Écart ±${num(b.spreadDeg)}° et ±${num(b.spreadKn)} nd : ${agree}.${s.stale ? ' Prévision enregistrée, hors ligne.' : ''}`;
    table.replaceChildren(
      h(
        'table.race-table',
        null,
        h('thead', null, h('tr', null, ['Modèle', 'Début', 'Fin', 'Extrêmes', 'Moyen', 'Rafales'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', null, b.models.map((m) => h('tr', null, h('th', { scope: 'row' }, m.label), h('td', null, deg3(m.fromDir)), h('td', null, deg3(m.toDir)), h('td', null, m.swingDeg < 1 ? '—' : `${deg3(m.leftDir)} à ${deg3(m.rightDir)}`), h('td', null, num(m.meanKn)), h('td', null, m.gustKn === null ? '—' : num(m.gustKn)))))
      )
    );
  }

  /* ---------- current ---------- */
  const cur = () => session.data.current;
  const set = stepper({ label: 'Porte vers (cap vrai)', get: () => cur()?.to ?? null, initial: () => 0, set: (to) => session.setCurrent({ kn: cur()?.kn ?? 0.5, to, source: 'manual' }), step: 5, bigStep: 30, wrap: true, format: deg3 });
  const drift = stepper({ label: 'Force', get: () => cur()?.kn ?? null, set: (kn) => session.setCurrent({ kn, to: cur()?.to ?? 0, source: 'manual' }), step: 0.1, bigStep: 1, min: 0, max: 10, format: (v) => `${num(v, 1)} nd` });
  const curNote = h('p.race-note', { 'data-testid': 'race-current' });

  const clearLog = holdButton('Effacer les relevés', () => session.clearLog(), 'race-clear-log');
  const windBlock = block('Vent sur le parcours', now, from, dir.el, force.el, useForecast);
  const before = block('Avant le départ', startAt.el, shortcuts, hours.el, headline, table, retry);
  const measure = block('Mesurer au près', capA.el, capB.el, compute, result, angle, forget, declination.el);
  const el = h(
    'div.race-view.race-view--wind',
    null,
    h('div', null, windBlock, block('Bascules', chart, stats, h('div.race-row', null, clearLog), note('Chaque vent saisi ou mesuré par deux virements s’ajoute ici. En course, Kornog le mesure seul quand vous virez après 20 secondes stables sur chaque bord. Le courant indiqué plus bas est retiré ; la dérive et un courant mal connu faussent la mesure de quelques degrés.'))),
    h('div', null, measure, block('Courant', curNote, set.el, drift.el, h('div.race-row', null, button('Courant prévu', deps.forecastCurrent), button('Sans courant', () => session.setCurrent({ kn: 0, to: 0, source: 'manual' }))))),
    note('Girouette, speedo et compas du bord ne sont pas lus : une page web n’a pas accès au réseau NMEA, et un serveur Signal K ne répond à une page sécurisée que s’il a un certificat reconnu par le téléphone, ce qui est rare à bord.')
  );

  function rebuild(): void {
    // Before the race the briefing comes first; then the wind of the moment does
    const first = session.phase === 'idle';
    if (first && before.nextElementSibling !== windBlock) windBlock.before(before);
    if (!first && before.previousElementSibling !== measure) measure.after(before);
    const x = w();
    now.textContent = x ? `${deg3(x.twd)} ±${num(x.sigma)}°${x.twsKn === null ? '' : `, ${num(x.twsKn)} nd`}` : 'Vent inconnu';
    const measured = session.data.tackAngle;
    angle.hidden = forget.hidden = measured === null;
    angle.textContent = measured === null ? '' : `Laylines tracées avec l’angle de virement mesuré : ${num(measured)}°.`;
    useForecast.hidden = !x || x.source === 'forecast' || deps.state().status !== 'ready';
    for (const s of [dir, force, capA, capB, declination, startAt, hours, set, drift]) s.refresh();
    clearLog.hidden = session.data.log.length < 2;
    drawShifts();
    drawBriefing();
    const c = cur();
    const time = c?.source === 'forecast' && c.for !== undefined ? `, prévu pour ${dayTime(c.for)}` : '';
    curNote.textContent = !c ? 'Courant inconnu : laylines calculées sans lui.' : c.kn < 0.05 ? `Sans courant${time}.` : `${num(c.kn, 1)} nd vers le ${deg3(c.to)} vrai${time} (${c.source === 'forecast' ? 'modèle océanique à 8 km : ne voit ni les passes ni les veines côtières' : 'saisi à bord'}).`;
  }

  return {
    el,
    rebuild,
    update(s) {
      const x = w();
      const text = x?.source === 'forecast' && x.for !== undefined ? `Direction : prévision pour ${dayTime(x.for, s.now)}.` : x ? `Direction : ${SOURCES[x.source]}, ${since(x.at, s.now)}.` : 'Il viendra de la prévision, de votre saisie ou de vos virements.';
      if (from.textContent !== text) from.textContent = text;
    }
  };
}
