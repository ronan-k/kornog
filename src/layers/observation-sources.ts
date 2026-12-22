/**
 * Observation sources (radar and satellite): where each one covers, what it honestly is, and how
 * to turn its advertised availability into a short loop of map frames. Pure functions, no map.
 *
 * Frame lists always come from what each source publishes (RainViewer manifest, WMS GetCapabilities
 * TIME dimension, GIBS WMTS time dimension), never from the clock.
 *
 * Endpoints verified with curl on 2026-12-19 (HTTP 200, `Access-Control-Allow-Origin: *` on the
 * JSON/XML documents the browser reads, and on the images; tiles checked to be PNG images):
 * - RainViewer manifest https://api.rainviewer.com/public/weather-maps.json: radar.past = 13 frames
 *   at 10 min (2 h), nowcast empty. Tiles {host}{path}/{256|512}/{z}/{x}/{y}/{colour}/{smooth}_{snow}.png:
 *   z7 renders radar, z8 returns a "Zoom Level Not Supported" picture; colours 2 and 4 return the
 *   same bytes (a single scheme survives the 2026 cut-back). 512 px tiles work at z7.
 * - DWD https://maps.dwd.de/geoserver/dwd/Niederschlagsradar/ows (layer-specific capabilities,
 *   37 kB): time = start/end/PT5M ending 2 h after the REFERENCE_TIME default (the nowcast).
 *   GetMap with WMS 1.1.1 + srs=EPSG:3857 + TIME returns PNG; a time outside the list returns XML.
 * - NOAA MRMS CONUS https://opengeo.ncep.noaa.gov/geoserver/conus/conus_bref_qcd/ows (10 kB,
 *   WMS 1.1.1 Extent: explicit list, ~2 min spacing over 2 h); GetMap honours TIME.
 *   nowCOAST (nowcoast.noaa.gov) also works but its capabilities are 33 kB for several mosaics.
 * - EUMETSAT View https://view.eumetsat.int/geoserver/mtg_fd/{layer}/ows (6–8 kB each):
 *   mtg_fd:h40b, mtg_fd:ir105_hrfi, mtg_fd:rgb_geocolour, time = start/end/PT10M; GetMap via
 *   https://view.eumetsat.int/geoserver/wms with TIME returns PNG.
 * - NASA GIBS https://gibs.earthdata.nasa.gov/wmts/epsg3857/best: the full WMTSCapabilities.xml is
 *   6.5 MB, so the layer-specific "Domains" resource (…/{layer}/default/{matrixSet}/all/{start}--{end}.xml,
 *   ~400 bytes) is read instead; both carry the same time intervals. Tiles {z}/{y}/{x} in
 *   GoogleMapsCompatible_Level6 (z7 answers 400).
 */
import { L, LOCALE } from '../i18n';
import type { RasterSourceSpecification } from 'maplibre-gl';
import type { Observation } from '../state/store';

export type ObsKind = Exclude<Observation, 'none'>;

/** Longitudes in degrees; west > east means the box crosses the antimeridian. */
export interface LonLatBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface ObsFrame {
  time: Date;
  tiles: string[];
  /** True for nowcast frames (after the latest observation). */
  forecast: boolean;
}

export interface FrameIO {
  fetchText(url: string): Promise<string>;
  now(): Date;
  /** True when the image at this URL exists (HEAD request). */
  probe(url: string): Promise<boolean>;
}

interface LoopShape {
  /** Minimum spacing between frames. */
  strideMs: number;
  /** Most frames kept (each frame is one raster layer on the map). */
  max: number;
}

