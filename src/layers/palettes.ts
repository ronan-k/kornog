/**
 * Weather colour scales. These encode data, not brand, so they live apart from the design tokens.
 * Each palette is a list of stops in base units (m/s, °C, mm/h, hPa, %, m…). The default set is
 * vivid; the colour-blind-safe set keeps the same stops and transparency but samples perceptually
 * uniform maps (viridis for sequential data, a blue–orange diverging map for temperatures).
 */
import type { PaletteMode } from '../state/store';

type RGBA = [number, number, number, number];
/** Same shape as the map library's breakpoint colour scale. */
export interface BreakpointColorScale {
  type: 'breakpoint';
  unit: string;
  breakpoints: number[];
  colors: RGBA[];
}

/** [value, colour hex, alpha 0..1]. */
type Stop = [number, string, number?];

interface PaletteDef {
  stops: Stop[];
  /** How the colour-blind-safe version is built. */
  cvd: 'sequential' | 'diverging';
}

const P: Record<string, PaletteDef> = {
  wind: { cvd: 'sequential', stops: [[0, '#6b7fd7'], [2, '#4f95dd'], [4, '#47acd6'], [6, '#3fbf9f'], [8, '#6cc76a'], [10, '#a5d24a'], [12, '#e3d33b'], [15, '#f5a83a'], [18, '#ef7a37'], [21, '#e5553c'], [25, '#c9365f'], [30, '#9c2d84'], [35, '#6e2387'], [45, '#3c165e']] },
  temperature: { cvd: 'diverging', stops: [[-50, '#f2e8ff'], [-40, '#d1b8f2'], [-30, '#9c86de'], [-20, '#6a5acd'], [-12, '#3f6fc7'], [-6, '#3e95d6'], [0, '#7fd1e8'], [4, '#6ec4a8'], [8, '#7ec86c'], [12, '#b4d652'], [16, '#e8de4a'], [20, '#f5c13d'], [24, '#f39d35'], [28, '#ea7430'], [32, '#d9472d'], [36, '#b8263a'], [40, '#8a1638'], [46, '#4a0d2a']] },
  dewpoint: { cvd: 'diverging', stops: [[-40, '#d1b8f2'], [-25, '#8f7cd8'], [-15, '#5a6ec9'], [-5, '#4a9ad0'], [0, '#7fd1e8'], [5, '#78c79a'], [10, '#5fb35a'], [15, '#3b9a45'], [18, '#e3d33b'], [21, '#f39d35'], [24, '#d9472d'], [28, '#8a1638']] },
  humidity: { cvd: 'sequential', stops: [[0, '#b98a5a'], [20, '#d7b98a'], [40, '#e8dcb5'], [60, '#b9dcc6'], [75, '#74c2bd'], [85, '#3c9cc4'], [95, '#2a64ad'], [100, '#1f3f8a']] },
  precipitation: { cvd: 'sequential', stops: [[0, '#a5d8f3', 0], [0.1, '#a5d8f3', 0.55], [0.3, '#79c2ee', 0.8], [0.6, '#4ea7e6'], [1, '#2e86de'], [2, '#2a5fc1'], [4, '#3aa64f'], [7, '#9fcf3c'], [10, '#f2d13a'], [15, '#f39d35'], [25, '#e04a3a'], [40, '#b5156b'], [70, '#6e1a7a']] },
  snowfall: { cvd: 'sequential', stops: [[0, '#e6f0ff', 0], [0.05, '#e6f0ff', 0.55], [0.3, '#c6d7fa', 0.85], [0.8, '#9ab3f0'], [1.5, '#7a8fe0'], [3, '#6a5acd'], [5, '#9050c0'], [8, '#b33fa5']] },
  snowdepth: { cvd: 'sequential', stops: [[0, '#eef4ff', 0], [0.01, '#eef4ff', 0.6], [0.05, '#d3e2fb'], [0.15, '#aac6f3'], [0.3, '#82a7e8'], [0.6, '#5d84d4'], [1, '#5a5fc6'], [2, '#7a43b0'], [4, '#5b1f7e']] },
  clouds: { cvd: 'sequential', stops: [[0, '#dfe4ea', 0], [15, '#dfe4ea', 0.2], [35, '#d3d9e0', 0.45], [55, '#c3cad4', 0.65], [75, '#b0b8c4', 0.8], [90, '#9ea7b4', 0.9], [100, '#8c96a4', 0.95]] },
  cloudbase: { cvd: 'sequential', stops: [[0, '#d7263d'], [200, '#ea5f30'], [500, '#f39d35'], [1000, '#f2d13a'], [1500, '#a5d24a'], [2500, '#4fb88c'], [4000, '#3e95d6'], [6000, '#4b5fc4'], [9000, '#3c2a8f']] },
  visibility: { cvd: 'sequential', stops: [[0, '#6d2a6d'], [200, '#a52a5b'], [500, '#d63b45'], [1000, '#ea7430'], [2000, '#f5b93d'], [4000, '#e3e0a0', 0.85], [8000, '#c7dcc4', 0.5], [15000, '#b6d4dc', 0.25], [30000, '#b6d4dc', 0]] },
  solar: { cvd: 'sequential', stops: [[0, '#1d1a3a', 0.15], [50, '#3a2f6b', 0.5], [200, '#6b3f8f'], [400, '#b9507a'], [600, '#ef7a45'], [800, '#f7c948'], [1000, '#fff2a8']] },
  cape: { cvd: 'sequential', stops: [[0, '#c7e9b4', 0], [50, '#c7e9b4', 0.45], [150, '#9ed8b8', 0.75], [300, '#6fc2c0'], [600, '#e3d33b'], [1000, '#f5a83a'], [1500, '#e5553c'], [2000, '#c9365f'], [3000, '#8e2c8f'], [4500, '#4b1c6b']] },
  cin: { cvd: 'sequential', stops: [[-500, '#2b1a6b'], [-300, '#3b4cc0'], [-150, '#3e95d6'], [-75, '#6fc2c0'], [-25, '#c7e9b4', 0.6], [-5, '#c7e9b4', 0.2], [0, '#c7e9b4', 0]] },
  lifted: { cvd: 'diverging', stops: [[-10, '#4b1c6b'], [-7, '#9c2d84'], [-5, '#d63b57'], [-3, '#ef7a37'], [-1, '#f5c13d'], [0, '#e6e6e6', 0.5], [2, '#a9cfe8', 0.7], [5, '#5f9bd6'], [8, '#3f62b8'], [12, '#24369c']] },
  pressure: { cvd: 'diverging', stops: [[950, '#3a1d72'], [965, '#4b3fa3'], [980, '#3f6fb5'], [995, '#4aa3c9'], [1005, '#8ccfd2'], [1013, '#e1ebe2'], [1020, '#f3d98a'], [1028, '#f2b25c'], [1036, '#e47f3e'], [1045, '#c94a35'], [1055, '#8e1f35']] },
  geopotential: { cvd: 'diverging', stops: [[4700, '#3a1d72'], [4950, '#4b3fa3'], [5150, '#3f6fb5'], [5350, '#4aa3c9'], [5500, '#8ccfd2'], [5620, '#e1ebe2'], [5720, '#f3d98a'], [5820, '#f2a24e'], [5920, '#d9472d'], [6000, '#8a1638']] },
  height: { cvd: 'sequential', stops: [[0, '#4b2991'], [300, '#4b4fb8'], [700, '#3f7fc7'], [1200, '#3ea6c9'], [1800, '#4fbf9a'], [2400, '#9bd35a'], [3000, '#e3d33b'], [3600, '#f5a83a'], [4300, '#e5553c'], [5000, '#b0175b']] },
  waves: { cvd: 'sequential', stops: [[0, '#d6eefc', 0.4], [0.5, '#a7d6f2'], [1, '#6dbae8'], [1.5, '#3f9fd6'], [2, '#3fbf9f'], [2.5, '#7cc95a'], [3, '#c8d63e'], [4, '#f2c13d'], [5, '#f39535'], [6, '#e5553c'], [8, '#c22f6d'], [10, '#8e2c8f'], [14, '#4b1c6b']] },
  period: { cvd: 'sequential', stops: [[0, '#3b4cc0'], [4, '#3e7fd6'], [7, '#3ea6c9'], [10, '#4fbf9a'], [13, '#b4d652'], [16, '#f2c13d'], [19, '#ef7a37'], [22, '#b8263a']] },
  currents: { cvd: 'sequential', stops: [[0, '#1d2f6b', 0.35], [0.1, '#24508f', 0.7], [0.25, '#2a7fb8'], [0.4, '#2aa6b0'], [0.6, '#4fbf7a'], [0.8, '#b4d652'], [1, '#f2c13d'], [1.5, '#ef7a37'], [2, '#d9472d'], [3, '#8e2c8f']] },
  sst: { cvd: 'diverging', stops: [[-2, '#3a1d72'], [2, '#4b4fb8'], [6, '#3f7fc7'], [10, '#3ea6c9'], [14, '#5fc0a0'], [18, '#b4d652'], [21, '#f2d13a'], [24, '#f5a83a'], [27, '#ea6a30'], [30, '#c92d3c'], [33, '#7d1638']] },
  pm25: { cvd: 'sequential', stops: [[0, '#50f0e6', 0.5], [5, '#50ccaa', 0.7], [10, '#9be06b'], [15, '#f0e641'], [25, '#ff8c3a'], [35, '#ff5050'], [50, '#c0133d'], [75, '#960032'], [150, '#5c1a66']] },
  pm10: { cvd: 'sequential', stops: [[0, '#50f0e6', 0.5], [10, '#50ccaa', 0.7], [20, '#9be06b'], [35, '#f0e641'], [50, '#ff8c3a'], [75, '#ff5050'], [100, '#c0133d'], [150, '#960032'], [300, '#5c1a66']] },
  ozone: { cvd: 'sequential', stops: [[0, '#50f0e6', 0.5], [40, '#50ccaa', 0.7], [70, '#9be06b'], [100, '#f0e641'], [130, '#ff8c3a'], [180, '#ff5050'], [240, '#960032'], [380, '#5c1a66']] },
  no2: { cvd: 'sequential', stops: [[0, '#50f0e6', 0.3], [10, '#50ccaa', 0.6], [25, '#9be06b'], [40, '#f0e641'], [90, '#ff8c3a'], [120, '#ff5050'], [230, '#960032'], [340, '#5c1a66']] },
  co: { cvd: 'sequential', stops: [[0, '#50f0e6', 0.3], [150, '#50ccaa', 0.6], [300, '#9be06b'], [500, '#f0e641'], [1000, '#ff8c3a'], [2000, '#ff5050'], [5000, '#960032'], [10000, '#5c1a66']] },
  dust: { cvd: 'sequential', stops: [[0, '#f3e3b5', 0], [10, '#f3e3b5', 0.4], [30, '#e8c886', 0.7], [60, '#dba55c'], [120, '#c97d3a'], [250, '#a8552a'], [500, '#7a3320'], [1000, '#4d1d17']] },
  pollen: { cvd: 'sequential', stops: [[0, '#c7e9b4', 0], [1, '#c7e9b4', 0.45], [10, '#a6d96a', 0.75], [30, '#f2d13a'], [80, '#f5a83a'], [200, '#e5553c'], [500, '#b0175b'], [1500, '#5c0f61']] },
  probability: { cvd: 'sequential', stops: [[0, '#d6eefc', 0], [5, '#d6eefc', 0.35], [20, '#a7d6f2', 0.7], [40, '#6dbae8'], [60, '#3f8fdc'], [80, '#3b5bc4'], [95, '#2f2f9c'], [100, '#1f1b6b']] }
};

