#!/usr/bin/env node
// Lists the licences of every runtime dependency (transitively) and fails when one is not
// compatible with GPL-2.0 (the app's licence). Dev dependencies are not shipped, so not checked.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const COMPATIBLE = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Zlib', 'Unlicense', 'CC0-1.0', 'GPL-2.0', 'GPL-2.0-only', 'GPL-2.0-or-later', 'LGPL-2.1', 'LGPL-2.1-only', 'LGPL-2.1-or-later', 'Python-2.0', 'BlueOak-1.0.0', 'OFL-1.1']); // OFL fonts ship as separate files (mere aggregation)

/** True when an SPDX expression allows a GPL-2.0-compatible use: any OR branch, every AND part. */
export function spdxCompatible(expr) {
  const clean = expr.replace(/[()]/g, ' ').trim();
  return clean
    .split(/\s+OR\s+/i)
    .some((branch) => branch.split(/\s+AND\s+/i).every((id) => COMPATIBLE.has(id.trim())));
}

/** Licence from package.json, or sniffed from the LICENSE file when the field is empty. */
export function licenceOf(dir, pkg) {
  const field = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? (Array.isArray(pkg.licenses) ? pkg.licenses.map((l) => l.type).join(' OR ') : '');
  if (field) return field;
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f));
  if (!file) return 'UNKNOWN';
  const text = readFileSync(join(dir, file), 'utf8');
  if (/GNU GENERAL PUBLIC LICENSE\s+Version 2/i.test(text)) return 'GPL-2.0-only';
  if (/Permission is hereby granted, free of charge/i.test(text)) return 'MIT';
  if (/Permission to use, copy, modify, and\/or distribute/i.test(text)) return 'ISC';
  if (/Apache License/i.test(text)) return 'Apache-2.0';
  return 'UNKNOWN';
}

function resolvePackageDir(name, fromDir) {
  let dir = fromDir;
  for (;;) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function walk() {
  const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const seen = new Map();
  const queue = Object.keys(rootPkg.dependencies ?? {}).map((name) => [name, root]);
  while (queue.length) {
    const [name, from] = queue.shift();
    const dir = resolvePackageDir(name, from);
    if (!dir || seen.has(dir)) continue;
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    seen.set(dir, { name: pkg.name, version: pkg.version, licence: licenceOf(dir, pkg) });
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) queue.push([dep, dir]);
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const deps = walk();
  let bad = 0;
  for (const d of deps) {
    const ok = spdxCompatible(d.licence);
    if (!ok) bad++;
    console.log(`${ok ? '✓' : '✗'} ${d.name}@${d.version}  ${d.licence}`);
  }
  console.log(`\n${deps.length} dépendances d'exécution, ${bad} incompatible(s) avec la GPL-2.0.`);
  process.exit(bad ? 1 : 0);
}
