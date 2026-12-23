import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Kornog offers no man-overboard tool: the owner of the app does not take that responsibility.
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(join(dir, f.name)) : [join(dir, f.name)]));

it('offers no man-overboard tool, in any screen, style or text', () => {
  const found = [...files('src'), 'README.md', 'index.html'].filter((f) => /\.(ts|css|md|html)$/.test(f)).filter((f) => /man[ -]overboard|homme à la mer|\bmob-(?:button|btn|bar|fill)|appel de détresse|distress call/i.test(readFileSync(f, 'utf8')));
  expect(found).toEqual([]);
});
