/** The other boats of the review: their files, names and colours, the gaps at the cursor, the order at each mark. */
import { L } from '../i18n';
import type { LatLon } from '../tools/geo';
import type { TrackPoint } from '../tools/logbook';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { positionAt, smoothTrack, type Sample } from './analysis';
import { MARK_KINDS, type Course } from './course';
import { boatStyle, gapAt, MAX_RIVALS, passages, standings, type FleetBoat } from './fleet';
import { MAX_GPX_BYTES, parseGpx, TOO_LARGE } from './gpx';
import type { BoatAt } from './ui-map';
import { distanceText, duration, note } from './ui-parts';

interface Rival extends FleetBoat {
  /** Its number, less one: colour, line and place in the list, kept while others come and go. */
  n: number;
  name: string;
  points: Sample[];
  gap: HTMLElement;
}

export function nearest(s: Sample[], t: number): number {
  let lo = 0;
  let hi = s.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (s[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function sampleAt(s: Sample[], t: number): BoatAt | null {
  const p = positionAt(s, t);
  return p && { ...p, cog: s[nearest(s, t)].cog };
}

const MAX_NAME = 30;

export function createFleet(changed: () => void, renamed: () => void) {
  let rivals: Rival[] = [];
  let own: FleetBoat = { points: [], passed: [] };
  let marks: string[] = [];

  const list = h('ol.race-fleet__list', { 'data-testid': 'race-fleet' });
  const table = h('div.race-scroll', { tabindex: '0', role: 'region', 'aria-label': L('Ordre et écarts à chaque marque', 'Order and gaps at each mark'), 'data-testid': 'race-standings' });
  const legend = note(L('Rang et retard sur le premier, lus sur les traces seules : ni côté de la marque, ni pénalité. « — » : pas vu à cette marque.', 'Place and time behind the first, read from the tracks alone: neither the side of the mark nor penalties. “—”: not seen at that mark.'));
  const kept = note(L('Les traces ajoutées ne quittent pas cet appareil et ne sont pas gardées.', 'Tracks added never leave this device and are not kept.'));
  const el = h('div.race-fleet', null, table, legend, list, kept);

  function row(r: Rival): HTMLElement {
    const style = boatStyle(r.n);
    const name = h('input.race-input', {
      value: r.name,
      maxlength: String(MAX_NAME),
      'aria-label': L(`Nom du bateau ${r.n + 1}`, `Name of boat ${r.n + 1}`),
      onchange: () => {
        r.name = name.value.trim() || L(`Bateau ${r.n + 1}`, `Boat ${r.n + 1}`);
        name.value = r.name;
        drop.setAttribute('aria-label', L(`Retirer ${r.name}`, `Remove ${r.name}`));
        paintTable();
        renamed();
      }
    });
    const drop = h('button.race-btn', {
      type: 'button',
      'aria-label': L(`Retirer ${r.name}`, `Remove ${r.name}`),
      onclick: () => {
        rivals = rivals.filter((x) => x !== r);
        changed();
      }
    }, icon(ICONS.close));
    return h('li.race-fleet__boat', null, h('span.race-fleet__key', { 'aria-hidden': 'true', style: `--boat: var(${style.token}); border-bottom-style: ${style.line}` }, String(r.n + 1)), name, drop, r.gap);
  }

  function paintTable(): void {
    const boats = [{ name: L('Moi', 'Me'), own: true, passed: own.passed }, ...rivals.map((r) => ({ name: r.name, own: false, passed: r.passed }))];
    // Marks nobody was seen at say nothing
    const shown = marks.map((_, k) => k).filter((k) => boats.some((b) => typeof b.passed[k] === 'number'));
    table.hidden = legend.hidden = !rivals.length || !shown.length;
    if (table.hidden) return;
    const places = standings(boats.map((b) => b.passed));
    // Best first: the one seen furthest along the course, then the earliest there
    const last = (p: (number | null)[]) => p.reduce<number>((a, t, k) => (t === null ? a : k), -1);
    const order = [...boats.keys()].sort((a, b) => {
      const [p, q] = [boats[a].passed, boats[b].passed];
      return last(q) - last(p) || (p[last(p)] ?? 0) - (q[last(q)] ?? 0);
    });
    const cell = (i: number, k: number) => {
      const s = places[i][k];
      if (!s) return h('td', null, '—');
      return h('td', null, L(`${s.rank}${s.rank === 1 ? 'er' : 'e'}`, `${s.rank}${['th', 'st', 'nd', 'rd'][s.rank] ?? 'th'}`), h('small', null, s.rank === 1 ? '' : ` +${duration(s.gapS)}`));
    };
    table.replaceChildren(
      h(
        'table.race-table.race-standings',
        null,
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, L('Bateau', 'Boat')), shown.map((k) => h('th', { scope: 'col' }, marks[k])))),
        h('tbody', null, order.map((i) => h('tr', { 'data-own': String(boats[i].own) }, h('th', { scope: 'row' }, boats[i].name), shown.map((k) => cell(i, k)))))
      )
    );
  }

  return {
    el,
    full: () => rivals.length >= MAX_RIVALS,
    /** The single other boat, whose gap is read in large. */
    only: (): Sample[] | null => (rivals.length === 1 ? rivals[0].points : null),
    tracks: (): { n: number; points: Sample[] }[] => rivals.map(({ n, points }) => ({ n, points })),
    boatsAt: (t: number) => rivals.map((r) => ({ n: r.n, name: r.name, at: sampleAt(r.points, t) })),

    /** Reads the files one after the other; the answer says what was and was not taken. */
    async add(files: File[]): Promise<string> {
      const refused: string[] = [];
      let taken = 0;
      let tooMany = false;
      for (const f of files) {
        if (rivals.length >= MAX_RIVALS) {
          tooMany = true;
          break;
        }
        const r = f.size > MAX_GPX_BYTES ? TOO_LARGE : parseGpx(await f.text().catch(() => ''));
        if (!r.ok) {
          refused.push(L(`${f.name} : ${r.error}`, `${f.name}: ${r.error}`));
          continue;
        }
        const n = Array.from({ length: MAX_RIVALS }, (_, i) => i).find((i) => !rivals.some((x) => x.n === i))!;
        const name = (r.named ? r.name : f.name.replace(/\.gpx$/i, '')).slice(0, MAX_NAME);
        rivals.push({ n, name, points: smoothTrack(r.points), passed: [], gap: h('span.race-fleet__gap') });
        rivals.sort((a, b) => a.n - b.n);
        taken++;
      }
      const s = taken > 1 ? 's' : '';
      return [
        taken ? L(`${taken} trace${s} ajoutée${s}.`, `${taken} track${s} added.`) : '',
        ...refused,
        tooMany ? L('Pas plus de neuf bateaux à la fois avec le vôtre.', 'No more than nine boats at once with yours.') : ''
      ]
        .filter(Boolean)
        .join(' ');
    },

    load(track: TrackPoint[], course: Course, line: { pin: LatLon; committee: LatLon } | null, gunAt: number | null): void {
      own = { points: track, passed: passages(track, course, line, gunAt) };
      for (const r of rivals) r.passed = passages(r.points, course, line, gunAt);
      marks = [L('Départ', 'Start'), ...course.marks.map((m, i) => (m.kind === 'finish' ? MARK_KINDS.finish : `${i + 1}. ${MARK_KINDS[m.kind]}`))];
      list.replaceChildren(...rivals.map(row));
      list.hidden = kept.hidden = !rivals.length;
      paintTable();
    },

    /** Gaps at the moment of the cursor. */
    seek(t: number, axis: number): void {
      const [first, end] = [own.points[0], own.points[own.points.length - 1]];
      for (const r of rivals) {
        const together = r.points[0].t < end.t && r.points[r.points.length - 1].t > first.t;
        const g = together ? gapAt(r, own, t, axis) : null;
        if (!together) r.gap.textContent = L('pas en course en même temps que vous : vérifiez les heures de la trace', 'not racing at the same time as you: check the times of the track');
        else if (!g) r.gap.textContent = L('pas en route à cet instant', 'not sailing at that moment');
        else if (g.marks) {
          const n = Math.abs(g.marks);
          r.gap.textContent = L(`${n} marque${n > 1 ? 's' : ''} ${g.marks > 0 ? 'devant' : 'derrière'}`, `${n} mark${n > 1 ? 's' : ''} ${g.marks > 0 ? 'ahead' : 'behind'}`);
        } else r.gap.textContent = L(`${distanceText(Math.abs(g.aheadM))} ${g.aheadM >= 0 ? 'devant' : 'derrière'}, à ${distanceText(g.apartM)} de vous`, `${distanceText(Math.abs(g.aheadM))} ${g.aheadM >= 0 ? 'ahead' : 'behind'}, ${distanceText(g.apartM)} from you`);
      }
    }
  };
}
