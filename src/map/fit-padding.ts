/** A rectangle in viewport pixels, as getBoundingClientRect gives it. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Padding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * Padding for a map fit that keeps the fitted area clear of a panel drawn over the map.
 *
 * A panel standing on one side (desktop) pushes the area to the other side; a panel lying
 * across the bottom or the top (phone sheet) pushes it up or down. The side taken is never
 * more than `maxShare` of the map, so that a fit always keeps room to show something.
 */
export function paddingClearOf(map: Box, panel: Box | null, base: number, maxShare = 0.6): Padding {
  const pad: Padding = { top: base, right: base, bottom: base, left: base };
  if (!panel) return pad;
  const width = map.right - map.left;
  const height = map.bottom - map.top;
  const left = Math.max(panel.left, map.left);
  const right = Math.min(panel.right, map.right);
  const top = Math.max(panel.top, map.top);
  const bottom = Math.min(panel.bottom, map.bottom);
  if (width <= 0 || height <= 0 || right <= left || bottom <= top) return pad;

  const wide = (right - left) / width;
  const tall = (bottom - top) / height;
  if (wide >= tall) {
    // Lies across the map: a sheet at the bottom or a bar at the top.
    const fromBottom = map.bottom - top;
    const fromTop = bottom - map.top;
    const atBottom = fromBottom <= fromTop;
    const taken = Math.min(atBottom ? fromBottom : fromTop, height * maxShare);
    if (atBottom) pad.bottom = Math.round(taken + base);
    else pad.top = Math.round(taken + base);
  } else {
    // Stands on one side of the map.
    const fromRight = map.right - left;
    const fromLeft = right - map.left;
    const atRight = fromRight <= fromLeft;
    const taken = Math.min(atRight ? fromRight : fromLeft, width * maxShare);
    if (atRight) pad.right = Math.round(taken + base);
    else pad.left = Math.round(taken + base);
  }
  // Never ask for more than the map has: MapLibre refuses a fit whose padding leaves nothing.
  const spareW = Math.max(0, width - pad.left - pad.right);
  const spareH = Math.max(0, height - pad.top - pad.bottom);
  if (spareW < 40) { pad.left = Math.min(pad.left, base); pad.right = Math.min(pad.right, base); }
  if (spareH < 40) { pad.top = Math.min(pad.top, base); pad.bottom = Math.min(pad.bottom, base); }
  return pad;
}