interface SourceBase {
  id: string;
  kind: ObsKind;
  name: string;
  /** Coverage and limits in plain French, shown next to the selector. */
  summary: string;
  /** HTML for the map attribution control. */
  attribution: string;
  /** Area where the source has meaningful data (not the nominal grid extent). */
  coverage: LonLatBox;
  /** Approximate pixel size, used to choose the default (finest first). */
  resolutionKm: number;
  /** Satellite-derived estimate offered in radar mode: always ranked after real radars. */
  estimate?: boolean;
  /** Sub-satellite longitude: among equal resolutions, the satellite overhead wins (less parallax). */
  subLon?: number;
  tileSize: 256 | 512;
  /** Highest tile zoom the source serves; MapLibre overzooms beyond. */
  maxzoom: number;
  /** Advertised extent, so tiles are not requested where the server has nothing. */
  bounds?: [number, number, number, number];
  loop: LoopShape;
}

export interface RainViewerSource extends SourceBase {
  type: 'rainviewer';
}
export interface WmsSource extends SourceBase {
  type: 'wms';
  endpoint: string;
  layer: string;
  capabilities: string;
  /** Show this much nowcast after the reference time (sources with a forecast tail). */
  nowcastMs?: number;
}
export interface GibsSource extends SourceBase {
  type: 'gibs';
  layer: string;
  matrixSet: string;
}
export type ObsSource = RainViewerSource | WmsSource | GibsSource;

const MIN = 60_000;
const HOUR = 60 * MIN;

export const RAINVIEWER_MANIFEST = 'https://api.rainviewer.com/public/weather-maps.json';
/** Universal Blue, the only colour scheme RainViewer still serves. */
export const RAINVIEWER_COLOUR = 2;
const RAINVIEWER_OPTIONS = '1_1'; // smoothed, snow shown
const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const EUMETSAT_WMS = 'https://view.eumetsat.int/geoserver/wms';
const eumetsatCaps = (layer: string) => `https://view.eumetsat.int/geoserver/mtg_fd/${layer}/ows?service=WMS&version=1.3.0&request=GetCapabilities`;

const WORLD: LonLatBox = { west: -180, south: -85, east: 180, north: 85 };
/** Useful part of a geostationary disc: about 65° around the sub-satellite point. */
const disc = (subLon: number): LonLatBox => ({ west: wrapLon(subLon - 65), south: -65, east: wrapLon(subLon + 65), north: 65 });

const EUMETSAT_ATTR = '<a href="https://view.eumetsat.int/" target="_blank" rel="noopener">© EUMETSAT</a>';
const GIBS_ATTR = (sat: string) => `<a href="https://www.earthdata.nasa.gov/gibs" target="_blank" rel="noopener">NASA GIBS</a>, ${sat}`;

