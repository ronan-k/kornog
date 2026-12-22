/**
 * Pixel ratio of the charts. A phone screen has three pixels per point: two are enough for lines
 * and small text, and the canvases take less than half the memory.
 */
const real = () => (typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1);
const phone = typeof matchMedia === 'function' && !!matchMedia('(pointer: coarse)')?.matches;

const MAX = 2;

let own: PropertyDescriptor | undefined;
let capped = false;

/**
 * uPlot reads the ratio once, as its module starts, and takes no option for it. The cap only holds
 * if every chart of the app comes through loadUPlot(): imported elsewhere too, uPlot becomes a file
 * of its own and starts first.
 */
export function capRatio(): void {
  if (!phone || real() <= MAX) return;
  own = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
  Object.defineProperty(window, 'devicePixelRatio', { value: MAX, configurable: true, writable: true });
  capped = true;
}

export function restoreRatio(): void {
  if (!capped) return;
  if (own) Object.defineProperty(window, 'devicePixelRatio', own);
  else Reflect.deleteProperty(window, 'devicePixelRatio');
  capped = false;
}
