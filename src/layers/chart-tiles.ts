/**
 * Map tiles painted in the browser, each under its own URL scheme:
 * - kornog-depth: depth colours, cut at the drawn coastline;
 * - kornog-land: land alone, laid over the weather field at close zoom;
 * - kornog-seamarks: OpenSeaMap marks with a pale edge, readable on any water; when OpenSeaMap does
 *   not answer, the marks of the files on the device (marks/), drawn here.
 */
import type { AddProtocolAction, RequestParameters } from 'maplibre-gl';
import { CHART_DEPTHS, LAND_VEIL } from '../map/basemap';
import { readWater, type WaterTile } from '../map/water-tiles';
import { token } from '../ui/dom';
import { shadePixels, type Rgb } from './depth/bands';
import { DepthStore, gridsIn, levelFor, type Box } from './depth/grid';
import { boxAround, drawMarks, drawNames, placeMarks } from './marks/draw';
import { seamarkFeed } from './marks/feed';
import { markStore } from './marks/store';
import { SEAMARKS_PROTOCOL, SEAMARKS_TILES } from './seamarks';

const SIZE = 512;
/** One store for the page: both maps of the split view and the figures read the same grids. */
export const depthStore = new DepthStore();

type Canvas = OffscreenCanvas | HTMLCanvasElement;
type Ctx = CanvasRenderingContext2D;

function canvasOf(size: number): { canvas: Canvas; ctx: Ctx } {
  const canvas = typeof OffscreenCanvas === 'undefined' ? Object.assign(document.createElement('canvas'), { width: size, height: size }) : new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d') as Ctx | null;
  if (!ctx) throw new Error('no canvas');
  return { canvas, ctx };
}

const picture = (canvas: Canvas): Promise<ImageBitmap> => ('transferToImageBitmap' in canvas ? Promise.resolve(canvas.transferToImageBitmap()) : createImageBitmap(canvas));

