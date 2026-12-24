/**
 * The night mode of the screens used under way is of the whole screen: one bright map beside a red panel
 * is enough to undo half an hour of night vision. The map on screen is darkened where it is, with no
 * other style to load: at sea there may be no network to load it from.
 */
import { h } from './dom';

const asking = new Set<string>();
let veil: HTMLElement | null = null;
let dayColor: string | null = null;

/** Safari needs a moment to see a colour along the edge. */
const DAY_SHOWN_MS = 1000;
let edges: HTMLElement[] = [];
let darkBars = false;
let hiding: ReturnType<typeof setTimeout> | undefined;

/**
 * Safari on iPhone gives its bars the colour of what is fixed along the edges of the page, and keeps the last one
 * it saw: two dark lines at night, then the colour of the day for a moment. Called after the night of a view changes.
 */
export function paintBars(): void {
  const root = document.documentElement;
  const night = root.dataset.night === 'on' || root.hasAttribute('data-race-night');
  if (night === darkBars) return;
  darkBars = night;
  clearTimeout(hiding);
  // Made anew each time: Safari looks at the edges when something fixed appears there, not when it changes colour
  edges.forEach((e) => e.remove());
  edges = ['', '.night-edge--bottom'].map((c) => h(`div.night-edge${c}`, { 'aria-hidden': 'true', dataset: { show: night ? 'night' : 'day' } }));
  document.body.append(...edges);
  if (!night) hiding = setTimeout(() => edges.forEach((e) => e.remove()), DAY_SHOWN_MS);
}

/** `who` asks for the night, or no longer does; the screen is dark as long as one view asks for it. */
export function setNight(who: 'nav' | 'cockpit', on: boolean): void {
  if (on) asking.add(who);
  else asking.delete(who);
  const night = asking.size > 0;
  const root = document.documentElement;
  if (night) root.dataset.night = 'on';
  else delete root.dataset.night;
  paintBars();
  if (!veil) {
    if (!night) return;
    veil = h('div.night-veil', { 'aria-hidden': 'true' });
    (document.getElementById('app') ?? document.body).append(veil);
  }
  veil.hidden = !night;
  // Android paints its bars in this colour (Safari keeps its own)
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) return;
  if (night) dayColor ??= meta.content;
  meta.content = night ? '#000000' : (dayColor ?? meta.content);
  if (!night) dayColor = null;
}
