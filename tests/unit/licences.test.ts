import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { licenceOf, spdxCompatible } from '../../scripts/check-licenses.mjs';

describe('licence check', () => {
  it('accepts an OR expression when one branch is GPL-2.0-compatible', () => {
    expect(spdxCompatible('(MIT OR Apache-2.0)')).toBe(true);
  });
  it('rejects Apache-2.0, MPL-2.0 and GPL-3.0-only alone', () => {
    expect(spdxCompatible('Apache-2.0')).toBe(false);
    expect(spdxCompatible('MPL-2.0')).toBe(false);
    expect(spdxCompatible('GPL-3.0-only')).toBe(false);
    expect(spdxCompatible('MIT AND Apache-2.0')).toBe(false);
  });
  it('reads the licence from the LICENSE file when package.json has none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lic-'));
    writeFileSync(join(dir, 'LICENSE'), 'GNU GENERAL PUBLIC LICENSE\n  Version 2, June 1991');
    expect(licenceOf(dir, {})).toBe('GPL-2.0-only');
  });
});
