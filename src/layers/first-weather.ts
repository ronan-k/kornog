/** Which weather the map will draw first, told from the state alone, before the map code is there. */
import { getModel } from '../data/catalogue';
import type { AppState } from '../state/store';
import { getLayer, isChart, layerVariable } from './registry';

export interface FirstWeather {
  domain: string;
  variable: string;
}

/** The wind comes before any other field of the atmosphere; null when no weather is drawn. */
export function firstWeather(s: Readonly<AppState>): FirstWeather | null {
  const layer = getLayer(s.layer);
  if (!layer || (isChart(layer.id) && !s.arrows)) return null;
  const domain = getModel(s.models[layer.kind])?.domains[0];
  if (!domain) return null;
  const wind = layer.particleVariable?.(layer.levels?.includes(s.level) ? s.level : 'surface');
  return { domain, variable: wind ?? layerVariable(layer, s.level) };
}
