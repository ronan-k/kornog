/**
 * Keep a few places in the free part of the map while someone needs to see them together: an anchor and the boat that drags. Framed when asked, then again only when
 * one of them leaves that part, and no more once the sailor has put a hand on the map.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';
import { visiblePadding, type Box, type Cover, type Padding } from './fit-padding';

/** Air around the places: a marker and its ring, which grow with the text. */
const margin = () => 2.25 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
/** A place closer than this to the edge of the free part is about to leave it. */
const EDGE = 12;
/** Whatever may be drawn over the map while a boat is followed. */
const PANELS = '.nav-hud, .anchor-alarm, .top-left, .toolbar, .top-right, .drawer, .tool-sheet, .point-panel, .live, .bottom > *, .notices';

interface Place {
  lat: number;
  lon: number;
}

/** The part of the map no panel hides where a few places fit best: the roomiest rectangle, never a thin strip. */
export function freePart(map: Box, panels: readonly Box[]): Box {
  const over = panels.filter((p) => p.left < map.right && p.right > map.left && p.top < map.bottom && p.bottom > map.top);
  const tops = [map.top, ...over.map((p) => p.bottom)];
  const lefts = [map.left, ...over.map((p) => p.right)];
  const rights = [map.right, ...over.map((p) => p.left)];
  let best = map;
  let most = 0;
  for (const top of tops) {
    for (const left of lefts) {
      for (const right of rights) {
        // The first panel met on the way down closes the rectangle
        const under = over.filter((p) => p.left < right && p.right > left && p.bottom > top);
        const bottom = Math.min(map.bottom, ...under.map((p) => p.top));
        const [w, h] = [right - left, bottom - top];
        const room = w <= 0 || h <= 0 ? 0 : Math.min(w, h) ** 2 * Math.max(w, h);
        if (room > most) [best, most] = [{ left, top, right, bottom }, room];
      }
    }
  }
  return best;
}

export class Framing {
  private on = false;
  private maxZoom = 16;
  private touched = () => (this.on = false);

  constructor(private map: MapLibreMap, private still: () => boolean) {
    for (const type of ['pointerdown', 'wheel', 'keydown']) map.getCanvasContainer().addEventListener(type, this.touched, { passive: true });
    map.on('movestart', (e: { originalEvent?: unknown; framing?: boolean }) => e.originalEvent && !e.framing && this.touched());
  }

  /** The map is held on places right now. */
  get active(): boolean {
    return this.on;
  }

  show(places: Place[], maxZoom = 16): void {
    this.on = true;
    this.maxZoom = maxZoom;
    this.fit(places);
  }

  /** The places have moved. */
  keep(places: Place[]): void {
    if (!this.on) return;
    // On its way to a frame, the map does not say what will be in sight
    if (this.map.isMoving()) return this.fit(places);
    const free = this.padding(EDGE);
    const box = this.map.getContainer().getBoundingClientRect();
    const out = around(places).some(([lon, lat]) => {
      const p = this.map.project([lon, lat]);
      return p.x < free.left || p.y < free.top || p.x > box.width - free.right || p.y > box.height - free.bottom;
    });
    if (out) this.fit(places);
  }

  end(): void {
    this.on = false;
  }

  private padding(margin: number): Padding {
    const map = this.map.getContainer().getBoundingClientRect();
    const boxes = [...document.querySelectorAll<HTMLElement>(PANELS)].flatMap((el) => {
      const box = el.getBoundingClientRect();
      return box.width * box.height === 0 || getComputedStyle(el).visibility === 'hidden' ? [] : [box];
    });
    const free = freePart(map, boxes);
    const whole = { left: map.left, top: map.top, right: map.right, bottom: map.bottom };
    // Told as one cover on each side: the air around the places is shared out there
    const covers: Cover[] = [
      { side: 'top', box: { ...whole, bottom: free.top } },
      { side: 'bottom', box: { ...whole, top: free.bottom } },
      { side: 'left', box: { ...whole, right: free.left } },
      { side: 'right', box: { ...whole, left: free.right } }
    ];
    return visiblePadding(map, covers, margin);
  }

  private fit(places: Place[]): void {
    const at = around(places);
    const [lons, lats] = [at.map((p) => p[0]), at.map((p) => p[1])];
    const free = this.padding(margin());
    // The race gives the map a padding of its own, which a fit adds to this one
    const own = this.map.getPadding();
    const padding = Object.fromEntries((['top', 'right', 'bottom', 'left'] as const).map((k) => [k, Math.max(0, free[k] - (own[k] ?? 0))])) as unknown as Padding;
    // Told as a hand on the map: whoever else follows the boat (the race) lets go
    this.map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding, maxZoom: this.maxZoom, duration: this.still() ? 0 : 500 }, { originalEvent: new Event('framing'), framing: true });
  }
}

/** Longitudes the short way round from the first place, across the 180th meridian too. */
const around = (places: Place[]): [number, number][] => places.map((p) => [places[0].lon + ((((p.lon - places[0].lon + 180) % 360) + 360) % 360) - 180, p.lat]);
