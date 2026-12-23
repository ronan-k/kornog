/** Wind screen: the wind now, from the tacks or by hand, its shifts so far, and the forecast briefing. */
import { L } from '../i18n';
import { advancedFold } from '../ui/advanced';
import { h } from '../ui/dom';
import { angleDiff } from '../tools/nav-math';
import type { Briefing } from './briefing';
import { norm360 } from './plane';
import type { WindSource } from './store';
import type { FirstBeat } from './first-beat';
import { SIGMA_MANUAL } from './session';
import { throughWater } from './targets';
import { block, button, clockTime, dayTime, deg3, holdButton, note, num, since, stepper, svg } from './ui-parts';
import type { RaceUi, RaceView } from './ui-types';

const SOURCES: Record<WindSource, string> = { forecast: L('prévision', 'forecast'), manual: L('saisi à bord', 'entered on board'), tacks: L('mesuré par les deux bords', 'measured on both tacks') };

/** Winds coming back on themselves by less than this are the lot of every course. */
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
  /** Which side of the first beat the models favour; null when it would mean nothing. */
  firstBeat: () => FirstBeat | null;
}

export function createWindView(ui: RaceUi, deps: WindDeps): RaceView {
  const { session } = ui;
  const w = () => session.data.wind;

  /* ---------- now ---------- */
  const now = h('p.race-wind__now', { 'data-testid': 'race-wind-now' });
  const from = h('p.race-note');
  const dir = stepper({ label: L('Direction vraie (d’où il vient)', 'True direction (where it blows from)'), get: () => w()?.twd ?? null, initial: () => 270, set: (v) => session.setWind({ twd: v, twsKn: w()?.twsKn ?? null, sigma: SIGMA_MANUAL, source: 'manual' }), step: 1, bigStep: 10, wrap: true, format: deg3, testId: 'race-twd' });
  const force = stepper({ label: L('Force', 'Wind speed'), get: () => w()?.twsKn ?? null, initial: () => 10, set: (v) => void (session.setStrength(v) || ui.say(L('Donnez d’abord la direction du vent.', 'Enter the wind direction first.'))), step: 1, bigStep: 5, min: 0, max: 60, format: (v) => L(`${num(v)} nd`, `${num(v)} kn`), testId: 'race-tws' });
  const useForecast = button(L('Reprendre la prévision', 'Go back to the forecast'), () => {
    const s = deps.state();
    if (s.status === 'ready' && s.briefing) session.setWind({ twd: s.briefing.start.twd, twsKn: s.briefing.start.twsKn, sigma: Math.max(10, s.briefing.start.spreadDeg), source: 'forecast', for: deps.window().from });
  });

  /* ---------- both tacks ---------- */
  const caps: { a: number | null; b: number | null } = { a: null, b: null };
  const result = h('p.race-note', { role: 'status', 'data-testid': 'race-tacks-result' });
  const heading = (k: 'a' | 'b', label: string, guess: () => number) => {
    const s = stepper({ label, get: () => caps[k], initial: guess, set: (v) => (caps[k] = v), step: 1, bigStep: 10, wrap: true, format: deg3, testId: `race-cap-${k}` });
    const take = button(L('Prendre mon cap', 'Take my heading'), () => {
      const { cog, sogKn } = session.snapshot();
      if (cog === null || sogKn === null) {
        ui.say(L('Pas de cap GPS : le bateau doit avancer.', 'No GPS course: the boat must be moving.'));
        return;
      }
      // The GPS course is true and over the ground: the steppers hold what the compass reads
      caps[k] = norm360(throughWater(cog, sogKn, session.data.current).dir - session.data.settings.declination);
      s.refresh();
    });
    return { el: h('div.race-cap', null, s.el, take), refresh: s.refresh };
  };
  const capA = heading('a', L('Près tribord amure, au compas', 'Close-hauled on starboard, by compass'), () => norm360((w()?.twd ?? 0) - 45));
  const capB = heading('b', L('Près bâbord amure, au compas', 'Close-hauled on port, by compass'), () => norm360((w()?.twd ?? 0) + 45));
  const compute = button(L('Calculer le vent', 'Work out the wind'), () => {
    if (caps.a === null || caps.b === null) {
      result.textContent = L('Il faut les deux caps.', 'Both headings are needed.');
      return;
    }
    const r = session.setTackHeadings(caps.a, caps.b);
    result.textContent = r ? L(`Vent du ${deg3(r.twd)} vrai, angle de virement ${num(r.angle)}°.`, `Wind from ${deg3(r.twd)} true, tacking angle ${num(r.angle)}°.`) : L('Ces deux caps ne sont pas deux bords de près : il faut de 50 à 130° entre eux.', 'These two headings are not two close-hauled tacks: they must be 50 to 130° apart.');
  }, { cls: 'race-btn--main', testId: 'race-compute-wind' });
  const declination = stepper({ label: L('Déclinaison du compas (est +)', 'Compass variation (east +)'), get: () => session.data.settings.declination, set: (v) => session.setSetting('declination', v), step: 1, min: -40, max: 40, format: (v) => `${v > 0 ? '+' : ''}${num(v)}°` });

  const angle = h('p.race-note', { 'data-testid': 'race-tack-angle' });
  const forget = button(L('Oublier l’angle mesuré', 'Forget the measured angle'), () => {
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
        { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': L(`Direction du vent de ${clockTime(t0)} à ${clockTime(t1)}, gauche à gauche`, `Wind direction from ${clockTime(t0)} to ${clockTime(t1)}, left shown on the left`) },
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
    const side = Math.abs(off) < 2 ? L('à la moyenne', 'at the mean') : L(`${num(Math.abs(off))}° à ${off > 0 ? 'droite' : 'gauche'} de la moyenne`, `${num(Math.abs(off))}° to the ${off > 0 ? 'right' : 'left'} of the mean`);
    const trend = s.trendDegPerH === null ? '' : Math.abs(s.trendDegPerH) < 3 ? L(' Pas de rotation de fond.', ' No persistent shift.') : L(` Tendance : ${num(Math.abs(s.trendDegPerH))}° par heure vers la ${s.trendDegPerH > 0 ? 'droite' : 'gauche'}.`, ` Trend: ${num(Math.abs(s.trendDegPerH))}° an hour to the ${s.trendDegPerH > 0 ? 'right' : 'left'}.`);
    stats.textContent = L(`Moyenne ${deg3(s.mean)} vrai, de ${deg3(s.left)} à ${deg3(s.right)} (${num(s.rangeDeg)}°). Dernier relevé ${side}.${trend}`, `Mean ${deg3(s.mean)} true, from ${deg3(s.left)} to ${deg3(s.right)} (${num(s.rangeDeg)}°). Latest reading ${side}.${trend}`);
  }

  /* ---------- briefing ---------- */
  const startAt = stepper({ label: L('Départ prévu, par quart d’heure', 'Planned start, by quarter hours'), get: () => deps.window().from / 60_000, set: (v) => deps.setStart(v * 60_000), step: 15, bigStep: 60, format: (v) => dayTime(v * 60_000), testId: 'race-start-at' });
  const shortcuts = h(
    'div.race-row',
    null,
    button(L('Au plus tôt', 'As soon as possible'), () => (deps.setStart(null), rebuild()), { testId: 'race-now' }),
    button(L('Demain', 'Tomorrow'), () => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      // Already planned for tomorrow: the hour chosen stays
      if (new Date(deps.window().from).toDateString() !== d.toDateString()) deps.setStart(d.setHours(RACE_HOUR, 0, 0, 0));
      rebuild();
    }, { testId: 'race-tomorrow' })
  );
  const hours = stepper({ label: L('Durée de course prévue', 'Expected race duration'), get: deps.hours, set: deps.setHours, step: 1, min: 1, max: 12, format: (v) => `${v} h`, testId: 'race-hours' });
  const headline = h('p.race-brief__headline', { 'data-testid': 'race-briefing', role: 'status' });
  const hourly = h('div.race-brief__table', { 'data-testid': 'race-brief-hours' });
  const table = h('div.race-brief__table');
  const byModel = h('details.race-fold', null, h('summary', null, L('Modèle par modèle', 'Model by model')), table);
  const retry = button(L('Réessayer', 'Try again'), deps.reload);

  /* ---------- right or left ---------- */
  const side = h('div.race-side', { hidden: true, 'data-testid': 'race-first-beat' });

  function drawSide(): void {
    const b = session.data.startedAt === null && session.phase !== 'racing' && session.phase !== 'finished' ? deps.firstBeat() : null;
    side.hidden = !b;
    if (!b) return;
    const minutes = (s: number) => {
      const tens = Math.round(s / 10) * 10;
      return `${Math.floor(tens / 60)} min${tens % 60 ? ` ${tens % 60} s` : ''}`;
    };
    const about = (s: number) => (s < 90 ? L(`environ ${num(Math.max(5, Math.round(s / 5) * 5))} s`, `about ${num(Math.max(5, Math.round(s / 5) * 5))} s`) : L(`environ ${minutes(s)}`, `about ${minutes(s)}`));
    const models = (n: number) => L(`${n} modèle${n > 1 ? 's' : ''} sur ${b.total}`, `${n} of ${b.total} models`);
    const [n, contrary] = b.favoured === 'right' ? [b.right, b.left] : [b.left, b.right];
    const counts = b.favoured
      ? L(`${models(n)}${contrary ? `, ${contrary} pour l’autre côté` : ''}${b.even ? `, ${b.even} sans avis` : ''}.`, `${models(n)}${contrary ? `, ${contrary} for the other side` : ''}${b.even ? `, ${b.even} without a view` : ''}.`)
      : L(`À droite : ${b.right}, à gauche : ${b.left}, sans avis : ${b.even}, sur ${b.total} modèles.`, `Right: ${b.right}, left: ${b.left}, no view: ${b.even}, of ${b.total} models.`);
    side.replaceChildren(
      h('h4.race-side__title', null, L(`Droite ou gauche sur le premier près (${num(b.beatS / 60)} min) ?`, `Right or left on the first beat (${num(b.beatS / 60)} min)?`)),
      h('p.race-side__say', null, b.favoured === 'right' ? L('Tendance : à droite', 'Tendency: right') : b.favoured === 'left' ? L('Tendance : à gauche', 'Tendency: left') : L('Pas de tendance', 'No tendency')),
      h('p', null, counts),
      ...(b.favoured
        ? [
            h('p', null, L(`Gain si c’est juste : ${about(b.gainS)}.`, `Gain if it is right: ${about(b.gainS)}.`)),
            h('p', null, L(`Perte sinon : ${about(b.lossS)}${b.against ? ', selon le modèle le plus contraire' : ', si le vent tourne autant dans l’autre sens'}.`, `Loss otherwise: ${about(b.lossS)}${b.against ? ', by the model most opposed' : ', if the wind turns as much the other way'}.`))
          ]
        : []),
      note(L('En allant au bout de chaque côté, à la vitesse de votre polaire. Effets de côte, risées et courant inégal ne sont pas comptés : l’eau a raison.', 'Going all the way to each side, at the speed of your polar. Coastal effects, puffs and uneven current are not counted: trust the water.'))
    );
  }

  function drawBriefing(): void {
    drawSide();
    const s = deps.state();
    retry.hidden = s.status !== 'error';
    if (s.status !== 'ready' || !s.briefing) {
      table.replaceChildren();
      hourly.replaceChildren();
      byModel.hidden = true;
      headline.textContent = s.status === 'loading' ? L('Chargement des modèles…', 'Loading the models…') : s.status === 'error' ? L('Prévision indisponible : pas de réseau, ou quota atteint. Saisissez le vent à la main.', 'Forecast unavailable: no network, or quota reached. Enter the wind by hand.') : s.status === 'ready' ? L('Aucun modèle ne couvre cette plage horaire.', 'No model covers these hours.') : '';
      return;
    }
    const b = s.briefing;
    const { from: a, to } = deps.window();
    const apart = Math.max(b.spreadDeg / 10, b.spreadKn / 2);
    const agree = apart <= 1 ? L('les modèles sont d’accord', 'the models agree') : apart <= 2.5 ? L('accord moyen entre modèles', 'the models agree in part') : L('les modèles divergent, fiez-vous à l’eau', 'the models disagree, trust what you see on the water');
    const turn = { right: L('rotation à droite', 'shifting right'), left: L('rotation à gauche', 'shifting left'), steady: L('direction stable', 'steady direction'), split: L('rotation incertaine, les modèles se contredisent', 'shift uncertain, the models contradict each other') }[b.rotation];
    const by = b.rotation === 'right' || b.rotation === 'left' ? L(` (jusqu’à ${num(Math.abs(b.rotationDeg))}°)`, ` (up to ${num(Math.abs(b.rotationDeg))}°)`) : '';
    headline.textContent = L(`De ${dayTime(a)} à ${clockTime(to)} : vent du ${deg3(b.twd)} vrai, ${num(b.twsKn)} nd, ${turn}${by}${b.backDeg >= SWING_DEG ? `, avec des bascules jusqu’à ${num(b.backDeg)}°` : ''}. Écart ±${num(b.spreadDeg)}° et ±${num(b.spreadKn)} nd : ${agree}.${s.stale ? ' Prévision enregistrée, hors ligne.' : ''}`, `From ${dayTime(a)} to ${clockTime(to)}: wind from ${deg3(b.twd)} true, ${num(b.twsKn)} kn, ${turn}${by}${b.backDeg >= SWING_DEG ? `, with swings of up to ${num(b.backDeg)}°` : ''}. Spread ±${num(b.spreadDeg)}° and ±${num(b.spreadKn)} kn: ${agree}.${s.stale ? ' Saved forecast, offline.' : ''}`);
    byModel.hidden = false;
    hourly.replaceChildren(
      h(
        'table.race-table',
        null,
        h('thead', null, h('tr', null, L(['Heure', 'Direction', 'Selon les modèles', 'Vent (nd)', 'Rafales'], ['Time', 'Direction', 'Across models', 'Wind (kn)', 'Gusts']).map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', null, b.hours.map((x) => h('tr', null, h('th', { scope: 'row' }, clockTime(x.t * 1000)), h('td', null, h('strong', null, deg3(x.dir))), h('td', null, Math.abs(angleDiff(x.leftDir, x.rightDir)) < 1 ? '—' : L(`${deg3(x.leftDir)} à ${deg3(x.rightDir)}`, `${deg3(x.leftDir)} to ${deg3(x.rightDir)}`)), h('td', null, num(x.kn)), h('td', null, x.gustKn === null ? '—' : num(x.gustKn)))))
      )
    );
    table.replaceChildren(
      h(
        'table.race-table',
        null,
        h('thead', null, h('tr', null, L(['Modèle', 'Début', 'Fin', 'Extrêmes', 'Moyen', 'Rafales'], ['Model', 'Start', 'End', 'Extremes', 'Mean', 'Gusts']).map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', null, b.models.map((m) => h('tr', null, h('th', { scope: 'row' }, m.label), h('td', null, deg3(m.fromDir)), h('td', null, deg3(m.toDir)), h('td', null, m.swingDeg < 1 ? '—' : L(`${deg3(m.leftDir)} à ${deg3(m.rightDir)}`, `${deg3(m.leftDir)} to ${deg3(m.rightDir)}`)), h('td', null, num(m.meanKn)), h('td', null, m.gustKn === null ? '—' : num(m.gustKn)))))
      )
    );
  }

  /* ---------- current ---------- */
  const cur = () => session.data.current;
  const set = stepper({ label: L('Porte vers (cap vrai)', 'Sets towards (true)'), get: () => cur()?.to ?? null, initial: () => 0, set: (to) => session.setCurrent({ kn: cur()?.kn ?? 0.5, to, source: 'manual' }), step: 5, bigStep: 30, wrap: true, format: deg3 });
  const drift = stepper({ label: L('Force', 'Rate'), get: () => cur()?.kn ?? null, set: (kn) => session.setCurrent({ kn, to: cur()?.to ?? 0, source: 'manual' }), step: 0.1, bigStep: 1, min: 0, max: 10, format: (v) => L(`${num(v, 1)} nd`, `${num(v, 1)} kn`) });
  const curNote = h('p.race-note', { 'data-testid': 'race-current' });

  const clearLog = holdButton(L('Effacer les relevés', 'Clear the readings'), () => session.clearLog(), 'race-clear-log');
  const curTitle = h('p.race-note', { 'data-testid': 'race-current-line' });
  const windBlock = block(L('Vent sur le parcours', 'Wind on the course'), now, from, curTitle, dir.el, force.el, useForecast);
  const before = block(L('Avant le départ', 'Before the start'), startAt.el, shortcuts, headline, side, hourly, byModel, retry);
  const measure = h('details.race-fold', { 'data-testid': 'race-measure-fold' }, h('summary', null, L('Mesurer au près', 'Measure it upwind')), h('div.race-fold__body', null, capA.el, capB.el, compute, result, angle, forget));
  const shifts = block(L('Bascules', 'Shifts'), chart, stats, h('div.race-row', null, clearLog), note(L('Chaque vent saisi ou mesuré par deux virements s’ajoute ici. En course, Kornog le mesure seul quand vous virez après 20 secondes stables sur chaque bord. Le courant indiqué plus haut est retiré ; la dérive et un courant mal connu faussent la mesure de quelques degrés.', 'Every wind you enter or measure on two tacks is added here. While racing, Kornog measures it by itself when you tack after 20 steady seconds on each tack. The current given above is taken out; leeway and a poorly known current put the measurement out by a few degrees.')));
  const usualHours = deps.hours();
  const advanced = advancedFold(
    {
      testid: 'race-wind-advanced',
      changed: () => [deps.hours() !== usualHours, session.data.settings.declination !== 0, cur()?.source === 'manual'].filter(Boolean).length,
      reset: () => {
        if (deps.hours() !== usualHours) deps.setHours(usualHours);
        session.setSetting('declination', 0);
        if (cur()?.source === 'manual') deps.forecastCurrent();
        // No forecast here: unknown, and said so
        if (cur()?.source === 'manual') session.setCurrent(null);
        rebuild();
      }
    },
    hours.el,
    declination.el,
    h('h3', null, L('Courant', 'Current')),
    curNote,
    set.el,
    drift.el,
    h('div.race-row', null, button(L('Courant prévu', 'Forecast current'), deps.forecastCurrent), button(L('Sans courant', 'No current'), () => session.setCurrent({ kn: 0, to: 0, source: 'manual' })))
  );
  const el = h(
    'div.race-view.race-view--wind',
    null,
    h('div', null, windBlock, shifts),
    h('div', null, measure),
    note(L('Girouette, speedo et compas du bord ne sont pas lus : une page web n’a pas accès au réseau NMEA, et un serveur Signal K ne répond à une page sécurisée que s’il a un certificat reconnu par le téléphone, ce qui est rare à bord.', 'The boat’s wind vane, log and compass are not read: a web page has no access to the NMEA network, and a Signal K server answers a secure page only if it has a certificate the phone recognises, which is rare on board.')),
    advanced.root
  );

  let phaseShown = '';
  function rebuild(): void {
    // Before the race the briefing comes first; then the wind of the moment does
    const first = session.phase === 'idle';
    // A fold follows the moment once, then the sailor's finger
    if (phaseShown !== session.phase) {
      phaseShown = session.phase;
      measure.open = !first;
    }
    shifts.hidden = first && session.data.log.length < 2;
    if (first && before.nextElementSibling !== windBlock) windBlock.before(before);
    if (!first && before.previousElementSibling !== measure) measure.after(before);
    const x = w();
    now.textContent = x ? `${deg3(x.twd)} ±${num(x.sigma)}°${x.twsKn === null ? '' : L(`, ${num(x.twsKn)} nd`, `, ${num(x.twsKn)} kn`)}` : L('Vent inconnu', 'Wind unknown');
    const measured = session.data.tackAngle;
    angle.hidden = forget.hidden = measured === null;
    angle.textContent = measured === null ? '' : L(`Laylines tracées avec l’angle de virement mesuré : ${num(measured)}°.`, `Laylines drawn with the measured tacking angle: ${num(measured)}°.`);
    useForecast.hidden = !x || x.source === 'forecast' || deps.state().status !== 'ready';
    for (const s of [dir, force, capA, capB, declination, startAt, hours, set, drift]) s.refresh();
    clearLog.hidden = session.data.log.length < 2;
    drawShifts();
    drawBriefing();
    const c = cur();
    curTitle.textContent = !c ? L('Courant : inconnu', 'Current: unknown') : c.kn < 0.05 ? L('Courant : nul', 'Current: none') : L(`Courant : ${num(c.kn, 1)} nd vers le ${deg3(c.to)}`, `Current: ${num(c.kn, 1)} kn towards ${deg3(c.to)}`);
    const time = c?.source === 'forecast' && c.for !== undefined ? L(`, prévu pour ${dayTime(c.for)}`, `, forecast for ${dayTime(c.for)}`) : '';
    curNote.textContent = !c ? L('Courant inconnu : laylines calculées sans lui.', 'Current unknown: laylines worked out without it.') : c.kn < 0.05 ? L(`Sans courant${time}.`, `No current${time}.`) : L(`${num(c.kn, 1)} nd vers le ${deg3(c.to)} vrai${time} (${c.source === 'forecast' ? 'modèle océanique à 8 km : ne voit ni les passes ni les veines côtières' : 'saisi à bord'}).`, `${num(c.kn, 1)} kn towards ${deg3(c.to)} true${time} (${c.source === 'forecast' ? '8 km ocean model: sees neither narrows nor inshore streams' : 'entered on board'}).`);
    advanced.sync();
  }

  return {
    el,
    rebuild,
    update(s) {
      const x = w();
      const text = x?.source === 'forecast' && x.for !== undefined ? L(`Direction : prévision pour ${dayTime(x.for, s.now)}.`, `Direction: forecast for ${dayTime(x.for, s.now)}.`) : x ? L(`Direction : ${SOURCES[x.source]}, ${since(x.at, s.now)}.`, `Direction: ${SOURCES[x.source]}, ${since(x.at, s.now)}.`) : L('Il viendra de la prévision, de votre saisie ou de vos virements.', 'It will come from the forecast, from what you enter or from your tacks.');
      if (from.textContent !== text) from.textContent = text;
    }
  };
}
