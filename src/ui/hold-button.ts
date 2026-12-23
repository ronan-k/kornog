/**
 * A button that acts after a long press: for what must not start, or end, by a touch in passing.
 * The press fills the button as it goes (`--hold`, 0 to 1, drawn even with reduced motion: it is
 * information). The keyboard and switch devices, which cannot hold, press twice.
 */
import { L } from '../i18n';
import { h, icon } from './dom';

export const HOLD_MS = 1000;
/** A first key press waits this long for the second. */
const CONFIRM_MS = 6000;
/** Two presses closer than this are one that bounced. */
const BOUNCE_MS = 300;
const HINT_MS = 3000;
const TICK_MS = 50;

export interface HoldOptions {
  label: string;
  /** Shown while a key press waits for its confirmation. */
  confirm: string;
  icon?: string;
  /** Accessible name when the label is short. */
  name?: string;
  class?: string;
  testid?: string;
  holdMs?: number;
  announce: (text: string) => void;
  /** `pressMs`: when the press began. */
  onHold: (pressMs: number) => void;
}

export function createHoldButton(o: HoldOptions): HTMLButtonElement {
  const holdMs = o.holdMs ?? HOLD_MS;
  const label = h('span.hold__label', null, o.label);
  const button = h('button.hold', { type: 'button', class: o.class, 'aria-label': o.name, 'data-testid': o.testid }, o.icon ? icon(o.icon) : null, label);
  let pressMs = 0;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let armedAt = 0;
  let reset: ReturnType<typeof setTimeout> | undefined;

  const rest = () => {
    clearTimeout(reset);
    armedAt = 0;
    label.textContent = o.label;
    if (o.name) button.setAttribute('aria-label', o.name);
    button.classList.remove('is-armed');
  };
  const say = (text: string, forMs: number) => {
    label.textContent = text;
    if (o.name) button.setAttribute('aria-label', text);
    clearTimeout(reset);
    reset = setTimeout(rest, forMs);
  };
  const letGo = () => {
    clearInterval(ticker);
    ticker = undefined;
    button.style.setProperty('--hold', '0');
  };
  const fire = (at: number) => {
    letGo();
    rest();
    o.onHold(at);
  };

  button.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || ticker !== undefined) return;
    // A wet finger slides: the press goes on until it is lifted
    if (e.pointerId !== undefined) button.setPointerCapture?.(e.pointerId);
    pressMs = Date.now();
    ticker = setInterval(() => {
      const share = (Date.now() - pressMs) / holdMs;
      button.style.setProperty('--hold', String(Math.min(1, share)));
      if (share >= 1) fire(pressMs);
    }, TICK_MS);
  });
  for (const kind of ['pointerup', 'pointercancel'] as const)
    button.addEventListener(kind, () => {
      if (ticker === undefined) return;
      letGo();
      say(L('Gardez appuyé', 'Keep pressing'), HINT_MS);
      o.announce(L('Appui trop court : gardez appuyé.', 'Press too short: keep pressing.'));
    });
  button.addEventListener('contextmenu', (e) => e.preventDefault());
  // A key kept down repeats: that is one press, not two
  button.addEventListener('keydown', (e) => e.repeat && e.preventDefault());
  button.addEventListener('click', (e) => {
    if (e.detail !== 0) return;
    const now = Date.now();
    if (armedAt) {
      if (now - armedAt >= BOUNCE_MS) fire(armedAt);
      return;
    }
    say(o.confirm, CONFIRM_MS);
    armedAt = now;
    button.classList.add('is-armed');
    o.announce(o.confirm);
  });
  return button;
}