export const OBS_SOURCES: ObsSource[] = [
  {
    id: 'dwd',
    type: 'wms',
    kind: 'radar',
    name: 'DWD',
    summary: L('Radar du service météo allemand : Allemagne et abords, 1 km, toutes les 5 min, avec 1 h de prévision immédiate.', 'German weather service radar: Germany and around, 1 km, every 5 min, with a 1 h nowcast.'),
    attribution: '<a href="https://www.dwd.de/" target="_blank" rel="noopener">© Deutscher Wetterdienst</a>',
    coverage: { west: 4.5, south: 46.5, east: 16.5, north: 56 },
    bounds: [1.46, 45.68, 18.74, 56.22],
    resolutionKm: 1,
    tileSize: 256,
    maxzoom: 10,
    endpoint: 'https://maps.dwd.de/geoserver/dwd/wms',
    layer: 'dwd:Niederschlagsradar',
    capabilities: 'https://maps.dwd.de/geoserver/dwd/Niederschlagsradar/ows?service=WMS&version=1.3.0&request=GetCapabilities',
    nowcastMs: HOUR,
    loop: { strideMs: 15 * MIN, max: 12 }
  },
  {
    id: 'noaa',
    type: 'wms',
    kind: 'radar',
    name: 'NOAA MRMS',
    summary: L('Mosaïque radar américaine : États-Unis contigus, 1 km, environ 2 h passées.', 'US radar mosaic: contiguous United States, 1 km, about the last 2 h.'),
    attribution: '<a href="https://www.nssl.noaa.gov/projects/mrms/" target="_blank" rel="noopener">NOAA MRMS</a>',
    coverage: { west: -127, south: 23, east: -65, north: 50 },
    bounds: [-130, 20, -60, 55],
    resolutionKm: 1,
    tileSize: 256,
    maxzoom: 10,
    endpoint: 'https://opengeo.ncep.noaa.gov/geoserver/conus/conus_bref_qcd/ows',
    layer: 'conus_bref_qcd',
    capabilities: 'https://opengeo.ncep.noaa.gov/geoserver/conus/conus_bref_qcd/ows?service=WMS&version=1.1.1&request=GetCapabilities',
    loop: { strideMs: 10 * MIN, max: 12 }
  },
  {
    id: 'rainviewer',
    type: 'rainviewer',
    kind: 'radar',
    name: 'RainViewer',
    summary: L('RainViewer : radar mondial là où des radars existent, 2 h passées, zoom limité.', 'RainViewer: worldwide radar where radars exist, last 2 h, limited zoom.'),
    attribution: '<a href="https://www.rainviewer.com/" target="_blank" rel="noopener">RainViewer</a>',
    coverage: WORLD,
    resolutionKm: 2,
    tileSize: 512,
    maxzoom: 7,
    // RainViewer allows 100 requests per minute per IP: one frame every 20 min keeps a loop under it.
    loop: { strideMs: 20 * MIN, max: 7 }
  },
  {
    id: 'eumetsat-precip',
    type: 'wms',
    kind: 'radar',
    name: L('EUMETSAT précipitations', 'EUMETSAT precipitation'),
    summary: L('Estimation satellitaire des précipitations (pas un radar) : Europe et Afrique, toutes les 10 min.', 'Precipitation estimated from satellite (not a radar): Europe and Africa, every 10 min.'),
    attribution: EUMETSAT_ATTR,
    coverage: disc(0),
    resolutionKm: 3,
    estimate: true,
    tileSize: 256,
    maxzoom: 8,
    endpoint: EUMETSAT_WMS,
    layer: 'mtg_fd:h40b',
    capabilities: eumetsatCaps('h40b'),
    loop: { strideMs: 10 * MIN, max: 12 }
  },
  {
    id: 'eumetsat-ir',
    type: 'wms',
    kind: 'satellite',
    name: L('EUMETSAT infrarouge', 'EUMETSAT infrared'),
    summary: L('Meteosat MTG, infrarouge 10,5 µm : Europe et Afrique, 1 km, jour et nuit, toutes les 10 min.', 'Meteosat MTG, 10.5 µm infrared: Europe and Africa, 1 km, day and night, every 10 min.'),
    attribution: EUMETSAT_ATTR,
    coverage: disc(0),
    subLon: 0,
    resolutionKm: 1,
    tileSize: 256,
    maxzoom: 9,
    endpoint: EUMETSAT_WMS,
    layer: 'mtg_fd:ir105_hrfi',
    capabilities: eumetsatCaps('ir105_hrfi'),
    loop: { strideMs: 10 * MIN, max: 12 }
  },
  {
    id: 'eumetsat-geocolour',
    type: 'wms',
    kind: 'satellite',
    name: L('EUMETSAT couleurs', 'EUMETSAT colour'),
    summary: L('Meteosat MTG, couleurs naturelles le jour et infrarouge la nuit : Europe et Afrique, toutes les 10 min.', 'Meteosat MTG, natural colours by day and infrared by night: Europe and Africa, every 10 min.'),
    attribution: EUMETSAT_ATTR,
    coverage: disc(0),
    subLon: 0,
    // Resolution not advertised by the service: ranked after the 1 km infrared.
    resolutionKm: 2,
    tileSize: 256,
    maxzoom: 9,
    endpoint: EUMETSAT_WMS,
    layer: 'mtg_fd:rgb_geocolour',
    capabilities: eumetsatCaps('rgb_geocolour'),
    loop: { strideMs: 10 * MIN, max: 12 }
  },
  {
    id: 'gibs-goes-east',
    type: 'gibs',
    kind: 'satellite',
    name: L('GOES-Est', 'GOES-East'),
    summary: L('GOES-Est, infrarouge (NASA GIBS) : Amériques et Atlantique, 2 km, zoom limité, publié avec un peu de retard.', 'GOES-East, infrared (NASA GIBS): Americas and Atlantic, 2 km, limited zoom, published slightly late.'),
    attribution: GIBS_ATTR('NOAA GOES'),
    coverage: disc(-75.2),
    subLon: -75.2,
    resolutionKm: 2,
    tileSize: 256,
    maxzoom: 6,
    layer: 'GOES-East_ABI_Band13_Clean_Infrared',
    matrixSet: 'GoogleMapsCompatible_Level6',
    loop: { strideMs: 10 * MIN, max: 12 }
  },
  {
    id: 'gibs-goes-west',
    type: 'gibs',
    kind: 'satellite',
    name: L('GOES-Ouest', 'GOES-West'),
    summary: L('GOES-Ouest, infrarouge (NASA GIBS) : Pacifique est et ouest des Amériques, 2 km, zoom limité.', 'GOES-West, infrared (NASA GIBS): eastern Pacific and western Americas, 2 km, limited zoom.'),
    attribution: GIBS_ATTR('NOAA GOES'),
    coverage: disc(-137.2),
    subLon: -137.2,
    resolutionKm: 2,
    tileSize: 256,
    maxzoom: 6,
    layer: 'GOES-West_ABI_Band13_Clean_Infrared',
    matrixSet: 'GoogleMapsCompatible_Level6',
    loop: { strideMs: 10 * MIN, max: 12 }
  },
  {
    id: 'gibs-himawari',
    type: 'gibs',
    kind: 'satellite',
    name: 'Himawari',
    summary: L('Himawari, infrarouge (NASA GIBS) : Asie de l’Est, Océanie et Pacifique ouest, 2 km, zoom limité.', 'Himawari, infrared (NASA GIBS): East Asia, Oceania and western Pacific, 2 km, limited zoom.'),
    attribution: GIBS_ATTR('JMA Himawari'),
    coverage: disc(140.7),
    subLon: 140.7,
    resolutionKm: 2,
    tileSize: 256,
    maxzoom: 6,
    layer: 'Himawari_AHI_Band13_Clean_Infrared',
    matrixSet: 'GoogleMapsCompatible_Level6',
    loop: { strideMs: 10 * MIN, max: 12 }
  }
];

