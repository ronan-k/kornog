/**
 * A tilted map has no single scale: the foreground is drawn larger than the middle of the screen,
 * the distance smaller. What is said of the coastline is judged where the sailor looks: at the boat
 * when it is on screen, else in the foreground, where the drawing is the most enlarged.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';

export interface Place {
  lat: number;
  lon: number;
  /** The zoom a flat map would need to show this place as large. */
  zoom: number;
}

/** Below this the screen has, near enough, one scale. */
const TILT_DEG = 1;
/** Pixels across which the scale is measured: across the screen, where tilting does not foreshorten. */
const SPAN_PX = 50;
/** The foreground: in the middle, three quarters of the way down. */
const FOREGROUND = 0.75;

export function placesToJudge(map: MapLibreMap, boat: { lat: number; lon: number } | null): Place[] {
  if (map.getPitch() <= TILT_DEG) return [];
  const span = (x: number, y: number) => {
    const a = map.unproject([x - SPAN_PX / 2, y]);
    const b = map.unproject([x + SPAN_PX / 2, y]);
    const east = (((b.lng - a.lng + 540) % 360) - 180) * Math.cos((a.lat * Math.PI) / 180);
    return Math.hypot(east, b.lat - a.lat);
  };
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  const middle = map.project(map.getCenter());
  const reference = span(middle.x, middle.y);
  let x = width / 2;
  let y = height * FOREGROUND;
  if (boat) {
    const at = map.project([boat.lon, boat.lat]);
    if (at.x >= 0 && at.x <= width && at.y >= 0 && at.y <= height) ({ x, y } = at);
  }
  const here = span(x, y);
  if (!(reference > 0 && here > 0)) return [];
  const { lng, lat } = map.unproject([x, y]);
  return [{ lat, lon: lng, zoom: map.getZoom() + Math.log2(reference / here) }];
}
