import { describe, expect, it } from 'vitest';
import { qrCode } from '../../src/race/qr';

/** An independent reader: format, mask, zigzag, blocks, error-correction syndromes, then the text. */
function readQr(m: boolean[][]): { text: string; version: number; mask: number } {
  const n = m.length;
  const version = (n - 17) / 4;
  const bit = (r: number, c: number) => (m[r][c] ? 1 : 0);
  // Format, first copy, most significant bit first
  const places: [number, number][] = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  const second: [number, number][] = [...Array.from({ length: 7 }, (_, i): [number, number] => [n - 1 - i, 8]), ...Array.from({ length: 8 }, (_, i): [number, number] => [8, n - 8 + i])];
  const format = (p: [number, number][]) => p.reduce((a, [r, c]) => a * 2 + bit(r, c), 0) ^ 0b101010000010010;
  expect(format(second)).toBe(format(places));
  let rest = format(places);
  for (let i = 14; i >= 10; i--) if ((rest >> i) & 1) rest ^= 0b10100110111 << (i - 10);
  expect(rest).toBe(0);
  const level = format(places) >> 13;
  const mask = (format(places) >> 10) & 7;
  expect(level).toBe(1); // L
  const centres = version === 1 ? [] : (() => {
    const k = Math.floor(version / 7) + 2;
    const step = Math.ceil((n - 13) / (2 * k - 2)) * 2;
    return [6, ...Array.from({ length: k - 1 }, (_, i) => n - 7 - (k - 2 - i) * step)];
  })();
  const isFunction = (r: number, c: number) =>
    r === 6 || c === 6 || (r < 9 && c < 9) || (r < 9 && c >= n - 8) || (r >= n - 8 && c < 9) ||
    (version >= 7 && ((r < 6 && c >= n - 11) || (c < 6 && r >= n - 11))) ||
    centres.some((a) => centres.some((b) => Math.abs(r - a) <= 2 && Math.abs(c - b) <= 2 && !((a === 6 && b === 6) || (a === 6 && b === n - 7) || (a === n - 7 && b === 6))));
  const masks = [(r: number, c: number) => (r + c) % 2, (r: number) => r % 2, (_: number, c: number) => c % 3, (r: number, c: number) => (r + c) % 3, (r: number, c: number) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2, (r: number, c: number) => ((r * c) % 2) + ((r * c) % 3), (r: number, c: number) => (((r * c) % 2) + ((r * c) % 3)) % 2, (r: number, c: number) => (((r + c) % 2) + ((r * c) % 3)) % 2];
  const bits: number[] = [];
  let up = true;
  for (let c = n - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    for (let i = 0; i < n; i++) {
      const r = up ? n - 1 - i : i;
      for (const k of [c, c - 1]) if (!isFunction(r, k)) bits.push(bit(r, k) ^ (masks[mask](r, k) === 0 ? 1 : 0));
    }
    up = !up;
  }
  const all = Array.from({ length: Math.floor(bits.length / 8) }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2));
  // Blocks and correction words of level L, from the tables of the standard
  const [blocks, ecc] = ({ 1: [1, 7], 2: [1, 10], 5: [1, 26], 7: [2, 20], 10: [4, 18], 14: [4, 30], 20: [8, 28], 25: [12, 26] } as Record<number, [number, number]>)[version];
  const short = Math.floor(all.length / blocks) - ecc;
  const long = all.length % blocks;
  const data: number[][] = Array.from({ length: blocks }, () => []);
  let i = 0;
  for (let k = 0; k <= short; k++) for (let b = 0; b < blocks; b++) if (k < short || b >= blocks - long) data[b].push(all[i++]);
  const words = data.map((d) => [...d]);
  for (let k = 0; k < ecc; k++) for (let b = 0; b < blocks; b++) words[b].push(all[i++]);
  const mul = (a: number, b: number) => {
    let x = 0;
    for (let k = 7; k >= 0; k--) x = (x << 1) ^ ((x >> 7) * 0x11d) ^ (((b >> k) & 1) * a);
    return x & 255;
  };
  for (const w of words) {
    let root = 1;
    for (let k = 0; k < ecc; k++) {
      expect(w.reduce((a, x) => mul(a, root) ^ x, 0)).toBe(0);
      root = mul(root, 2);
    }
  }
  const stream = data.flat().map((x) => x.toString(2).padStart(8, '0')).join('');
  expect(stream.slice(0, 4)).toBe('0100');
  const size = version < 10 ? 8 : 16;
  const length = parseInt(stream.slice(4, 4 + size), 2);
  const bytes = Uint8Array.from({ length }, (_, k) => parseInt(stream.slice(4 + size + k * 8, 12 + size + k * 8), 2));
  return { text: new TextDecoder().decode(bytes), version, mask };
}

describe('QR code made here', () => {
  it.each([[10, 1], [30, 2], [100, 5], [150, 7], [265, 10], [450, 14], [850, 20], [1270, 25]])('%i bytes read back from version %i', (length, version) => {
    const text = `https://example.org/#regate=${'aB3-_xYz90'.repeat(130)}`.slice(0, length);
    const r = readQr(qrCode(text)!);
    expect(r.version).toBe(version);
    expect(r.text).toBe(text);
  });
  it('accents are read back, and a text too long gives no code', () => {
    expect(readQr(qrCode('é⛵')!).text).toBe('é⛵');
    expect(qrCode('x'.repeat(1300))).toBeNull();
  });
});
