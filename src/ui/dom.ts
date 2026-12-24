/** Tiny DOM helpers: `h('button.btn', { onclick }, 'Texte')`. */
type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown> & { class?: string; style?: Partial<CSSStyleDeclaration> | string; dataset?: Record<string, string> };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K | `${K}.${string}` | `${K}#${string}`, attrs: Attrs | null = null, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const [base, ...classes] = tag.split('.');
  const [name, id] = base.split('#');
  const el = document.createElement(name as K);
  if (id) el.id = id;
  if (classes.length) el.className = classes.join(' ');
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = [el.className, v as string].filter(Boolean).join(' ');
      else if (k === 'style') {
        if (typeof v === 'string') el.setAttribute('style', v);
        else Object.assign(el.style, v);
      } else if (k === 'dataset') Object.assign(el.dataset, v as Record<string, string>);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
      else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

export function append(el: Element, children: (Child | Child[])[]): void {
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
}

export function clear(el: Element): void {
  while (el.firstChild) el.firstChild.remove();
}

/** SVG icon from a path list (24×24 viewBox, stroke icons). */
export function icon(paths: string, label?: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', label ? 'false' : 'true');
  if (label) svg.setAttribute('aria-label', label);
  svg.innerHTML = paths;
  return svg;
}

let idSeq = 0;
export function uid(prefix = 'z'): string {
  return `${prefix}-${++idSeq}`;
}

export interface Debounced<A extends unknown[]> {
  (...args: A): void;
  /** Run the pending call now, if any. */
  flush(): void;
  /** Drop the pending call. */
  cancel(): void;
}

/** Trailing debounce: runs `fn` with the last arguments once calls stop for `ms`. */
export function debounced<A extends unknown[]>(fn: (...args: A) => void, ms: number): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: A | null = null;
  const run = () => {
    timer = undefined;
    const args = pending;
    pending = null;
    if (args) fn(...args);
  };
  const d = ((...args: A) => {
    pending = args;
    clearTimeout(timer);
    timer = setTimeout(run, ms);
  }) as Debounced<A>;
  d.flush = () => {
    clearTimeout(timer);
    run();
  };
  d.cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    pending = null;
  };
  return d;
}

/** Values already read, for the attributes the root had then: theme, night mode, anything set on it. */
const tokens = new Map<string, string>();
let tokensFor = '';
// A few tokens differ on narrow screens
if (typeof addEventListener === 'function') addEventListener('resize', () => tokens.clear());

/**
 * A design token's current value (CSS custom property on :root), for map paint and charts. Reading it
 * makes the browser work out the styles of the whole page, so each value is read once per look.
 */
export function token(name: string, fallbackVar?: string): string {
  const root = document.documentElement;
  let look = '';
  for (const a of root.attributes) look += `${a.name}=${a.value};`;
  if (look !== tokensFor) {
    tokens.clear();
    tokensFor = look;
  }
  let value = tokens.get(name);
  if (value === undefined) {
    value = getComputedStyle(root).getPropertyValue(name).trim();
    // Nothing: the style sheet may still be on its way
    if (value) tokens.set(name, value);
  }
  return value || (fallbackVar ? token(fallbackVar) : '');
}