export function sourceById(id: string): ObsSource | undefined {
  return OBS_SOURCES.find((s) => s.id === id);
}

function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

export function covers(box: LonLatBox, lon: number, lat: number): boolean {
  if (lat < box.south || lat > box.north) return false;
  const x = wrapLon(lon);
  return box.west <= box.east ? x >= box.west && x <= box.east : x >= box.west || x <= box.east;
}

const lonDistance = (a: number, b: number) => Math.abs(wrapLon(a - b));

/** Sources of this kind covering the point, best first. */
export function sourcesAt(kind: ObsKind, lon: number, lat: number): ObsSource[] {
  return OBS_SOURCES.filter((s) => s.kind === kind && covers(s.coverage, lon, lat)).sort(
    (a, b) =>
      Number(!!a.estimate) - Number(!!b.estimate) ||
      a.resolutionKm - b.resolutionKm ||
      (a.subLon !== undefined && b.subLon !== undefined ? lonDistance(lon, a.subLon) - lonDistance(lon, b.subLon) : 0)
  );
}

export function defaultSource(kind: ObsKind, lon: number, lat: number): ObsSource | undefined {
  return sourcesAt(kind, lon, lat)[0];
}

/* ---------- Time dimensions ---------- */

/** One advertised availability item: a single time (step 0) or start/end/period. */
export interface TimeRun {
  start: number;
  end: number;
  step: number;
}

