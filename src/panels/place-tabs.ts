/**
 * The tabs of a place, and the views under them. The address keeps the seven views it always had
 * (`pt=48.3,-4.6,ensembles`), so a link saved before the tabs were merged still opens its view.
 */
import { L } from '../i18n';
import type { PanelTab } from '../state/store';

export type PlaceTab = 'forecast' | 'window' | 'sea' | 'models';

/** The answers first (what, when, the sea), the comparison of models for those who doubt them last. */
export const PLACE_TABS: { id: PlaceTab; label: string }[] = [
  { id: 'forecast', label: L('Prévision', 'Forecast') },
  { id: 'window', label: L('Quand sortir ?', 'When to go?') },
  { id: 'sea', label: L('Mer', 'Sea') },
  { id: 'models', label: L('Modèles', 'Models') }
];

const TAB_OF: Record<PanelTab, PlaceTab> = { forecast: 'forecast', air: 'forecast', window: 'window', sea: 'sea', models: 'models', ensembles: 'models', sounding: 'models' };
export const tabOf = (view: PanelTab): PlaceTab => TAB_OF[view];