/** Variables each palette is registered under for the map layer (exact names or prefixes). */
const PALETTE_VARIABLES: Record<string, string[]> = {
  wind: ['wind', 'wind_speed', 'wind_gusts'],
  temperature: ['temperature', 'apparent_temperature', 'wet_bulb_temperature_2m'],
  dewpoint: ['dew_point', 'dew_point_2m'],
  humidity: ['relative', 'relative_humidity'],
  precipitation: ['precipitation', 'rain', 'showers'],
  snowfall: ['snowfall'],
  snowdepth: ['snow_depth'],
  clouds: ['cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high'],
  cloudbase: ['cloud_base'],
  visibility: ['visibility'],
  solar: ['shortwave_radiation'],
  cape: ['cape'],
  cin: ['convective_inhibition'],
  lifted: ['lifted_index'],
  pressure: ['pressure_msl'],
  geopotential: ['geopotential_height'],
  height: ['freezing_level_height', 'snowfall_height', 'boundary_layer_height'],
  waves: ['wave_height', 'swell_wave_height', 'wind_wave_height'],
  period: ['wave_period'],
  // The map library computes speed and direction from the two components
  currents: ['ocean_u_current', 'ocean'],
  sst: ['sea_surface_temperature'],
  pm25: ['pm2_5'],
  pm10: ['pm10'],
  ozone: ['ozone'],
  no2: ['nitrogen_dioxide', 'sulphur_dioxide'],
  co: ['carbon_monoxide'],
  dust: ['dust'],
  pollen: ['birch_pollen', 'grass_pollen', 'ragweed_pollen'],
  probability: ['precipitation_probability']
};

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

