import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** What scrolls sideways must also hold its absolute children, or they widen the sheet around it. */
it('every box that scrolls sideways is the reference of what is placed inside it', () => {
  const css = readdirSync('src/styles').filter((f) => f.endsWith('.css')).map((f) => readFileSync(`src/styles/${f}`, 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ names: m[1].split(',').map((s) => s.trim()), body: m[2] }));
  const placed = new Set(rules.filter((r) => /position:\s*(relative|absolute|fixed|sticky)/.test(r.body)).flatMap((r) => r.names));
  const loose = rules.filter((r) => /overflow-x:\s*(auto|scroll)/.test(r.body)).flatMap((r) => r.names).filter((n) => !placed.has(n));
  expect(loose).toEqual([]);
});
