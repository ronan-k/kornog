/**
 * How particles look on each layer, so that the motion alone tells wind from waves, current, rain
 * or snow. Counts, phones and light mode are the controller's business; this is only the look.
 */
import { L } from '../i18n';
import type { GpuParticleConfig } from '@openmeteo/weather-map-layer/gpu';
import type { LayerDef } from './registry';

export type ParticleFamily = 'wind' | 'gust' | 'waves' | 'swell' | 'windsea' | 'current' | 'rain' | 'snow' | 'context';
type Rgb = [number, number, number];

export interface ParticleLook {
  family: ParticleFamily;
  /** `field`: driven by the layer's own values. `flow`: by the wind loaded beside it. */
  from: 'field' | 'flow';
  /** Share of the usual number of particles. */
  density: number;
  config: Omit<GpuParticleConfig, 'count'>;
}

const WHITE: Rgb = [1, 1, 1];
/** Dark ink where the palette starts almost white and the map under it is pale. */
const NAVY: Rgb = [0.04, 0.17, 0.3];
const RAIN: Rgb = [0.05, 0.2, 0.55];
const RAIN_DARK: Rgb = [0.75, 0.88, 1];
const FLAKE: Rgb = [0.25, 0.32, 0.5];

const BASE = { zoomSpeedGain: 0.2, fieldDownsample: 1 } as const;

/**
 * A crest is a dash far wider than it is long: the library lays its length along the motion, so its
 * width lies across it, as a wave does. A short trail only, or crests would smear into streaks.
 */
const crest = (wide: number, thick: number) => ({ ...BASE, shape: 'dash' as const, sizePx: wide, dashLengthPx: thick, fadeOpacity: 0.5, opacity: 0.8, calmThreshold: 0.2 });

const FAMILY: Record<string, ParticleFamily> = {
  wind: 'wind',
  gust: 'gust',
  waves: 'waves',
  swell: 'swell',
  windwaves: 'windsea',
  currents: 'current',
  precip: 'rain',
  rain: 'rain',
  showers: 'rain',
  snowfall: 'snow'
};

const LABELS: Record<ParticleFamily, string> = {
  wind: L('Particules : le vent', 'Particles: wind'),
  gust: L('Particules : le vent', 'Particles: wind'),
  waves: L('Particules : les crêtes des vagues', 'Particles: wave crests'),
  swell: L('Particules : les crêtes de la houle', 'Particles: swell crests'),
  windsea: L('Particules : les crêtes de la mer du vent', 'Particles: wind sea crests'),
  current: L('Particules : le courant', 'Particles: current'),
  rain: L('Particules : la pluie', 'Particles: rain'),
  snow: L('Particules : la neige', 'Particles: snow'),
  context: L('Particules : le vent', 'Particles: wind')
};

function familyOf(layer: LayerDef): ParticleFamily | null {
  // Any other layer that comes with the wind shows it as a background
  return FAMILY[layer.id] ?? (layer.particleVariable ? 'context' : null);
}

/** What the particles of a layer show; null when it has none. */
export function particleLabel(layer: LayerDef): string | null {
  const f = familyOf(layer);
  return f && LABELS[f];
}

export function particleLook(layer: LayerDef, dark: boolean): ParticleLook | null {
  const family = familyOf(layer);
  const wave = dark ? WHITE : NAVY;
  switch (family) {
    case null:
      return null;
    case 'wind':
      return { family, from: 'field', density: 1, config: { ...BASE, color: WHITE, shape: 'dash', sizePx: 1.4, dashLengthPx: 5, opacity: 0.85, speedPxPerSec: 1.6, fadeOpacity: 0.955, maxAgeSec: 4, calmThreshold: 0.6 } };
    case 'gust':
      return { family, from: 'flow', density: 1.15, config: { ...BASE, color: WHITE, shape: 'dash', sizePx: 1.6, dashLengthPx: 9, opacity: 0.95, speedPxPerSec: 3, fadeOpacity: 0.93, maxAgeSec: 2.2, calmThreshold: 0.6 } };
    // Speeds of the three seas are in pixels per second for each metre of height
    case 'waves':
      return { family, from: 'field', density: 0.22, config: { ...crest(13, 2.2), color: wave, speedPxPerSec: 3.5, maxAgeSec: 5 } };
    case 'swell':
      return { family, from: 'field', density: 0.1, config: { ...crest(26, 2.6), color: wave, speedPxPerSec: 2.5, maxAgeSec: 7 } };
    case 'windsea':
      return { family, from: 'field', density: 0.35, config: { ...crest(8, 1.8), color: wave, speedPxPerSec: 7, maxAgeSec: 3 } };
    case 'current':
      return { family, from: 'field', density: 0.4, config: { ...BASE, color: WHITE, shape: 'point', sizePx: 1.9, opacity: 0.95, speedPxPerSec: 24, fadeOpacity: 0.98, maxAgeSec: 6, calmThreshold: 0.05 } };
    case 'rain':
      return { family, from: 'field', density: 0.35, config: { ...BASE, mode: 'rain', color: dark ? RAIN_DARK : RAIN, shape: 'dash', sizePx: 1.5, dashLengthPx: 12, opacity: 0.75, speedPxPerSec: 340, fadeOpacity: 0.4, maxAgeSec: 1.2, rainRefValue: 0.8 } };
    // Not points: the library fades only dashes with the value, and points would snow everywhere
    case 'snow':
      return { family, from: 'field', density: 0.3, config: { ...BASE, mode: 'rain', color: dark ? WHITE : FLAKE, shape: 'dash', sizePx: 3.4, dashLengthPx: 3.4, opacity: 0.9, speedPxPerSec: 38, fadeOpacity: 0.4, maxAgeSec: 5, rainRefValue: 0.5 } };
    case 'context':
      return { family, from: 'flow', density: 0.5, config: { ...BASE, color: dark ? WHITE : NAVY, shape: 'point', sizePx: 1.2, opacity: 0.4, speedPxPerSec: 1.4, fadeOpacity: 0.94, maxAgeSec: 4, calmThreshold: 0.6 } };
  }
}
