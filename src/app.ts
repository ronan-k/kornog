/** What every part of the UI receives: shared state, data access and feedback channels. */
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { PointClient } from './data/point-client';
import type { RunResolver } from './data/runs';
import type { SettingsStore } from './state/settings';
import type { Store } from './state/store';
import type { LoadingTracker } from './ui/loading-bar';
import type { Notices } from './ui/notices';

export interface AppContext {
  store: Store;
  settings: SettingsStore;
  runs: RunResolver;
  client: PointClient;
  notices: Notices;
  /** Everything the user is waiting for reports here; the map loading bar reads it. */
  loading: LoadingTracker;
  /** The main map, or null when WebGL2 is unavailable (list-only mode). */
  map: MapLibreMap | null;
  /** Announce a change to screen readers (polite live region). */
  announce: (text: string) => void;
  /**
   * While a tool (measure, route) is active it owns map clicks: the point panel stays closed.
   * Tools set this to their name and back to null when done.
   */
  activeTool: string | null;
  /** The timeline is playing: the map prefetches ahead of the play head instead of around it. */
  playing?: boolean;
}
