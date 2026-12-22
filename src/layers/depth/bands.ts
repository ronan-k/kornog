/** Depth colours, the way paper charts do it: ground that dries, then strong blue for the shallows, paler as it gets deeper. */
export type Rgb = [number, number, number];

/** Deep end of each band, metres below the zero. The first band is ground that uncovers. */
export const BAND_LIMITS = [0, 2, 5, 10, 20, Infinity];
/** Ground higher than this is not covered by any tide: the cell is mostly land, its value says nothing of the water. */
const NEVER_COVERED = -12;

/** Band of a depth, a limit counting as the shallower side; -1 when there is nothing honest to show. */
export function bandOf(depth: number): number {
  if (!(depth >= NEVER_COVERED)) return -1;
  return BAND_LIMITS.findIndex((limit) => depth <= limit);
}

/** Colour a square picture from depths, with a line where two bands meet. Unknown stays transparent. */
export function shadePixels(px: Uint8ClampedArray, size: number, depth: (row: number, col: number) => number, colours: readonly Rgb[], line: Rgb): void {
  const bands = new Int8Array(size * size);
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) bands[r * size + c] = bandOf(depth(r, c));
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++) {
      const at = r * size + c;
      const b = bands[at];
      if (b < 0) continue;
      const right = c + 1 < size ? bands[at + 1] : b;
      const below = r + 1 < size ? bands[at + size] : b;
      const edge = (right >= 0 && right !== b) || (below >= 0 && below !== b);
      const [red, green, blue] = edge ? line : colours[b];
      px[at * 4] = red;
      px[at * 4 + 1] = green;
      px[at * 4 + 2] = blue;
      px[at * 4 + 3] = 255;
    }
}
