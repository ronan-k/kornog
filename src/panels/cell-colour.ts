/**
 * Colours of a data cell: the weather palettes of the map, made opaque over the panel's surface,
 * with the text colour that reads best on it. Pure black or white, not the theme's ink: some mid
 * tones of the wind scale leave no other choice above 4.5:1.
 */
import { isDiverging, paletteStops } from '../layers/palettes';
import type { PaletteMode } from '../state/store';

type RGB = [number, number, number];

function parse(c: string): RGB {
  if (c.startsWith('#')) {
    const full = c.length === 4 ? `#${[...c.slice(1)].map((x) => x + x).join('')}` : c;
    const n = parseInt(full.slice(1, 7), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const v = c.match(/[\d.]+/g)?.map(Number) ?? [];
  return v.length >= 3 ? [v[0], v[1], v[2]] : [255, 255, 255];
}

function luminance(c: RGB): number {
  const [r, g, b] = c.map((x) => {
    const v = x / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(parse(a)), luminance(parse(b))].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

export interface CellColours {
  background: string;
  color: '#000000' | '#ffffff';
}

/** `value` in the palette's base unit, over an opaque `surface` colour. */
export function cellColours(palette: string, mode: PaletteMode, value: number, surface: string): CellColours {
  const stops = paletteStops(palette, mode);
  let i = stops.findIndex((s) => value <= s.value);
  if (i < 0) i = stops.length - 1;
  const b = stops[i];
  const a = stops[Math.max(0, i - 1)];
  const t = b.value === a.value ? 1 : Math.min(1, Math.max(0, (value - a.value) / (b.value - a.value)));
  const alpha = a.alpha + (b.alpha - a.alpha) * t;
  const base = parse(surface);
  const mix = (k: 0 | 1 | 2) => Math.round((a.rgb[k] + (b.rgb[k] - a.rgb[k]) * t) * alpha + base[k] * (1 - alpha));
  const background = `rgb(${mix(0)} ${mix(1)} ${mix(2)})`;
  return { background, color: contrast(background, '#000000') >= contrast(background, '#ffffff') ? '#000000' : '#ffffff' };
}

/** Part of the palette a series takes at least, between its lowest and its highest value. */
const MIN_SHARE = 0.35;
/** Most a small range is stretched: 12.0 and 12.1 °C must not look like two seasons. */
const MAX_GAIN = 6;

/**
 * Colours that depend on the range of a series too, not only on each value: from 1 to 4 kn, the
 * map's wind scale gives nearly one blue. Returns the value whose colour stands for `v`, to give to
 * cellColours. A series already spread over the palette keeps the map's colours. The lowest wind,
 * wave or rain keeps its own colour and the rest moves up, so that a strong wind that varies little
 * never looks weaker than it is; temperatures spread both ways.
 */
export function spreadOver(palette: string, values: Iterable<number | null | undefined>): (v: number) => number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  if (!(hi > lo)) return (v) => v;
  // Along the palette by stops, as the legend draws it: they are dense where values matter most
  const stops = paletteStops(palette, 'default').map((s) => s.value);
  const end = stops.length - 1;
  const position = (v: number) => {
    if (v <= stops[0]) return 0;
    const i = stops.findIndex((s) => v <= s);
    return i < 0 ? end : i - 1 + (v - stops[i - 1]) / (stops[i] - stops[i - 1]);
  };
  const [from, to] = [position(lo), position(hi)];
  const span = to - from;
  if (span <= 0 || span >= MIN_SHARE * end) return (v) => v;
  const wide = Math.min(MIN_SHARE * end, span * MAX_GAIN);
  const start = isDiverging(palette) ? Math.min(end - wide, Math.max(0, (from + to - wide) / 2)) : from;
  const gain = (Math.min(end, start + wide) - start) / span;
  return (v) => {
    const p = Math.min(end, Math.max(0, start + (position(v) - from) * gain));
    const i = Math.min(end - 1, Math.floor(p));
    return stops[i] + (stops[i + 1] - stops[i]) * (p - i);
  };
}
