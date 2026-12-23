/**
 * « Arriver avant » : the hour the sailor wants to be there by, and what the search for the last
 * departure answers. The search itself is in routing/timing.ts.
 */
import { L, LOCALE } from '../i18n';
import { h, uid } from '../ui/dom';
import { withMargin } from './polars';
import type { Breach } from './routing/departures';
import type { LatestResult } from './routing/timing';
import '../styles/route-gates.css';

const DAY = 86_400_000;
const hm = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
const dayHm = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

function localValue(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Six in the evening, on the first day the boat can be there an hour before. */
export function suggestedArrival(soonestMs: number): number {
  const d = new Date(soonestMs);
  const six = (days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 18).getTime();
  return six(0) - soonestMs >= 3_600_000 ? six(0) : six(1);
}

const WHY: Record<Breach, string> = {
  wind: L('vent', 'wind'),
  gust: L('rafales', 'gusts'),
  wave: L('vagues', 'waves'),
  night: L('nuit', 'night'),
  stream: L('courant contraire dans un passage', 'foul stream in a narrow passage'),
  crossStream: L('courant de travers dans un passage', 'cross stream in a narrow passage'),
  windAgainstStream: L('vent contre courant dans un passage', 'wind against stream in a narrow passage'),
  gate: L('heure du passage', 'hour of the passage'),
  gustUnknown: L('rafales inconnues', 'gusts unknown'),
  waveUnknown: L('vagues inconnues', 'waves unknown')
};

/** What was found, in one or two sentences. */
export function latestText(r: LatestResult, byMs: number, marginPct: number): string {
  const { found } = r;
  const margin = L(`${marginPct} %`, `${marginPct}%`);
  if (found) {
    const time = (ms: number) => (sameDay(ms, byMs) ? hm : dayHm).format(ms);
    const late = marginPct > 0 ? L(`, ${time(withMargin(found.departureMs, found.etaMs, marginPct))} avec la marge de ${margin}`, `, ${time(withMargin(found.departureMs, found.etaMs, marginPct))} with the ${margin} margin`) : '';
    return L(`Dernier départ dans vos limites : ${time(found.departureMs)}. Arrivée prévue ${time(found.etaMs)}${late}.`, `Latest departure within your limits: ${time(found.departureMs)}. Expected arrival ${time(found.etaMs)}${late}.`);
  }
  if (r.inTime > 0) return L(`Aucun départ n’arrive avant ${hm.format(byMs)} dans vos limites : ${r.breaches.slice(0, 3).map((b) => WHY[b]).join(', ')}.`, `No departure arrives before ${hm.format(byMs)} within your limits: ${r.breaches.slice(0, 3).map((b) => WHY[b]).join(', ')}.`);
  if (r.soonestMs !== null) {
    const soonest = (sameDay(r.soonestMs, byMs) ? hm : dayHm).format(r.soonestMs);
    return L(`Trop tôt : en partant maintenant ou plus tard, vous arrivez au mieux à ${soonest}${marginPct > 0 ? `, marge de ${margin} comprise` : ''}.`, `Too soon: leaving now or later, the earliest you arrive is ${soonest}${marginPct > 0 ? `, ${margin} margin included` : ''}.`);
  }
  return L(`Le dernier départ ne peut pas être calculé. ${r.reason ?? ''}`, `The latest departure cannot be calculated. ${r.reason ?? ''}`).trim();
}

export interface ArriveBefore {
  root: HTMLElement;
  show: (byMs: number) => void;
  hide: () => void;
  byMs: () => number;
  /** Under the field: the search, its answer or why there is none. */
  say: (text: string) => void;
}

export function createArriveBefore(opts: { onChange: () => void; now?: () => number }): ArriveBefore {
  const now = opts.now ?? Date.now;
  let by = now() + DAY;
  const id = uid('route-arrive');
  const noteId = `${id}-note`;
  const input = h('input.input', { id, type: 'datetime-local', step: '60', 'aria-describedby': noteId });
  const note = h('p.arrive__note', { id: noteId, role: 'status', 'data-testid': 'route-arrive-note' });
  const root = h('div.arrive', { hidden: true }, h('label.field.route__when-field', { for: id }, L('Arriver avant', 'Arrive before'), input), note);
  const say = (text: string) => {
    note.textContent = text;
  };
  input.addEventListener('change', () => {
    const t = new Date(input.value).getTime();
    const bad = !Number.isFinite(t) ? L('Entrez un jour et une heure.', 'Enter a day and a time.') : t <= now() ? L('Cette heure est déjà passée : choisissez-en une à venir.', 'That time has already passed: choose one still to come.') : null;
    if (bad) {
      input.setAttribute('aria-invalid', 'true');
      return say(bad);
    }
    input.removeAttribute('aria-invalid');
    by = t;
    say('');
    opts.onChange();
  });
  return {
    root,
    byMs: () => by,
    say,
    show: (ms) => {
      by = ms;
      input.value = localValue(ms);
      input.removeAttribute('aria-invalid');
      say('');
      root.hidden = false;
    },
    hide: () => {
      root.hidden = true;
    }
  };
}
