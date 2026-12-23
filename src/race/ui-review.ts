/** After the race: replay, what each tack and gybe cost, speed against the polar, and a second boat. */
import { L, LOCALE } from '../i18n';
import { safeStorage } from '../state/storage';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { rad } from '../tools/geo';
import { gpxFileName, Logbook, toGpx, type TrackPoint } from '../tools/logbook';
import { angleDiff } from '../tools/nav-math';
import type { Polar, SailSettings } from '../tools/polars';
import { analyse, compareAt, FREE_M, legAxis, smoothTrack, type Analysis, type Maneuver, type Sample } from './analysis';
import { MAX_GPX_BYTES, parseGpx, TOO_LARGE } from './gpx';
import { eventName } from './store';
import { createFleet, nearest, sampleAt } from './ui-fleet';
import type { BoatAt } from './ui-map';
import { block, button, choice, clockTime, distanceText, duration, holdButton, note, num, readout } from './ui-parts';
import { gunReview, startTiming } from './ui-gun';
import type { RaceUi, RaceView } from './ui-types';

type Source = 'race' | 'log' | 'file';

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export function createReviewView(ui: RaceUi, boat: () => { polar: Polar; sail: SailSettings }): RaceView {
  const { session } = ui;
  let source: Source = 'race';
  let file: { name: string; points: TrackPoint[] } | null = null;
  let own: Sample[] = [];
  let result: Analysis | null = null;
  let at = 0;
  let playing: ReturnType<typeof setInterval> | undefined;
  let visible = false;
  let shownFor = '';

  /* ---------- sources ---------- */
  const status = h('p.race-note', { role: 'status', 'data-testid': 'race-import-status' });
  const which = choice<Source>(L('Trace à analyser', 'Track to review'), [['race', L('Cette course', 'This race')], ['log', L('Journal', 'Logbook')], ['file', L('Fichier', 'File')]], () => source, (v) => {
    source = v;
    if (v === 'file' && !file) pickFile('own');
    load();
  });
  const input = h('input', { type: 'file', accept: '.gpx,application/gpx+xml,application/xml,text/xml', hidden: true, 'data-testid': 'race-gpx-input' });
  const fleet = createFleet(() => load(), () => ui.map.drawBoats(boatAt(own), fleet.boatsAt(at)));
  let into: 'own' | 'rival' = 'own';
  const pickFile = (to: 'own' | 'rival') => {
    into = to;
    input.multiple = to === 'rival';
    input.click();
  };
  input.addEventListener('change', async () => {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (!files.length) return;
    if (into === 'rival') {
      status.textContent = L('Lecture des traces…', 'Reading the tracks…');
      status.textContent = await fleet.add(files);
      load();
      return;
    }
    const f = files[0];
    const r = f.size > MAX_GPX_BYTES ? TOO_LARGE : parseGpx(await f.text().catch(() => ''));
    if (!r.ok) {
      status.textContent = L(`${f.name} : ${r.error}`, `${f.name}: ${r.error}`);
      return;
    }
    status.textContent = L(`${r.name} : ${r.points.length} points, de ${clockTime(r.points[0].t)} à ${clockTime(r.points[r.points.length - 1].t)}.`, `${r.name}: ${r.points.length} points, from ${clockTime(r.points[0].t)} to ${clockTime(r.points[r.points.length - 1].t)}.`);
    file = r;
    source = 'file';
    which.refresh();
    load();
  });
  const compare = button(L('Ajouter d’autres bateaux', 'Add other boats'), () => pickFile('rival'), { testId: 'race-compare' });
  const save = button(L('Exporter en GPX', 'Export as GPX'), () => {
    const points = pointsOf(source);
    const url = URL.createObjectURL(new Blob([toGpx(points, L('Régate Kornog', 'Kornog race'))], { type: 'application/gpx+xml' }));
    h('a', { href: url, download: gpxFileName(points, Date.now()).replace('trace', L('regate', 'race')) }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }, { testId: 'race-export' });

  /** The race from the gun to the finish; before a start, all that was recorded. */
  function pointsOf(s: Source): TrackPoint[] {
    if (s === 'file') return file?.points ?? [];
    if (s === 'log') return new Logbook(safeStorage()).points;
    const { gunAt } = session.data.timer;
    const end = session.data.finishedAt ?? Infinity;
    const all = session.track.points;
    const race = gunAt === null ? all : all.filter((p) => p.t >= gunAt && p.t <= end + 1000);
    return race.length > 1 ? race : all;
  }

  /* ---------- replay ---------- */
  const slider = h('input.race-slider', { type: 'range', min: '0', max: '1', step: '1', value: '0', 'aria-label': L('Instant de la course', 'Moment of the race'), 'data-testid': 'race-slider', oninput: () => seek(Number(slider.value)) });
  const time = h('output.race-replay__time', { 'data-testid': 'race-replay-time' });
  const play = h('button.race-btn.race-replay__play', { type: 'button', 'aria-label': L('Lire', 'Play'), onclick: () => (playing ? pause() : start()) }, icon(ICONS.play));
  const speed = readout(L('Vitesse', 'Speed'), 'race-replay-speed');
  const angle = readout(L('Angle au vent', 'Wind angle'), 'race-replay-twa');
  const gap = readout(L('Sur l’autre bateau', 'Against the other boat'), 'race-replay-gap', 'race-num--wide');
  const replay = h('div.race-replay', null, h('div.race-replay__bar', null, play, slider, time), h('div.race-grid', null, speed.el, angle.el, gap.el));

  function pause(): void {
    clearInterval(playing);
    playing = undefined;
    play.setAttribute('aria-label', L('Lire', 'Play'));
    play.replaceChildren(icon(ICONS.play));
  }
  function start(): void {
    if (own.length < 2) return;
    if (at >= own[own.length - 1].t) at = own[0].t;
    play.setAttribute('aria-label', L('Pause', 'Pause'));
    play.replaceChildren(icon(ICONS.pause));
    // The whole race in about a minute, never slower than 10 times real time
    const step = Math.max(1000, (own[own.length - 1].t - own[0].t) / 600);
    playing = setInterval(() => {
      const next = at + step;
      if (next >= own[own.length - 1].t) pause();
      seek(next);
    }, 100);
  }

  function seek(t: number): void {
    if (own.length < 2) return;
    at = Math.min(own[own.length - 1].t, Math.max(own[0].t, t));
    slider.value = String(at);
    time.textContent = new Date(at).toLocaleTimeString(LOCALE);
    slider.setAttribute('aria-valuetext', time.textContent);
    const s = own[nearest(own, at)];
    const wind = windAt(at);
    const twa = s.cog === null || !wind ? null : Math.abs(angleDiff(s.cog, wind.twd));
    speed.set(num(s.sogKn, 1), L('nd', 'kn'), twa === null ? '' : L(`VMG ${num(Math.abs(s.sogKn * Math.cos(rad(twa))), 1)} nd`, `VMG ${num(Math.abs(s.sogKn * Math.cos(rad(twa))), 1)} kn`));
    angle.set(twa === null ? '—' : num(twa), twa === null ? '' : '°', wind ? '' : L('vent inconnu', 'wind unknown'));
    const only = fleet.only();
    const c = only ? compareAt(own, only, at, axis(at)) : null;
    gap.el.hidden = !only;
    gap.set(c ? distanceText(Math.abs(c.aheadM)) : '—', '', c ? L(`${c.aheadM >= 0 ? 'devant' : 'derrière'}, à ${distanceText(c.apartM)} de lui`, `${c.aheadM >= 0 ? 'ahead' : 'behind'}, ${distanceText(c.apartM)} apart`) : L('pas en route à cet instant', 'not sailing at that moment'), c ? (c.aheadM >= 0 ? 'good' : 'warn') : 'plain');
    fleet.seek(at, axis(at));
    ui.map.drawBoats(boatAt(own), fleet.boatsAt(at));
  }

  const boatAt = (s: Sample[]): BoatAt | null => sampleAt(s, at);

  const windAt = (t: number) => (session.data.wind || session.data.log.length ? session.windAt(t) : null);

  const axis = (t: number): number => legAxis(own, t, windAt(t)?.twd ?? null);

  /* ---------- results ---------- */
  const summary = h('p.race-summary', { 'data-testid': 'race-summary' });
  const events = h('ol.race-events');
  const gunNote = h('p', { hidden: true, 'data-testid': 'race-review-gun' });
  const maneuvers = h('div', { 'data-testid': 'race-maneuvers' });
  const points = h('div', { 'data-testid': 'race-points' });

  function maneuverRow(m: Maneuver): HTMLElement {
    return h('li', null, h('button.race-maneuver', { type: 'button', onclick: () => (pause(), seek(m.t)) }, h('span', null, new Date(m.t).toLocaleTimeString(LOCALE)), h('strong', null, L(`${m.kind === 'tack' ? 'Virement' : 'Empannage'} vers ${m.to === 'starboard' ? 'tribord' : 'bâbord'} amure`, `${m.kind === 'tack' ? 'Tack' : 'Gybe'} onto ${m.to === 'starboard' ? 'starboard' : 'port'} tack`)), h('span', null, m.lossM === null ? L('coût non mesurable', 'cost cannot be measured') : m.lossM <= FREE_M ? L('sans perte', 'no loss') : L(`${num(m.lossM)} m, ${num(m.lossS!)} s perdus`, `${num(m.lossM)} m, ${num(m.lossS!)} s lost`))));
  }

  function mean(kind: Maneuver['kind']): string | null {
    const all = result!.maneuvers.filter((m) => m.kind === kind);
    if (!all.length) return null;
    const known = all.filter((m) => m.lossM !== null);
    const name = kind === 'tack' ? L('virement', 'tack') : L('empannage', 'gybe');
    const plural = `${all.length} ${name}${all.length > 1 ? 's' : ''}`;
    return known.length ? L(`${plural}, ${num(known.reduce((a, m) => a + m.lossM!, 0) / known.length)} m perdus en moyenne`, `${plural}, ${num(known.reduce((a, m) => a + m.lossM!, 0) / known.length)} m lost on average`) : plural;
  }

  const empty = h('p.race-note', null);
  const body = h('div.race-review__body', null, summary, events, gunNote, block(L('Virements et empannages', 'Tacks and gybes'), maneuvers), block(L('Allures et vitesse', 'Points of sail and speed'), points));
  const wipe = holdButton(L('Nouvelle course', 'New race'), () => {
    session.newRace();
    load();
    ui.say(L('Trace, vent et chrono effacés. La ligne et le parcours restent.', 'Track, wind and timer cleared. The line and the course stay.'));
  }, 'race-new');
  const el = h(
    'div.race-view.race-view--review',
    null,
    which.el,
    input,
    empty,
    replay,
    h('div.race-row', null, compare, save),
    status,
    fleet.el,
    body,
    h('div.race-row', null, wipe),
    note(L('Le coût d’une manœuvre compare le chemin gagné sur l’axe du vent, de 10 s avant à 30 s après, à celui des 25 s stables de chaque côté. Un GPS de téléphone donne ce coût à une dizaine de mètres près : comparez des moyennes, pas un virement isolé.', 'The cost of a manoeuvre compares the ground made along the wind axis, from 10 s before to 30 s after, with that of the 25 steady seconds on either side. A phone GPS gives this cost to within about ten metres: compare averages, not a single tack.'))
  );

  function load(): void {
    pause();
    own = smoothTrack(pointsOf(source));
    const ok = own.length > 1;
    for (const x of [replay, body]) x.hidden = !ok;
    save.disabled = !ok;
    compare.disabled = !ok || fleet.full();
    fleet.el.hidden = !ok;
    empty.hidden = ok;
    empty.textContent = source === 'race' ? L('Rien d’enregistré. Kornog garde la trace dès le lancement du compte à rebours, écran allumé.', 'Nothing recorded. Kornog keeps the track from the moment the countdown starts, with the screen on.') : source === 'log' ? L('Le journal de bord est vide. Il s’enregistre depuis « Ma position ».', 'The logbook is empty. It is recorded from “My position”.') : L('Choisissez un fichier GPX.', 'Choose a GPX file.');
    if (!ok) {
      ui.map.drawTracks([], []);
      ui.map.drawBoats(null, []);
      return;
    }
    const wind = windAt(own[0].t);
    result = analyse(own, { ...boat(), windAt: (t) => windAt(t) ?? { twd: 0, twsKn: null } });
    summary.textContent = L(`${distanceText(result.distanceM)} en ${duration(result.durationS)}, ${num(result.meanKn, 1)} nd de moyenne${result.bestKn === null ? '' : `, ${num(result.bestKn, 1)} nd au mieux sur 30 s`}.${wind ? '' : ' Donnez le vent (onglet Vent) pour lire les virements et les allures.'}`, `${distanceText(result.distanceM)} in ${duration(result.durationS)}, ${num(result.meanKn, 1)} kn on average${result.bestKn === null ? '' : `, ${num(result.bestKn, 1)} kn at best over 30 s`}.${wind ? '' : ' Enter the wind (Wind tab) to see tacks, gybes and points of sail.'}`);
    const gun = session.data.timer.gunAt;
    events.hidden = source !== 'race' || !session.data.events.length;
    events.replaceChildren(...session.data.events.map((e) => {
      const when = gun === null ? clockTime(e.t) : e.kind === 'start' ? (startTiming(session.data)?.text ?? duration((e.t - gun) / 1000)) : duration((e.t - gun) / 1000);
      return h('li', null, L(`${eventName(e)} : ${when}`, `${eventName(e)}: ${when}`));
    }));
    const doubt = source === 'race' ? session.gunDoubt : null;
    gunNote.hidden = !doubt;
    gunNote.textContent = doubt ? gunReview(doubt) : '';
    const lines = wind ? [mean('tack'), mean('gybe')].filter((x): x is string => x !== null) : [];
    maneuvers.replaceChildren(h('p.race-note', null, wind ? (lines.length ? `${cap(lines.join(L(' ; ', '; ')))}.` : L('Aucune manœuvre repérée.', 'No manoeuvre found.')) : L('Vent inconnu.', 'Wind unknown.')), h('ol.race-maneuvers', null, wind ? result.maneuvers.map(maneuverRow) : []));
    points.replaceChildren(
      ...(wind
        ? result.byPoint.map((b) =>
            h('div.race-share', null, h('span.race-share__name', null, cap(b.point)), h('span.race-share__track', { 'aria-hidden': 'true' }, h('span.race-share__fill', { style: `width:${num(b.share * 100).replace(/\s/g, '')}%` })), h('span.race-share__value', null, L(`${num(b.share * 100)} % du temps, ${num(b.meanKn, 1)} nd${b.percent === null ? '' : `, ${num(b.percent)} % de la cible`}`, `${num(b.share * 100)}% of the time, ${num(b.meanKn, 1)} kn${b.percent === null ? '' : `, ${num(b.percent)}% of target`}`)))
          )
        : [h('p.race-note', null, L('Vent inconnu.', 'Wind unknown.'))])
    );
    const { gunAt } = session.data.timer;
    // A track of another day has nothing to do with this start
    fleet.load(own, session.data.course, session.line, gunAt !== null && gunAt >= own[0].t - 60_000 && gunAt < own[own.length - 1].t ? gunAt : null);
    slider.min = String(own[0].t);
    slider.max = String(own[own.length - 1].t);
    slider.step = '1000';
    if (visible) {
      ui.map.drawTracks(own, fleet.tracks());
      ui.fit([...own, ...fleet.tracks().flatMap((b) => b.points)]);
    }
    seek(at >= own[0].t && at <= own[own.length - 1].t ? at : own[0].t);
  }

  return {
    el,
    update: () => undefined,
    rebuild() {
      // The wind changes the analysis; the track grows on its own until the finish
      const key = JSON.stringify([session.data.finishedAt, session.data.wind?.twd, session.data.wind?.twsKn, session.data.log.length]);
      if (visible && key !== shownFor) load();
      shownFor = key;
    },
    shown() {
      visible = true;
      load();
    },
    hidden() {
      visible = false;
      pause();
      ui.map.drawTracks([], []);
      ui.map.drawBoats(null, []);
    }
  };
}
