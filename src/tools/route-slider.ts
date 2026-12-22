/**
 * Range inputs inside a panel that scrolls. A thumb that starts on the slider to scroll the page
 * must not change it: during a touch the value moves only once the gesture is clearly horizontal,
 * or on a tap. Mouse, pen and keyboard are left alone.
 */
const INTENT_PX = 8;
/** Further than this up or down, and more than sideways, a slide was a scroll after all. */
const SCROLL_PX = 32;
/** Browsers may still send a late `change` after giving the gesture to the page. */
const SETTLE_MS = 400;

/** Call before adding other listeners: the ones added later only hear of deliberate changes. */
export function guardSlider(input: HTMLInputElement): void {
  input.style.touchAction = 'pan-y';
  let touch: { x: number; y: number; from: string; pending: string | null; intent: 'none' | 'slide' | 'scroll' } | null = null;
  let quiet: { until: number; value: string } | null = null;

  input.addEventListener('pointerdown', (e) => {
    quiet = null;
    touch = e.pointerType === 'touch' ? { x: e.clientX, y: e.clientY, from: input.value, pending: null, intent: 'none' } : null;
  });
  input.addEventListener('pointermove', (e) => {
    if (!touch || touch.intent === 'scroll') return;
    const dx = Math.abs(e.clientX - touch.x);
    const dy = Math.abs(e.clientY - touch.y);
    if (touch.intent === 'none') {
      if (Math.max(dx, dy) >= INTENT_PX) touch.intent = dx > dy ? 'slide' : 'scroll';
    } else if (dy >= SCROLL_PX && dy > dx) {
      // What it showed on the way is taken back, before the gesture is ignored
      input.value = touch.from;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      touch.intent = 'scroll';
    }
  });
  const end = (lifted: boolean) => {
    const t = touch;
    touch = null;
    if (!t || t.intent === 'slide') return;
    if (lifted && t.intent === 'none') {
      if (t.pending === null || t.pending === t.from) return;
      input.value = t.pending;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    input.value = t.from;
    quiet = { until: Date.now() + SETTLE_MS, value: t.from };
  };
  input.addEventListener('pointerup', () => end(true));
  input.addEventListener('pointercancel', () => end(false));

  const hold = (e: Event) => {
    if (touch && touch.intent !== 'slide') {
      touch.pending = input.value;
      input.value = touch.from;
      e.stopImmediatePropagation();
    } else if (quiet && Date.now() < quiet.until) {
      input.value = quiet.value;
      e.stopImmediatePropagation();
    }
  };
  input.addEventListener('input', hold);
  input.addEventListener('change', hold);
}
