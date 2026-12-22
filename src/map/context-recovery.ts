/**
 * Recovery from a lost WebGL context. Phones take the graphics context away when the app goes to
 * the background or when memory runs short. MapLibre restores the basemap by itself but cannot
 * restore custom layers: without this the weather field, isolines and particles stay gone.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';

/** A context the browser has not given back this long after the page is looked at again is not coming. */
const GIVE_UP_MS = 6000;

/**
 * Call `rebuild` each time the context has come back and the basemap style is in place again;
 * `onStuck` when the page is visible and the context still has not come back. Returns a disposer.
 */
export function recoverContext(map: MapLibreMap, rebuild: () => void, onStuck?: () => void): () => void {
  let lost = false;
  let seq = 0;
  let styleReady: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const watch = () => {
    clearTimeout(timer);
    if (!lost || document.visibilityState !== 'visible') return;
    timer = setTimeout(() => lost && document.visibilityState === 'visible' && onStuck?.(), GIVE_UP_MS);
  };
  const onLost = () => {
    lost = true;
    seq++;
    // Listen from now: the restored style may finish loading before the restored event is handled
    styleReady = new Promise((resolve) => map.once('style.load', () => resolve()));
    watch();
  };
  const onRestored = () => {
    lost = false;
    clearTimeout(timer);
    const mine = seq;
    void styleReady.then(() => {
      // Lost again meanwhile: the next restoration rebuilds
      if (mine === seq && !lost) rebuild();
    });
  };

  map.on('webglcontextlost', onLost);
  map.on('webglcontextrestored', onRestored);
  document.addEventListener('visibilitychange', watch);
  return () => {
    seq++;
    clearTimeout(timer);
    map.off('webglcontextlost', onLost);
    map.off('webglcontextrestored', onRestored);
    document.removeEventListener('visibilitychange', watch);
  };
}
