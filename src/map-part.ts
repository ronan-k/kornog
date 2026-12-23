/**
 * Everything that needs MapLibre or the weather decoder, two thirds of the code, in one file loaded
 * once the search and the forecast are on screen. Asked for at every start, so that the service
 * worker always holds it. main.ts must import these modules from here only.
 */
export { defaultOmProtocolSettings, getProtocolInstance } from '@openmeteo/weather-map-layer';
export { resolveSource } from './data/availability';
export { omBlockCache } from './layers/block-cache';
export { ChartOverlays } from './layers/chart-overlays';
export { WeatherController } from './layers/controller';
export { boundsOfView, firstViews } from './layers/first-view';
export { Observations } from './layers/observations';
export { recoverContext } from './map/context-recovery';
export { createMap, webgl2Available } from './map/create-map';
export { bindPointMarker } from './map/point-marker';
export { WindObserved } from './map/wind-observed';
export { SplitView } from './map/split';
export { Downloader } from './offline/downloader';
export { createOfflineDialog } from './ui/offline-dialog';
export { mountRace } from './race';
export { Timeline } from './timeline/timeline';
export { createAnchorLogControls } from './tools/anchor-log-ui';
export { startMeasure } from './tools/measure';
export { Navigator, lastNavRoute, onNavRoute, requestNavigation, setNavigator } from './tools/nav';
export { keepRouteAtSea } from './tools/nav-resume';
export { LivePosition, createLiveControls } from './tools/position';
export { startRoute } from './tools/route';
export { ChartKey } from './ui/chart-key';
export { Cockpit } from './ui/cockpit';
export { LayerDrawer } from './ui/drawer';
export { Legend } from './ui/legend';
export { ModelPicker } from './ui/model-picker';
export { attachProbe } from './ui/probe';
export { SeaGapNote } from './ui/sea-gap';
export { CoastGapNote } from './ui/coast-gap';
