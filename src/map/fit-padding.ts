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

/** Something drawn over the map, and the edge of the map it hides. */
export interface Cover {
  box: Box;
  side: keyof Padding;
}

/** The map never loses more than this to the covers: MapLibre refuses a fit whose padding leaves nothing. */
const LEAST = 40;

/**
 * Padding for a map fit that keeps the fitted area in what is left of the map once these are drawn
 * over it, with `margin` of air around it. Where they leave too little, the air goes first, then
 * each side gives up its share.
 */
export function visiblePadding(map: Box, covers: readonly Cover[], margin: number): Padding {
  const taken: Padding = { top: 0, right: 0, bottom: 0, left: 0 };
  for (const { box, side } of covers) {
    if (Math.min(box.right, map.right) <= Math.max(box.left, map.left) || Math.min(box.bottom, map.bottom) <= Math.max(box.top, map.top)) continue;
    const hides = { left: box.right - map.left, right: map.right - box.left, top: box.bottom - map.top, bottom: map.bottom - box.top }[side];
    taken[side] = Math.max(taken[side], hides);
  }
  const axis = (a: number, b: number, size: number): [number, number] => {
    const room = Math.max(0, size - LEAST);
    if (a + b + 2 * margin <= room) return [a + margin, b + margin];
    if (a + b <= room) return [a + (room - a - b) / 2, b + (room - a - b) / 2];
    return [(a * room) / (a + b), (b * room) / (a + b)];
  };
  const [left, right] = axis(taken.left, taken.right, map.right - map.left);
  const [top, bottom] = axis(taken.top, taken.bottom, map.bottom - map.top);
  return { top: Math.floor(top), right: Math.floor(right), bottom: Math.floor(bottom), left: Math.floor(left) };
}
