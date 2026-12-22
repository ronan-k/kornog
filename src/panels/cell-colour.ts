/**
 * Colours of a data cell: the weather palettes of the map, made opaque over the panel's surface,
 * with the text colour that reads best on it. Pure black or white, not the theme's ink: some mid
 * tones of the wind scale leave no other choice above 4.5:1.
 */
import { paletteStops } from '../layers/palettes';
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