/** Fill every water body, islands left out. */
function fillWater(ctx: Ctx, water: WaterTile, size: number): void {
  const k = size * water.scale;
  for (const rings of water.shapes) {
    ctx.beginPath();
    for (const r of rings) {
      for (let i = 0; i < r.length; i += 2) {
        const x = r[i] * k - water.dx * size;
        const y = r[i + 1] * k - water.dy * size;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
    ctx.fill('evenodd');
  }
}

export interface TileAddress {
  z: number;
  x: number;
  y: number;
}

export function parseTile(url: string): TileAddress {
  const m = /^[\w-]+:\/\/(?:light|dark)\/(\d+)\/(\d+)\/(\d+)$/.exec(url);
  if (!m) throw new Error(`bad tile address ${url}`);
  return { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) };
}

const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
export const boxOf = ({ z, x, y }: TileAddress): Box => ({ west: lonOf(x, z), east: lonOf(x + 1, z), north: latOf(y, z), south: latOf(y + 1, z) });

/** `#rrggbb`, the form every chart colour token has. */
export function rgbOf(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export const DEPTH_TOKENS = ['--chart-dry', '--chart-depth-0', '--chart-depth-2', '--chart-depth-5', '--chart-depth-10', '--chart-depth-20'] as const;

async function depthTile(t: TileAddress, signal: AbortSignal): Promise<ImageBitmap> {
  const level = levelFor(t.z);
  const [water] = await Promise.all([readWater(t.z, t.x, t.y, signal), ...gridsIn(level, boxOf(t)).map((g) => depthStore.load(g))]);
  signal.throwIfAborted();
  const { canvas, ctx } = canvasOf(SIZE);
  const lats = Float64Array.from({ length: SIZE }, (_, r) => latOf(t.y + (r + 0.5) / SIZE, t.z));
  const lons = Float64Array.from({ length: SIZE }, (_, c) => lonOf(t.x + (c + 0.5) / SIZE, t.z));
  const img = ctx.createImageData(SIZE, SIZE);
  const read = (r: number, c: number) => depthStore.depthAt(level, lats[r], lons[c]);
  // Without the coastline, land cannot be told from a beach that uncovers: both are left out
  const wetOnly = (r: number, c: number) => {
    const d = read(r, c);
    return d > 0 ? d : NaN;
  };
  const colours = DEPTH_TOKENS.map((name) => rgbOf(token(name)));
  shadePixels(img.data, SIZE, water ? read : wetOnly, colours, rgbOf(token('--chart-contour')));
  ctx.putImageData(img, 0, 0);
  if (water) {
    const mask = canvasOf(SIZE);
    fillWater(mask.ctx, water, SIZE);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(mask.canvas, 0, 0);
  }
  return picture(canvas);
}

async function landTile(t: TileAddress, signal: AbortSignal): Promise<ImageBitmap> {
  const water = await readWater(t.z, t.x, t.y, signal);
  signal.throwIfAborted();
  const { canvas, ctx } = canvasOf(SIZE);
  // An unread tile says nothing about where the land is
  if (water) {
    ctx.fillStyle = token('--map-land');
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.globalCompositeOperation = 'destination-out';
    fillWater(ctx, water, SIZE);
  }
  return picture(canvas);
}

/** Pixels the pale edge reaches around a mark, on a tile of 256. */
const EDGE = 1.5;
/** At sea a phone often shows a signal that never answers: past this, the marks of the device are drawn. */
const SEAMARKS_TIMEOUT_MS = 8_000;

function withEdge(mark: CanvasImageSource, size: number): { canvas: Canvas; ctx: Ctx } {
  const { canvas, ctx } = canvasOf(size);
  const edge = (EDGE * size) / 256;
  for (let k = 0; k < 8; k++) ctx.drawImage(mark, edge * Math.cos((k * Math.PI) / 4), edge * Math.sin((k * Math.PI) / 4));
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = token('--chart-mark-edge');
  ctx.fillRect(0, 0, size, size);
  ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(mark, 0, 0);
  return { canvas, ctx };
}

/** The marks of the files on the device; `missing` when some of the tile is in no file that can be read. */
async function savedMarks(t: TileAddress): Promise<ImageBitmap> {
  const read = await Promise.allSettled(markStore.cellsIn(boxAround(t)).map((c) => markStore.load(c)));
  const marks = read.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  seamarkFeed.record(t, markStore.covers(boxOf(t)) && read.every((r) => r.status === 'fulfilled') ? 'saved' : 'missing');
  const placed = placeMarks(marks, t);
  const symbols = canvasOf(SIZE);
  drawMarks(symbols.ctx, placed, SIZE);
  const { canvas, ctx } = withEdge(symbols.canvas, SIZE);
  drawNames(ctx, placed, SIZE, token('--chart-sounding'), token('--chart-water-halo'));
  return picture(canvas);
}

/** The picture of OpenSeaMap; null when it does not answer. */
async function seamarkPicture(t: TileAddress, signal: AbortSignal): Promise<ImageBitmap | null> {
  const url = SEAMARKS_TILES.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y));
  let status: number;
  let blob: Blob;
  try {
    const r = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(SEAMARKS_TIMEOUT_MS)]) });
    status = r.status;
    blob = await r.blob();
  } catch {
    signal.throwIfAborted();
    return null;
  }
  if (status >= 500) return null;
  seamarkFeed.record(t, 'live');
  // It answers, and has no such tile
  if (status !== 200) throw new Error(`seamarks: ${status}`);
  return createImageBitmap(blob);
}

async function seamarkTile(t: TileAddress, signal: AbortSignal): Promise<ImageBitmap> {
  const mark = await seamarkPicture(t, signal);
  if (!mark) return savedMarks(t);
  const { canvas } = withEdge(mark, mark.width);
  mark.close();
  return picture(canvas);
}

const action =
  (paint: (t: TileAddress, signal: AbortSignal) => Promise<ImageBitmap>): AddProtocolAction =>
  async (request: RequestParameters, abort: AbortController) => ({ data: await paint(parseTile(request.url), abort.signal) });

export function addChartProtocols(add: (scheme: string, load: AddProtocolAction) => void): void {
  add(CHART_DEPTHS, action(depthTile));
  add(LAND_VEIL, action(landTile));
  add(SEAMARKS_PROTOCOL, action(seamarkTile));
}
