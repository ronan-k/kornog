// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '../../src');
/** Proper names, the same in both languages: taken out of a text before it is judged. Add to it names only. */
const NAMES = /Français|Météo-France|Vélodrome|Finistère|Golfe Normand-Breton|Le Havre|Le Conquet|Les Sables-d’Olonne|La Rochelle|Raz de Sein|Île-d’Aix|Noto Sans|Références altimétriques maritimes|Atlas de courants de marée 2D/g;
/** Files that hold names of places and of sources, and nothing else. */
const NAMES_ONLY = new Set(['data/tide-ports.ts', 'data/stream-atlas.ts', 'data/tide-gates.ts', 'data/harbours.ts']);
/** The distress call, shown in both languages at once whatever the one of the interface. */
const BOTH_AT_ONCE = new Set(['tools/mob-words.ts']);
const FRENCH = /[àâéèêëîïôùûçœÀÉÈÊÎÔÇŒ]|(?:^|[\s’'(«])(?:le|la|les|des|du|une?|et|ou|vers|dans|sur|pour|vent|vous|votre|pas|heures?|jours?|nuit|mer|rafales?|carte|aucun|sans|avec|est|sont|plus|moins)(?=[\s,.:;!?)»’]|$)/i;

/** French texts of a file that are not the first text of an L(…, …). */
function untranslated(file: string): string[] {
  const code = readFileSync(file, 'utf8');
  const out: string[] = [];
  const visit = (node: any): void => { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node.type !== 'string' || node.type === 'ImportDeclaration' || node.type.startsWith('TS') && !/^TS(As|Satisfies|NonNull)/.test(node.type)) return;
    // The English side can hold another call to L, never French
    if (node.type === 'CallExpression' && node.callee.name === 'L') return visit(node.arguments[1]);
    const text = node.type === 'Literal' ? node.value : node.type === 'TemplateElement' ? node.value.cooked : null;
    if (typeof text === 'string' && FRENCH.test(text.replace(NAMES, ''))) out.push(`${code.slice(0, node.start).split('\n').length}: ${text.trim().slice(0, 80)}`);
    for (const key of Object.keys(node)) if (typeof node[key] === 'object') visit(node[key]);
  };
  visit(parseSync(file, code).program);
  return out;
}

const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && f !== 'i18n.ts' && !NAMES_ONLY.has(f) && !BOTH_AT_ONCE.has(f)).sort();

describe('every text of the interface exists in both languages', () => {
  it.each(files)('%s', (f) => {
    expect(untranslated(join(SRC, f))).toEqual([]);
  });
});
