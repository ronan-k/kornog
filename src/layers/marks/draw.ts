/**
 * Sea marks drawn in the browser, for the tiles OpenSeaMap cannot give without a network. Shapes and
 * colours are those of the buoyage of region A (Europe): the topmark tells the kind, as on the water.
 */
import type { Mark, MarkKind } from './marks';
import type { MarkBox } from './store';

interface TileAddress {
  z: number;
  x: number;
  y: number;
}

export interface Placed {
  mark: Mark;
  /** Pixels from the top left corner of the tile, which is 256 wide. */
  x: number;
  y: number;
  scale: number;
  label: string;
}

const TILE = 256;
/** How far a mark and its name may reach into the next tile, pixels. */
const REACH = 130;
/** Tile zoom each kind appears from: the main marks first, as on charts of smaller scale. */
const FROM: Record<MarkKind, number> = { north: 10, south: 10, east: 10, west: 10, isolated: 10, safe: 10, light: 10, port: 11, starboard: 11, rock: 11, wreck: 11, obstruction: 11, special: 13 };
/** Names that matter most are placed first. */
const ORDER: MarkKind[] = ['north', 'south', 'east', 'west', 'isolated', 'rock', 'wreck', 'light', 'port', 'starboard', 'safe', 'obstruction', 'special'];
const NAMES_FROM = 14;
const LIGHTS_FROM = 15;
const NAME_PX = 11;

