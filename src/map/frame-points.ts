/**
 * Keep a few places in the free part of the map while someone needs to see them together: a person in
 * the water and the boat, an anchor and the boat that drags. Framed when asked, then again only when
 * one of them leaves that part, and no more once the sailor has put a hand on the map.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';
import { visiblePadding, type Box, type Cover, type Padding } from './fit-padding';

/** Air around the places: a marker and its ring, which grow with the text. */
const margin = () => 2.25 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
/** A place closer than this to the edge of the free part is about to leave it. */
const EDGE = 12;
/** Whatever may be drawn over the map while a boat is followed. */
const PANELS = '.nav-hud, .mob-bar, .mob-float, .anchor-alarm, .top-left, .toolbar, .top-right, .drawer, .tool-sheet, .point-panel, .live, .bottom > *, .notices';

interface Place {
  lat: number;
  lon: number;
}

/** The side of the map a panel takes: where giving it up costs the least. */
export function sideOf(map: Box, panel: Box): Cover['side'] {
  const [w, h] = [map.right - map.left, map.bottom - map.top];
  const cost: [Cover['side'], number][] = [
    ['top', (panel.bottom - map.top) / h],
    ['bottom', (map.bottom - panel.top) / h],
    ['left', (panel.right - map.left) / w],
    ['right', (map.right - panel.left) / w]
  ];
  return cost.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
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
    const covers = [...document.querySelectorAll<HTMLElement>(PANELS)].flatMap((el) => {
      const box = el.getBoundingClientRect();
      return box.width * box.height === 0 || getComputedStyle(el).visibility === 'hidden' ? [] : [{ box, side: sideOf(map, box) }];
    });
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