/** Sample a colour map given as evenly spaced control colours, t in 0..1. */
function sample(map: string[], t: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, t)) * (map.length - 1);
  const i = Math.min(map.length - 2, Math.floor(x));
  const a = hexToRgb(map[i]);
  const b = hexToRgb(map[i + 1]);
  const f = x - i;
  return [Math.round(lerp(a[0], b[0], f)), Math.round(lerp(a[1], b[1], f)), Math.round(lerp(a[2], b[2], f))];
}

const VIRIDIS = ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'];
// Blue → light → orange/brown diverging map (PuOr-like), readable with deuteranopia and protanopia.
const DIVERGING = ['#2d004b', '#542788', '#8073ac', '#b2abd2', '#d8daeb', '#f7f7f7', '#fee0b6', '#fdb863', '#e08214', '#b35806', '#7f3b08'];

export interface ResolvedStop {
  value: number;
  rgb: [number, number, number];
  alpha: number;
}

export function paletteStops(id: string, mode: PaletteMode): ResolvedStop[] {
  const def = P[id] ?? P.temperature;
  const n = def.stops.length;
  return def.stops.map(([value, hex, alpha = 1], i) => ({
    value,
    alpha,
    rgb: mode === 'cvd' ? sample(def.cvd === 'diverging' ? DIVERGING : VIRIDIS, n === 1 ? 0 : i / (n - 1)) : hexToRgb(hex)
  }));
}