const xOf = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
const yOf = (lat: number, z: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z;
const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

/** The ground whose marks can show on a tile. */
export function boxAround({ z, x, y }: TileAddress): MarkBox {
  const m = REACH / TILE;
  return { west: lonOf(x - m, z), east: lonOf(x + 1 + m, z), north: latOf(y - m, z), south: latOf(y + 1 + m, z) };
}

const isDanger = (k: MarkKind) => k === 'rock' || k === 'wreck' || k === 'obstruction';

export function placeMarks(marks: readonly Mark[], { z, x, y }: TileAddress): Placed[] {
  const scale = z <= 10 ? 0.7 : z <= 12 ? 0.8 : 1;
  const placed: Placed[] = [];
  const names: { left: number; right: number; y: number }[] = [];
  for (const kind of ORDER) {
    if (z < FROM[kind]) continue;
    for (const mark of marks) {
      if (mark.kind !== kind) continue;
      const px = (xOf(mark.lon, z) - x) * TILE;
      const py = (yOf(mark.lat, z) - y) * TILE;
      if (px < -REACH || py < -REACH || px > TILE + REACH || py > TILE + REACH) continue;
      let label = '';
      if (z >= NAMES_FROM) {
        const text = [mark.name, z >= LIGHTS_FROM && !isDanger(kind) ? mark.info : ''].filter(Boolean).join(' · ');
        const box = { left: px + 8, right: px + 10 + text.length * NAME_PX * 0.56, y: py };
        if (text && !names.some((n) => Math.abs(n.y - box.y) < NAME_PX + 2 && n.left < box.right && box.left < n.right)) {
          names.push(box);
          label = text;
        }
      }
      placed.push({ mark, x: px, y: py, scale, label });
    }
  }
  return placed;
}

const BLACK = '#111';
const YELLOW = '#f2c200';
const RED = '#cf1f1f';
const GREEN = '#0b8a3c';
const MAGENTA = '#b4168f';
const INK = '#1b2f3f';
const SHOAL = '#b9d8ec';

/** Body bands from the top, and which way each cone points. */
const CARDINALS = {
  north: { bands: [BLACK, YELLOW], cones: ['up', 'up'] },
  south: { bands: [YELLOW, BLACK], cones: ['down', 'down'] },
  east: { bands: [BLACK, YELLOW, BLACK], cones: ['up', 'down'] },
  west: { bands: [YELLOW, BLACK, YELLOW], cones: ['down', 'up'] }
} as const;

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function dot(c: Ctx, x: number, y: number, r: number, colour: string): void {
  c.fillStyle = colour;
  c.beginPath();
  c.arc(x, y, r, 0, 2 * Math.PI);
  c.fill();
}

function lines(c: Ctx, colour: string, width: number, ...segments: [number, number, number, number][]): void {
  c.strokeStyle = colour;
  c.lineWidth = width;
  c.beginPath();
  for (const [x1, y1, x2, y2] of segments) {
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
  }
  c.stroke();
}

function triangle(c: Ctx, top: number, half: number, height: number, up: boolean, colour: string): void {
  const base = up ? top + height : top;
  c.fillStyle = colour;
  c.beginPath();
  c.moveTo(-half, base);
  c.lineTo(half, base);
  c.lineTo(0, up ? top : top + height);
  c.fill();
}

function body(c: Ctx, bands: readonly string[], height = 11): void {
  const h = height / bands.length;
  bands.forEach((colour, i) => {
    c.fillStyle = colour;
    c.fillRect(-2.5, i * h - height, 5, h);
  });
}

/** Dotted over a pale blue disc, as charts circle what a keel can meet. */
function dangerRing(c: Ctx, r: number): void {
  dot(c, 0, 0, r, SHOAL);
  c.strokeStyle = INK;
  c.lineWidth = 1.2;
  c.setLineDash([1.4, 2]);
  c.beginPath();
  c.arc(0, 0, r, 0, 2 * Math.PI);
  c.stroke();
  c.setLineDash([]);
}

/** One symbol, its foot or centre at the origin. */
function symbol(c: Ctx, { kind, info, floating }: Mark): void {
  switch (kind) {
    case 'north':
    case 'south':
    case 'east':
    case 'west': {
      const { bands, cones } = CARDINALS[kind];
      body(c, bands);
      cones.forEach((way, i) => triangle(c, -24 + i * 6.5, 4, 5.5, way === 'up', BLACK));
      break;
    }
    case 'isolated':
      body(c, [BLACK, RED, BLACK]);
      dot(c, 0, -21, 3, BLACK);
      dot(c, 0, -14.5, 3, BLACK);
      break;
    case 'port':
      lines(c, RED, 2, [0, 0, 0, -6]);
      c.fillStyle = RED;
      c.fillRect(-4, -15, 8, 9);
      break;
    case 'starboard':
      lines(c, GREEN, 2, [0, 0, 0, -6]);
      triangle(c, -16, 5, 10, true, GREEN);
      break;
    case 'special':
      body(c, [YELLOW], 9);
      lines(c, YELLOW, 2.4, [-3.5, -17, 3.5, -10], [3.5, -17, -3.5, -10]);
      break;
    case 'safe':
      body(c, [RED, '#fff', RED], 9);
      dot(c, 0, -13, 3.2, RED);
      break;
    case 'light':
      c.fillStyle = MAGENTA;
      c.beginPath();
      c.moveTo(0, 0);
      c.quadraticCurveTo(11, 4, 13, 12);
      c.quadraticCurveTo(4, 10, 0, 0);
      c.fill();
      dot(c, 0, 0, 2.6, INK);
      break;
    case 'rock':
      dangerRing(c, 7.5);
      lines(c, INK, 1.8, [-4.5, 0, 4.5, 0], [0, -4.5, 0, 4.5]);
      // The chart signs: a star where it covers and uncovers, four dots when awash
      if (info === 'covers') lines(c, INK, 1.4, [-3.4, -3.4, 3.4, 3.4], [3.4, -3.4, -3.4, 3.4]);
      if (info === 'awash') for (const x of [-3, 3]) for (const y of [-3, 3]) dot(c, x, y, 0.9, INK);
      break;
    case 'wreck':
      dangerRing(c, 8.5);
      lines(c, INK, 1.6, [-6, 0, 6, 0], [0, -4, 0, 4], [-3.2, -2.6, -3.2, 2.6], [3.2, -2.6, 3.2, 2.6]);
      break;
    case 'obstruction':
      dangerRing(c, 6);
      dot(c, 0, 0, 1.6, INK);
      break;
  }
  if (isDanger(kind) || kind === 'light') return;
  // The exact place: a ring for a buoy, a point for a beacon
  dot(c, 0, 0, 2, BLACK);
  if (floating) dot(c, 0, 0, 1, '#fff');
  if (info) {
    c.fillStyle = MAGENTA;
    c.beginPath();
    c.ellipse(6, -3, 4.5, 1.8, Math.PI / 5, 0, 2 * Math.PI);
    c.fill();
  }
}

/** Draw the symbols of a tile on a square canvas; the pale edge is added by the caller. */
export function drawMarks(c: Ctx, placed: readonly Placed[], size: number): void {
  const k = size / TILE;
  // The main marks last, over the others
  for (const p of [...placed].reverse()) {
    c.setTransform(k * p.scale, 0, 0, k * p.scale, p.x * k, p.y * k);
    symbol(c, p.mark);
  }
  c.setTransform(1, 0, 0, 1, 0, 0);
}

/** Write their names, in the colours of the theme. */
export function drawNames(c: Ctx, placed: readonly Placed[], size: number, ink: string, halo: string): void {
  const k = size / TILE;
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.lineWidth = 3;
  c.font = `600 ${NAME_PX}px "Atkinson Hyperlegible Next Variable", system-ui, sans-serif`;
  c.strokeStyle = halo;
  c.fillStyle = ink;
  for (const p of placed) {
    if (!p.label) continue;
    c.setTransform(k, 0, 0, k, p.x * k, p.y * k);
    const x = isDanger(p.mark.kind) ? 11 : 9;
    c.strokeText(p.label, x, 0);
    c.fillText(p.label, x, 0);
  }
  c.setTransform(1, 0, 0, 1, 0, 0);
}
