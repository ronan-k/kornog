/** The chart view as a state: when seamarks show, and opening it for a navigation. */
import { L } from '../i18n';
import type { AppContext } from '../app';
import { isChart } from '../layers/registry';
import type { AppState } from '../state/store';
import type { LivePosition } from '../tools/position';
import type { BasemapView } from './basemap';
import { isOverWater } from './water-tiles';

export function seamarksShown(s: Readonly<AppState>): boolean {
  return isChart(s.layer) ? s.chartSeamarks : s.seamarks;
}

/**
 * Open the chart for a navigation. The function returned gives the former layer back, once, unless
 * another layer was chosen meanwhile.
 */
export function showChartForNavigation({ store }: Pick<AppContext, 'store'>): () => void {
  let hold = holds.get(store);
  if (!hold) {
    const { layer, level } = store.get();
    if (isChart(layer)) return () => undefined;
    hold = { users: 0, layer, level };
    holds.set(store, hold);
    store.update({ layer: 'chart', level: 'surface' });
  }
  const mine = hold;
  mine.users++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--mine.users > 0) return;
    holds.delete(store);
    // Another layer chosen meanwhile stays
    if (isChart(store.get().layer)) store.update({ layer: mine.layer, level: mine.level });
  };
}

/** Navigation and racing can both ask for the chart: the last one to leave gives the layer back. */
const holds = new WeakMap<AppContext['store'], { users: number; layer: string; level: string }>();

/** The basemap look the state asks for. */
export function basemapView(s: Readonly<AppState>): Required<BasemapView> {
  return { chart: isChart(s.layer), depths: s.depths };
}

/** Following "Ma position" on the water: offer the chart, once per following. */
export function offerChartAtSea(
  { store, notices }: Pick<AppContext, 'store' | 'notices'>,
  live: Pick<LivePosition, 'subscribe'>,
  overWater: (lat: number, lon: number) => Promise<boolean> = isOverWater
): void {
  let asked = false;
  const offer = () => notices.show({ id: 'chart-offer', kind: 'info', timeout: 15_000, text: L('Vous êtes sur l’eau.', 'You are on the water.'), actions: [{ label: L('Voir la carte', 'Show the chart'), run: () => store.update({ layer: 'chart', level: 'surface' }) }] });
  // The cockpit covers the map: an offer still open steps aside, and returns when it closes
  let aside = false;
  new MutationObserver(() => {
    if (document.documentElement.dataset.cockpit === 'on') {
      if (!notices.has('chart-offer')) return;
      aside = true;
      notices.dismiss('chart-offer');
    } else if (aside) {
      aside = false;
      if (!isChart(store.get().layer)) offer();
    }
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-cockpit'] });
  live.subscribe(({ following, fix }) => {
    if (!following) asked = false;
    // A navigation opens the chart by itself; under the cockpit the offer waits for it to close
    const { navigating, cockpit } = document.documentElement.dataset;
    if (!following || !fix || asked || navigating || cockpit === 'on') return;
    asked = true;
    void overWater(fix.lat, fix.lon).then((sea) => {
      if (!sea || isChart(store.get().layer)) return;
      // The cockpit may have opened while the coast was being read
      if (document.documentElement.dataset.cockpit === 'on') aside = true;
      else offer();
    }, () => undefined);
  });
}
