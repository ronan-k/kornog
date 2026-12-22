// @vitest-environment node
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '../../src');
const HEAVY = /^(maplibre-gl$|@openmeteo\/)/;

/** Modules `file` runs at once: static imports with at least one value in them. */
function staticImports(file: string): string[] {
  const code = readFileSync(file, 'utf8');
  return [...code.matchAll(/^(?:import|export)\s+(?!type\b)(?:([^;'"]*?)\s*from\s+)?['"]([^'"]+)['"]/gm)]
    .filter(([, names]) => !names?.startsWith('{') || names.replace(/[{}]/g, '').split(',').some((n) => n.trim() && !n.trim().startsWith('type ')))
    .map((m) => m[2]);
}

/** Import chains from `entry` to a heavy library. */
function heavyChains(entry: string): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  const visit = (file: string, chain: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    const here = [...chain, relative(SRC, file)];
    for (const spec of staticImports(file)) {
      if (HEAVY.test(spec)) found.push([...here, spec].join(' > '));
      if (!spec.startsWith('.')) continue;
      const base = join(dirname(file), spec);
      const next = [`${base}.ts`, join(base, 'index.ts')].find((p) => existsSync(p) && statSync(p).isFile());
      if (next) visit(next, here);
    }
  };
  visit(join(SRC, entry), []);
  return found;
}

describe('code of the first screen', () => {
  it('leaves the map and the weather decoder to the part loaded after it', () => {
    expect(heavyChains('main.ts')).toEqual([]);
  });

  it('would see them (the check itself works)', () => {
    expect(heavyChains('map-part.ts').join('\n')).toContain('maplibre-gl');
  });
});