/** ISO 8601 duration (PT10M, PT5M, P1D, PT1H30M) in ms. */
export function parseDuration(text: string): number {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(text.trim());
  if (!m) throw new Error(L(`Durée ISO illisible : ${text}`, `Unreadable ISO duration: ${text}`));
  return ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * MIN + Number(m[4] ?? 0) * 1000;
}

/** Parse a WMS/WMTS time dimension value: comma-separated times and start/end/period intervals. */
export function parseTimeDimension(text: string): TimeRun[] {
  const runs: TimeRun[] = [];
  for (const raw of text.split(',')) {
    const item = raw.trim();
    if (!item) continue;
    const [a, b, p] = item.split('/');
    const start = Date.parse(a);
    if (Number.isNaN(start)) continue;
    if (b === undefined) runs.push({ start, end: start, step: 0 });
    else {
      const end = Date.parse(b);
      if (Number.isNaN(end)) continue;
      runs.push({ start, end, step: p ? parseDuration(p) : 0 });
    }
  }
  return runs;
}

/** Every advertised time in [from, to], ascending. Intervals are only expanded inside the window. */
export function timesBetween(runs: TimeRun[], from: number, to: number): number[] {
  const out = new Set<number>();
  for (const r of runs) {
    if (r.end < from || r.start > to) continue;
    if (r.step <= 0) {
      if (r.start >= from && r.start <= to) out.add(r.start);
      if (r.end !== r.start && r.end >= from && r.end <= to) out.add(r.end);
      continue;
    }
    const k0 = Math.max(0, Math.ceil((from - r.start) / r.step));
    for (let t = r.start + k0 * r.step; t <= Math.min(r.end, to); t += r.step) out.add(t);
  }
  return [...out].sort((a, b) => a - b);
}

export function latestTime(runs: TimeRun[]): number | undefined {
  return runs.length ? Math.max(...runs.map((r) => r.end)) : undefined;
}

/**
 * Keep the newest time at or before `end`, then walk back taking the next time at least one stride
 * older, up to `max` times. Returns ascending times.
 */
export function pickTimes(runs: TimeRun[], end: number, loop: LoopShape): number[] {
  // A minute of slack absorbs irregular lists (NOAA publishes about every 2 min, not on a grid).
  const slack = Math.min(MIN, loop.strideMs / 10);
  const candidates = timesBetween(runs, end - loop.strideMs * (loop.max + 1), end).reverse();
  const picked: number[] = [];
  for (const t of candidates) {
    if (picked.length >= loop.max) break;
    if (!picked.length || picked[picked.length - 1] - t >= loop.strideMs - slack) picked.push(t);
  }
  return picked.reverse();
}

/* ---------- XML helpers ---------- */

function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error(L('Document de disponibilité illisible', 'Unreadable availability document'));
  return doc;
}

const byTag = (root: Document | Element, tag: string) => Array.from(root.getElementsByTagNameNS('*', tag));
const childText = (el: Element, tag: string) => Array.from(el.children).find((c) => c.localName === tag)?.textContent?.trim();

/* ---------- RainViewer ---------- */

export interface RainViewerManifest {
  version?: string;
  generated?: number;
  host: string;
  radar: { past: { time: number; path: string }[]; nowcast?: { time: number; path: string }[] };
}

export function rainviewerFrames(manifest: RainViewerManifest, loop: LoopShape = sourceById('rainviewer')!.loop): ObsFrame[] {
  const past = manifest?.radar?.past;
  if (!manifest?.host || !Array.isArray(past)) throw new Error(L('Manifeste RainViewer inattendu', 'Unexpected RainViewer manifest'));
  const byTime = new Map(past.map((f) => [f.time * 1000, f.path]));
  const runs = past.map((f) => ({ start: f.time * 1000, end: f.time * 1000, step: 0 }));
  const end = latestTime(runs);
  if (end === undefined) return [];
  return pickTimes(runs, end, loop).map((t) => ({
    time: new Date(t),
    tiles: [`${manifest.host}${byTime.get(t)}/512/{z}/{x}/{y}/${RAINVIEWER_COLOUR}/${RAINVIEWER_OPTIONS}.png`],
    forecast: false
  }));
}

