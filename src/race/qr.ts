/**
 * QR code of a short text, made in the page: the course goes from one phone to the next without any
 * service. Byte mode, correction level L (screen to camera, nothing is torn or dirty), up to
 * version 25: beyond that a phone cannot read it from another phone anyway. ISO/IEC 18004.
 */

/** Correction words per block and number of blocks for level L, versions 1 to 25. */
const ECC = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26];
const BLOCKS = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12];
const LEVEL_L = 1;

/** Alignment patterns per side, from version 2. */
const alignments = (v: number): number => (v === 1 ? 0 : Math.floor(v / 7) + 2);

/** Codewords a version holds, data and correction. */
function capacity(v: number): number {
  const n = alignments(v);
  const patterns = n ? (25 * n - 10) * n - 55 + (v >= 7 ? 36 : 0) : 0;
  return Math.floor(((16 * v + 128) * v + 64 - patterns) / 8);
}
const dataWords = (v: number): number => capacity(v) - ECC[v - 1] * BLOCKS[v - 1];

/** Product in the field of 256 elements of the standard. */
function times(a: number, b: number): number {
  let x = 0;
  for (let k = 7; k >= 0; k--) x = (x << 1) ^ ((x >> 7) * 0x11d) ^ (((b >> k) & 1) * a);
  return x;
}

/** Correction words of a block: the remainder of its division by the generator. */
function correction(data: number[], degree: number): number[] {
  const generator = new Array<number>(degree).fill(0);
  generator[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) generator[j] = times(generator[j], root) ^ (generator[j + 1] ?? 0);
    root = times(root, 2);
  }
  const rest = new Array<number>(degree).fill(0);
  for (const word of data) {
    const factor = word ^ rest.shift()!;
    rest.push(0);
    generator.forEach((g, i) => (rest[i] ^= times(g, factor)));
  }
  return rest;
}

function codewords(bytes: Uint8Array, v: number): number[] {
  const bits: number[] = [];
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  const room = dataWords(v) * 8;
  put(0b0100, 4);
  put(bytes.length, v < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, room - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < room; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = Array.from({ length: room / 8 }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((a, b) => a * 2 + b, 0));

  // Blocks of nearly equal length, the longer ones last, then read across
  const count = BLOCKS[v - 1];
  const short = Math.floor(data.length / count);
  const longer = data.length % count;
  let from = 0;
  const blocks = Array.from({ length: count }, (_, i) => data.slice(from, (from += short + (i >= count - longer ? 1 : 0))));
  const fixes = blocks.map((b) => correction(b, ECC[v - 1]));
  const across = (rows: number[][]) => Array.from({ length: Math.max(...rows.map((r) => r.length)) }, (_, k) => rows.flatMap((r) => (k < r.length ? [r[k]] : []))).flat();
  return [...across(blocks), ...across(fixes)];
}

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
];

/** Value followed by its check bits. */
function checked(value: number, generator: number, degree: number): number {
  let rest = value;
  for (let i = 0; i < degree; i++) rest = (rest << 1) ^ ((rest >>> (degree - 1)) * generator);
  return (value << degree) | rest;
}

/** What makes a pattern hard to read: long runs, blocks, false corners, too much of one colour. */
function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  let dark = 0;
  const CORNER = ['10111010000', '00001011101'];
  for (const at of [(i: number, j: number) => m[i][j], (i: number, j: number) => m[j][i]])
    for (let i = 0; i < n; i++) {
      let line = '';
      for (let j = 0; j < n; j++) line += at(i, j) ? '1' : '0';
      for (const run of line.match(/0{5,}|1{5,}/g) ?? []) score += run.length - 2;
      for (let j = 0; j + 11 <= n; j++) if (CORNER.includes(line.slice(j, j + 11))) score += 40;
    }
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      if (m[r][c]) dark++;
      if (r + 1 < n && c + 1 < n && m[r][c] === m[r + 1][c] && m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c + 1]) score += 3;
    }
  return score + Math.floor(Math.abs((dark * 100) / n ** 2 - 50) / 5) * 10;
}

/** Rows of dark (true) and light modules, without the quiet margin; null when the text is too long. */
export function qrCode(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  const v = BLOCKS.findIndex((_, i) => bytes.length + (i + 1 < 10 ? 2 : 3) <= dataWords(i + 1)) + 1;
  if (v === 0) return null;
  const n = 17 + 4 * v;
  const m = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const set = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    m[r][c] = dark;
    fixed[r][c] = true;
  };
  const square = (r: number, c: number, radius: number, dark: (ring: number) => boolean) => {
    for (let i = -radius; i <= radius; i++) for (let j = -radius; j <= radius; j++) set(r + i, c + j, dark(Math.max(Math.abs(i), Math.abs(j))));
  };
  for (let i = 0; i < n; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [r, c] of [[3, 3], [3, n - 4], [n - 4, 3]]) square(r, c, 4, (ring) => ring !== 2 && ring !== 4);
  const k = alignments(v);
  const step = k ? Math.ceil((n - 13) / (2 * k - 2)) * 2 : 0;
  const centres = Array.from({ length: k }, (_, i) => (i === 0 ? 6 : n - 7 - (k - 1 - i) * step));
  centres.forEach((r, i) => centres.forEach((c, j) => {
    const corner = (i === 0 && (j === 0 || j === k - 1)) || (i === k - 1 && j === 0);
    if (!corner) square(r, c, 2, (ring) => ring !== 1);
  }));
  if (v >= 7) {
    const version = checked(v, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const dark = ((version >>> i) & 1) === 1;
      set(Math.floor(i / 3), n - 11 + (i % 3), dark);
      set(n - 11 + (i % 3), Math.floor(i / 3), dark);
    }
  }
  const format = (mask: number) => {
    const bits = checked((LEVEL_L << 3) | mask, 0x537, 10) ^ 0x5412;
    const dark = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i < 6; i++) set(i, 8, dark(i));
    set(7, 8, dark(6));
    set(8, 8, dark(7));
    set(8, 7, dark(8));
    for (let i = 9; i < 15; i++) set(8, 14 - i, dark(i));
    for (let i = 0; i < 8; i++) set(8, n - 1 - i, dark(i));
    for (let i = 8; i < 15; i++) set(n - 15 + i, 8, dark(i));
    set(n - 8, 8, true);
  };
  format(0);

  const words = codewords(bytes, v);
  let i = 0;
  for (let right = n - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    const up = ((right + 1) & 2) === 0;
    for (let k2 = 0; k2 < n; k2++)
      for (const c of [right, right - 1]) {
        const r = up ? n - 1 - k2 : k2;
        if (fixed[r][c] || i >= words.length * 8) continue;
        m[r][c] = ((words[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
        i++;
      }
  }
  const flip = (mask: number) => {
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (!fixed[r][c] && MASKS[mask](r, c)) m[r][c] = !m[r][c];
  };
  let best = 0;
  let least = Infinity;
  MASKS.forEach((_, mask) => {
    flip(mask);
    format(mask);
    const p = penalty(m);
    if (p < least) [best, least] = [mask, p];
    flip(mask);
  });
  flip(best);
  format(best);
  return m;
}

/** The dark modules as one SVG path, in a square of `size` + 8 units: the standard asks for a margin of 4. */
export const qrPath = (m: boolean[][]): string => m.map((row, r) => row.map((dark, c) => (dark ? `M${c + 4} ${r + 4}h1v1h-1z` : '')).join('')).join('');
