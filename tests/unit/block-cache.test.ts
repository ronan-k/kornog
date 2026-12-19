import { describe, expect, it } from 'vitest';
import { BLOCK_BYTES, omBlockCache } from '../../src/layers/block-cache';

describe('omBlockCache', () => {
  it('is one shared cache cut at the chosen block size', () => {
    const a = omBlockCache();
    expect(a.blockSize()).toBe(BLOCK_BYTES);
    expect(omBlockCache()).toBe(a);
  });

  it('reads files in blocks bigger than the library default of 64 KB', () => {
    expect(BLOCK_BYTES).toBeGreaterThan(64 * 1024);
  });
});