/* ---------- WMS ---------- */

/** GetMap tile template for MapLibre: it fills `{bbox-epsg-3857}` per tile. */
export function wmsTileUrl(endpoint: string, layer: string, time: Date): string {
  return (
    `${endpoint}?service=WMS&version=1.1.1&request=GetMap&layers=${layer}&styles=` +
    `&format=image/png&transparent=true&srs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256` +
    `&TIME=${time.toISOString()}`
  );
}

/** Time dimension (and the reference time when the server has a nowcast tail) of one WMS layer. */
export function parseWmsTimes(xml: string, layer: string): { runs: TimeRun[]; reference?: number } {
  const doc = parseXml(xml);
  const bare = layer.includes(':') ? layer.split(':')[1] : layer;
  const el = byTag(doc, 'Layer').find((l) => {
    const name = childText(l, 'Name');
    return name === layer || name === bare;
  });
  if (!el) throw new Error(L(`Couche ${layer} absente des capacités`, `Layer ${layer} missing from the capabilities`));
  // WMS 1.3.0 puts the values in <Dimension>, 1.1.1 in <Extent>.
  const dims = Array.from(el.children).filter((c) => c.localName === 'Dimension' || c.localName === 'Extent');
  const time = dims.find((d) => d.getAttribute('name')?.toLowerCase() === 'time' && d.textContent?.trim());
  if (!time) throw new Error(L(`Pas de dimension temporelle pour ${layer}`, `No time dimension for ${layer}`));
  const ref = dims.find((d) => d.getAttribute('name') === 'REFERENCE_TIME')?.getAttribute('default');
  const reference = ref ? Date.parse(ref) : undefined;
  return { runs: parseTimeDimension(time.textContent ?? ''), reference: Number.isNaN(reference) ? undefined : reference };
}

export function wmsFrames(source: WmsSource, xml: string): ObsFrame[] {
  const { runs, reference } = parseWmsTimes(xml, source.layer);
  const latest = latestTime(runs);
  if (latest === undefined) return [];
  const end = reference !== undefined && source.nowcastMs !== undefined ? Math.min(latest, reference + source.nowcastMs) : latest;
  return pickTimes(runs, end, source.loop).map((t) => ({
    time: new Date(t),
    tiles: [wmsTileUrl(source.endpoint, source.layer, new Date(t))],
    forecast: reference !== undefined && source.nowcastMs !== undefined && t > reference
  }));
}

/* ---------- GIBS WMTS ---------- */

/** GIBS writes times without milliseconds in tile paths. */
const gibsTime = (t: number) => new Date(t).toISOString().replace('.000Z', 'Z');

/**
 * Time dimension from either the WMTS capabilities (the layer's <Dimension><Value> list) or the
 * layer-specific domains document (<Domain>).
 */
export function parseGibsTimes(xml: string, layer: string): TimeRun[] {
  const doc = parseXml(xml);
  const domain = byTag(doc, 'Domain')[0];
  if (domain) return parseTimeDimension(domain.textContent ?? '');
  const el = byTag(doc, 'Layer').find((l) => childText(l, 'Identifier') === layer);
  if (!el) throw new Error(L(`Couche ${layer} absente des capacités`, `Layer ${layer} missing from the capabilities`));
  const dim = Array.from(el.children).find((c) => c.localName === 'Dimension' && childText(c, 'Identifier')?.toLowerCase() === 'time');
  if (!dim) throw new Error(L(`Pas de dimension temporelle pour ${layer}`, `No time dimension for ${layer}`));
  return byTag(dim, 'Value').flatMap((v) => parseTimeDimension(v.textContent ?? ''));
}

export function gibsTileUrl(source: GibsSource, time: number): string {
  return `${GIBS}/${source.layer}/default/${gibsTime(time)}/${source.matrixSet}/{z}/{y}/{x}.png`;
}

