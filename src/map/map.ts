/** Camera moves for code that must stay light: the map itself is in create-map.ts, loaded after the first screen. */
import type { AppContext } from '../app';

/** Fly to a place; respects reduced motion. */
export function flyTo(ctx: AppContext, lon: number, lat: number, zoom?: number): void {
  const map = ctx.map;
  if (!map) return;
  const z = zoom ?? Math.max(map.getZoom(), 8);
  if (ctx.settings.reducedMotion()) map.jumpTo({ center: [lon, lat], zoom: z });
  else map.flyTo({ center: [lon, lat], zoom: z, speed: 1.6 });
}