/** Whether both ends of the palette stand out (temperatures), rather than only the high one (wind, waves, rain). */
export function isDiverging(id: string): boolean {
  return (P[id] ?? P.temperature).cvd === 'diverging';
}

export function paletteIds(): string[] {
  return Object.keys(P);
}

/** The map layer's colour scale for a palette. */
export function toColorScale(id: string, mode: PaletteMode, unit: string): BreakpointColorScale {
  const stops = paletteStops(id, mode);
  return {
    type: 'breakpoint',
    unit,
    breakpoints: stops.map((s) => s.value),
    colors: stops.map((s) => [s.rgb[0], s.rgb[1], s.rgb[2], s.alpha] as RGBA)
  };
}

/** Colour scales keyed by variable name, to merge over the library defaults. */
export function colorScalesFor(mode: PaletteMode): Record<string, BreakpointColorScale> {
  const out: Record<string, BreakpointColorScale> = {};
  for (const [palette, variables] of Object.entries(PALETTE_VARIABLES)) {
    const scale = toColorScale(palette, mode, '');
    for (const v of variables) out[v] = scale;
  }
  return out;
}

/** Colour at a value, interpolated between stops (legend, picker swatch, charts). */
export function colorAt(id: string, mode: PaletteMode, value: number): string {
  const stops = paletteStops(id, mode);
  if (value <= stops[0].value) return rgba(stops[0]);
  for (let i = 1; i < stops.length; i++) {
    if (value <= stops[i].value) {
      const a = stops[i - 1];
      const b = stops[i];
      const t = (value - a.value) / (b.value - a.value || 1);
      return rgba({ value, rgb: [lerp(a.rgb[0], b.rgb[0], t), lerp(a.rgb[1], b.rgb[1], t), lerp(a.rgb[2], b.rgb[2], t)], alpha: lerp(a.alpha, b.alpha, t) });
    }
  }
  return rgba(stops[stops.length - 1]);
}

export function rgba(s: ResolvedStop): string {
  return `rgb(${Math.round(s.rgb[0])} ${Math.round(s.rgb[1])} ${Math.round(s.rgb[2])} / ${s.alpha})`;
}

// --- Colour-vision simulation, used by tests and to keep the safe palettes honest ---

const toLinear = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** Machado et al. (2009) deuteranopia, severity 1, applied in linear RGB. */
export function simulateDeuteranopia([r, g, b]: [number, number, number]): [number, number, number] {
  const R = toLinear(r);
  const G = toLinear(g);
  const B = toLinear(b);
  return [0.367322 * R + 0.860646 * G - 0.227968 * B, 0.280085 * R + 0.672501 * G + 0.047413 * B, -0.01182 * R + 0.04294 * G + 0.968881 * B];
}

/** Approximate perceptual distance (CIE76 in Lab) between two linear-RGB colours. */
export function labDistance(a: [number, number, number], b: [number, number, number]): number {
  const lab = ([r, g, bl]: [number, number, number]) => {
    const x = (0.4124 * r + 0.3576 * g + 0.1805 * bl) / 0.95047;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    const z = (0.0193 * r + 0.1192 * g + 0.9505 * bl) / 1.08883;
    const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
    return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
  };
  const p = lab(a);
  const q = lab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