export function gibsDomainsUrl(source: GibsSource, now: Date): string {
  // A query window only: the frames themselves come from the times GIBS returns.
  const from = gibsTime(Math.floor((now.getTime() - 24 * HOUR) / HOUR) * HOUR);
  const to = gibsTime(Math.ceil((now.getTime() + HOUR) / HOUR) * HOUR);
  return `${GIBS}/1.0.0/${source.layer}/default/${source.matrixSet}/all/${from}--${to}.xml`;
}

/** GIBS tiles of the newest advertised times are not all served yet: see gibsLoad. */
const GIBS_SETTLE_MS = 20 * MIN;
const GIBS_PROBES = 4;

export function gibsFrames(source: GibsSource, xml: string, end?: number): ObsFrame[] {
  const runs = parseGibsTimes(xml, source.layer);
  const latest = end ?? latestTime(runs);
  if (latest === undefined) return [];
  return pickTimes(runs, latest, source.loop).map((t) => ({ time: new Date(t), tiles: [gibsTileUrl(source, t)], forecast: false }));
}

/**
 * GIBS lists a time before all its tiles are served (checked 2026-12-19 around 15:40 UTC: GOES-East
 * 15:20 and Himawari 15:10 were advertised while their tiles answered 404; for GOES-East 15:10 some
 * tiles were served and others still 404, while every 15:00 tile was served). A loop opening on a
 * blank frame would read as "no clouds", so the loop ends 20 min before the newest advertised time,
 * at the newest time whose world tile (z0) is served.
 */
async function gibsLoad(source: GibsSource, io: FrameIO): Promise<ObsFrame[]> {
  const xml = await io.fetchText(gibsDomainsUrl(source, io.now()));
  const runs = parseGibsTimes(xml, source.layer);
  const latest = latestTime(runs);
  if (latest === undefined) return [];
  const settled = latest - GIBS_SETTLE_MS;
  const newest = timesBetween(runs, settled - 24 * HOUR, settled).slice(-GIBS_PROBES).reverse();
  for (const t of newest) {
    const z0 = gibsTileUrl(source, t).replace('{z}/{y}/{x}', '0/0/0');
    if (await io.probe(z0)) return gibsFrames(source, xml, t);
  }
  return [];
}

/* ---------- Loading and map specs ---------- */

/** Fetch the source's availability document and build its loop. */
export async function loadFrames(source: ObsSource, io: FrameIO): Promise<ObsFrame[]> {
  switch (source.type) {
    case 'rainviewer':
      return rainviewerFrames(JSON.parse(await io.fetchText(RAINVIEWER_MANIFEST)) as RainViewerManifest, source.loop);
    case 'wms':
      return wmsFrames(source, await io.fetchText(source.capabilities));
    case 'gibs':
      return gibsLoad(source, io);
  }
}

export function rasterSpec(source: ObsSource, frame: ObsFrame): RasterSourceSpecification {
  return {
    type: 'raster',
    tiles: frame.tiles,
    tileSize: source.tileSize,
    maxzoom: source.maxzoom,
    attribution: source.attribution,
    ...(source.bounds ? { bounds: source.bounds } : {})
  };
}

/* ---------- French wording ---------- */

/** « il y a 20 min », « il y a 1 h 40 », « prévu dans 30 min ». */
export function formatAge(time: Date, now: Date): string {
  const diff = Math.round((now.getTime() - time.getTime()) / MIN);
  if (Math.abs(diff) < 1) return L('à l’instant', 'just now');
  const span = (m: number) => (m < 60 ? `${m} min` : m % 60 ? L(`${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`, `${Math.floor(m / 60)} h ${m % 60} min`) : `${m / 60} h`);
  return diff > 0 ? L(`il y a ${span(diff)}`, `${span(diff)} ago`) : L(`prévu dans ${span(-diff)}`, `due in ${span(-diff)}`);
}

const timeFormat = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', hour: '2-digit', minute: '2-digit' });

/** Frame time in the user's local time, e.g. « sam. 16:20 ». */
export function formatFrameTime(time: Date): string {
  return timeFormat.format(time);
}
