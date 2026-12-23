/** Controls made for a wet thumb on a moving deck: big steppers, buttons to hold, plain readouts. */
import { L, LOCALE } from '../i18n';
import { h } from '../ui/dom';
import { KM_PER_NM } from '../tools/geo';
import { norm360 } from './plane';

const formats = new Map<number, Intl.NumberFormat>();
/** Number with a fixed count of decimals. */
export function num(v: number, decimals = 0): string {
  let f = formats.get(decimals);
  if (!f) formats.set(decimals, (f = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })));
  // No « -0 »
  return f.format(Math.abs(v) < 0.5 / 10 ** decimals ? 0 : v);
}

/** « 054° » */
export const deg3 = (v: number): string => `${String(Math.round(norm360(v)) % 360).padStart(3, '0')}°`;

/** Metres up to half a mile, then nautical miles. */
export function distance(m: number): { value: string; unit: string } {
  const nm = m / 1000 / KM_PER_NM;
  return Math.abs(nm) < 0.5 ? { value: num(m), unit: 'm' } : { value: num(nm, Math.abs(nm) < 10 ? 2 : 1), unit: 'NM' };
}
export const distanceText = (m: number): string => (Number.isFinite(m) ? `${distance(m).value} ${distance(m).unit}` : '—');

/** « 0:34 », « 12:05 » from seconds. */
export function duration(s: number): string {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

/** « 1 minute », « 5 minutes », for what is said aloud. */
export const minutesInWords = (n: number): string => L(`${n} minute${n > 1 ? 's' : ''}`, `${n} minute${n === 1 ? '' : 's'}`);

const timeFmt = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
export const clockTime = (ms: number): string => timeFmt.format(ms);

/** « 14:30 » today, « mer. 11:00 » another day. */
export function dayTime(ms: number, now = Date.now()): string {
  const day = new Date(ms).toDateString() === new Date(now).toDateString() ? '' : `${new Date(ms).toLocaleDateString(LOCALE, { weekday: 'short' })} `;
  return `${day}${clockTime(ms)}`;
}

const dayFmt = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short' });
/** « à 14:05, il y a 25 min », with the date when it is not from today. */
export function since(ms: number, now: number): string {
  const min = Math.max(0, Math.floor((now - ms) / 60_000));
  const days = Math.floor(min / 1440);
  const age = min < 1 ? L('à l’instant', 'just now') : min < 60 ? L(`il y a ${min} min`, `${min} min ago`) : min < 1440 ? L(`il y a ${Math.floor(min / 60)} h`, `${Math.floor(min / 60)} h ago`) : L(`il y a ${days} jour${days > 1 ? 's' : ''}`, `${days} day${days > 1 ? 's' : ''} ago`);
  const today = new Date(ms).toDateString() === new Date(now).toDateString();
  return L(`${today ? '' : `le ${dayFmt.format(ms)} `}à ${clockTime(ms)}, ${age}`, `${today ? '' : `on ${dayFmt.format(ms)} `}at ${clockTime(ms)}, ${age}`);
}

export type Tone = 'plain' | 'good' | 'warn' | 'bad';

export interface Readout {
  el: HTMLElement;
  /** Changes only what differs: called several times a second. */
  set(value: string, unit?: string, sub?: string, tone?: Tone): void;
}

const put = (el: HTMLElement, text: string) => {
  if (el.textContent !== text) el.textContent = text;
};

/** Label, big value with its unit, and a line below for the target or the uncertainty. */
export function readout(label: string, testId: string, cls = ''): Readout {
  const value = h('span.race-num__value', { 'data-testid': testId }, '—');
  const unit = h('span.race-num__unit');
  const sub = h('span.race-num__sub');
  const el = h('div.race-num', { class: cls }, h('span.race-num__label', null, label), h('span.race-num__line', null, value, unit), sub);
  return {
    el,
    set(v, u = '', s = '', tone = 'plain') {
      put(value, v);
      put(unit, u);
      put(sub, s);
      if (el.dataset.tone !== tone) el.dataset.tone = tone;
    }
  };
}

export interface StepperOptions {
  label: string;
  get: () => number | null;
  set: (v: number) => void;
  format: (v: number) => string;
  step: number;
  /** A second pair of buttons for big moves. */
  bigStep?: number;
  min?: number;
  max?: number;
  /** Bearings go round through north. */
  wrap?: boolean;
  /** Where the first press starts when there is no value yet. */
  initial?: () => number;
  testId?: string;
}

/** A step with just the decimals it needs: « 1 », « 0,1 », « 0,05 ». */
const stepText = (v: number): string => num(v, Number.isInteger(v) ? 0 : Number.isInteger(Math.round(v * 1000) / 100) ? 1 : 2);

/** Minus and plus around a value. Holding repeats, faster and faster: no keyboard at sea. */
export function stepper(o: StepperOptions): { el: HTMLElement; refresh: () => void } {
  const out = h('output.race-step__value', { 'data-testid': o.testId, 'aria-live': 'off' });
  const refresh = () => {
    const v = o.get();
    put(out, v === null ? '—' : o.format(v));
  };
  const move = (by: number) => {
    const v = o.get() ?? o.initial?.() ?? o.min ?? 0;
    const next = Math.round((v + by) / o.step) * o.step;
    o.set(o.wrap ? norm360(next) : Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, next)));
    refresh();
  };
  const button = (by: number, text: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let repeated = false;
    const stop = () => clearTimeout(timer);
    const again = (wait: number) => {
      timer = setTimeout(() => {
        // Taken off the screen while held: its release will never be heard
        if (!b.isConnected) return;
        repeated = true;
        move(by);
        again(Math.max(50, wait * 0.8));
      }, wait);
    };
    const b = h(
      'button.race-step__btn',
      {
        type: 'button',
        'aria-label': L(`${o.label} : ${by > 0 ? 'plus' : 'moins'} ${stepText(Math.abs(by))}`, `${o.label}: ${by > 0 ? 'up' : 'down'} ${stepText(Math.abs(by))}`),
        onpointerdown: () => {
          repeated = false;
          again(450);
        },
        onpointerup: stop,
        onpointerleave: stop,
        onpointercancel: stop,
        oncontextmenu: (e: Event) => e.preventDefault(),
        onclick: () => {
          stop();
          if (!repeated) move(by);
          repeated = false;
        }
      },
      text
    );
    return b;
  };
  const big = o.bigStep;
  const el = h(
    'div.race-step',
    { role: 'group', 'aria-label': o.label },
    h('span.race-step__label', null, o.label),
    h('div.race-step__row', null, big ? button(-big, `−${stepText(big)}`) : null, button(-o.step, big ? `−${stepText(o.step)}` : '−'), out, button(o.step, big ? `+${stepText(o.step)}` : '+'), big ? button(big, `+${stepText(big)}`) : null)
  );
  refresh();
  return { el, refresh };
}

