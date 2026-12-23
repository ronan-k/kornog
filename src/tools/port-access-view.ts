/** The line about getting in or out of a port, with the way to its sill calculator. */
import type { AppContext } from '../app';
import { L } from '../i18n';
import { h, icon } from '../ui/dom';
import { ICONS } from '../ui/icons';
import type { LatLon } from './geo';
import type { UnitPrefs } from '../data/units';
import { portAccess, portTide, tideWords, type PortAccess } from './port-tide';
import { sillNear } from './sill';
import '../styles/route-arrival.css';

/** The calculator is drawn once the tab has its data: looked for this long. */
const WAIT_MS = 10_000;

type Place = LatLon & { name?: string };
type Context = Pick<AppContext, 'store'>;

/** Opens the « Mer » tab of that place, on its sill calculator; `onChange` once it is closed with another sill. */
export function openSill(ctx: Context, place: Place, onChange?: () => void): void {
  const typed = () => JSON.stringify(sillNear(place.lat, place.lon));
  const before = typed();
  ctx.store.update({ point: { lat: place.lat, lon: place.lon, ...(place.name ? { name: place.name } : {}), tab: 'sea' } });
  const off = ctx.store.subscribe?.((state) => {
    if (state.point) return;
    off?.();
    if (typed() !== before) onChange?.();
  });
  const until = Date.now() + WAIT_MS;
  const look = () => {
    const fold = document.querySelector<HTMLDetailsElement>('.point-panel:not([hidden]) .sill__fold');
    if (!fold) return Date.now() < until ? void setTimeout(look, 150) : undefined;
    fold.open = true;
    fold.scrollIntoView({ block: 'nearest' });
    fold.querySelector('summary')?.focus({ preventScroll: true });
  };
  setTimeout(look, 0);
}

export function accessNode(ctx: Context, place: Place, access: PortAccess, onChange?: () => void): HTMLElement {
  return h(
    'div.port-access',
    { class: access.kind === 'shut' ? 'port-access--shut' : undefined, 'data-testid': 'route-port-access' },
    icon(access.kind === 'shut' ? ICONS.alert : access.kind === 'open' ? ICONS.check : ICONS.info),
    h('p', null, access.text, ' ', h('button.port-access__link', { type: 'button', onclick: () => openSill(ctx, place, onChange) }, access.kind === 'low' ? L('Calculer un seuil', 'Work out a sill') : L('Voir le seuil', 'See the sill')))
  );
}

export interface PortEnds {
  /** What stands in the way of a plain « all is well », the arrival first; null when nothing does. */
  caution: PortAccess | null;
  /** The same in words, for the sheet. */
  texts: string[];
  nodes: () => HTMLElement[];
  /** « marée 1,1 m, basse mer 12:14 (0,8 m) » at each end, where a port tide is known. */
  tides: { departure: string | null; arrival: string | null };
}

/** Both ends of a passage; `etaMs` null when no hour of arrival can be given. */
export function portEnds(ctx: Context, from: Place, to: Place, departureMs: number, etaMs: number | null, units: UnitPrefs, onChange?: () => void): PortEnds {
  const words = (p: Place, t: number | null) => {
    const tide = t === null ? null : portTide(p, t);
    return tide && tideWords(tide, units);
  };
  const arrival = etaMs === null ? null : portAccess(to, etaMs, 'arrival', units);
  const departure = portAccess(from, departureMs, 'departure', units);
  const told = [...(arrival ? [{ place: to, access: arrival }] : []), ...(departure ? [{ place: from, access: departure }] : [])];
  const wary = told.map((x) => x.access).filter((a) => a.kind !== 'open');
  return {
    caution: wary.find((a) => a.kind === 'shut') ?? wary[0] ?? null,
    texts: told.map((x) => x.access.text),
    nodes: () => told.map((x) => accessNode(ctx, x.place, x.access, onChange)),
    tides: { departure: words(from, departureMs), arrival: words(to, etaMs) }
  };
}