const HOLD_MS = 700;

/** A button that acts after being held, so spray or a slipping finger cannot stop a race. Keyboards press once. */
export function holdButton(label: string, run: () => void, testId?: string): HTMLButtonElement {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    b.classList.remove('is-holding');
  };
  const b = h(
    'button.race-btn.race-btn--hold',
    {
      type: 'button',
      'data-testid': testId,
      'aria-description': L('Maintenir appuyé', 'Press and hold'),
      onpointerdown: () => {
        b.classList.add('is-holding');
        timer = setTimeout(() => {
          stop();
          run();
        }, HOLD_MS);
      },
      onpointerup: stop,
      onpointerleave: stop,
      onpointercancel: stop,
      oncontextmenu: (e: Event) => e.preventDefault(),
      // Keyboard and assistive technology: a click with no pointer behind it
      onclick: (e: MouseEvent) => {
        if (e.detail === 0) run();
      }
    },
    h('span.race-btn__text', null, label),
    h('span.race-btn__hint', { 'aria-hidden': 'true' }, L('maintenir', 'hold'))
  );
  return b;
}

export const button = (label: string, run: () => void, o: { cls?: string; testId?: string; pressed?: boolean; aria?: string } = {}): HTMLButtonElement =>
  h('button.race-btn', { type: 'button', class: o.cls, 'data-testid': o.testId, 'aria-pressed': o.pressed === undefined ? undefined : String(o.pressed), 'aria-label': o.aria, onclick: run }, label);

/** One choice among a few, all visible. */
export function choice<T extends string>(label: string, options: [T, string][], get: () => T | null, set: (v: T) => void): { el: HTMLElement; refresh: () => void } {
  const buttons = options.map(([v, text]) => h('button.race-choice__btn', { type: 'button', role: 'radio', dataset: { value: v }, onclick: () => (set(v), refresh()) }, text));
  const refresh = () => {
    const now = get();
    buttons.forEach((b, i) => b.setAttribute('aria-checked', String(options[i][0] === now)));
  };
  refresh();
  return { el: h('div.race-choice', { role: 'radiogroup', 'aria-label': label }, buttons), refresh };
}

/** A titled block of settings or results. */
export const block = (title: string, ...children: (Node | null)[]): HTMLElement => h('section.race-block', null, h('h3.race-block__title', null, title), children);

export const note = (text: string): HTMLElement => h('p.race-note', null, text);

export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, ...children: (SVGElement | string)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}
