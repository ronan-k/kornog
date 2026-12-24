/**
 * When the next picture of moving particles is drawn. Each one redraws the whole map, sixty times a
 * second for as long as the app is open, which is what empties a phone's battery at sea.
 *
 * - Slow particles (wind, waves, current) move by less than two pixels between two pictures at half
 *   that pace: they get thirty a second. The map keeps every frame while it moves or fades.
 * - Under a sheet at full height or the cockpit nobody sees them: nothing is drawn until
 *   the map is in sight again.
 */

/** Asked this long after a frame began, the next picture falls on the second refresh of a 60 Hz screen, the fourth at 120 Hz. */
const SLOW_MS = 26;
/** How often the page is asked whether the map is covered. */
const LOOK_MS = 500;
/** Covered, a cover that goes away without a touch is noticed after this at most. */
const PARKED_LOOK_MS = 1000;
/** What a user does to uncover the map, and the end of the movement of a sheet. */
const WAKE = ['pointerdown', 'pointermove', 'pointerup', 'click', 'keydown', 'transitionend', 'resize'] as const;
const LISTEN = { capture: true, passive: true } as const;

/** One does not see through it. */
const isOpaque = (el: Element) => {
  const { backgroundColor } = getComputedStyle(el);
  return backgroundColor !== '' && backgroundColor !== 'transparent' && !backgroundColor.startsWith('rgba') && !backgroundColor.includes('/');
};

/** Something opaque lies over `host` at this point. Around a window the browser finds the window itself, hence its box. */
function hiddenAt(host: Element, x: number, y: number): boolean {
  for (const el of document.elementsFromPoint(x, y)) {
    if (el.contains(host) || host.contains(el)) return false;
    const box = el.getBoundingClientRect();
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom && isOpaque(el)) return true;
  }
  return false;
}

/** Whether nothing of `host` can be seen but slivers at its edges. When the browser cannot tell, it is in sight. */
export function mapCovered(host: Element): boolean {
  if (typeof document.elementsFromPoint !== 'function') return false;
  const box = host.getBoundingClientRect();
  return [0.1, 0.3, 0.5, 0.7, 0.9].every((y) => [0.1, 0.5, 0.9].every((x) => hiddenAt(host, box.left + box.width * x, box.top + box.height * y)));
}

export class ParticlePace {
  /** The particles move slowly enough for thirty pictures a second. */
  slow = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private parked = false;
  private lookedAt = -Infinity;

  constructor(private repaint: () => void, private covered: () => boolean) {}

  /** A picture was drawn in the frame that began at `frame` (ms): plan the next one. */
  next(frame: number): void {
    if (this.timer !== undefined || this.parked) return;
    const now = performance.now();
    if (now - this.lookedAt >= LOOK_MS) {
      this.lookedAt = now;
      if (this.covered()) return this.park();
    }
    const wait = this.slow ? SLOW_MS - (now - frame) : 0;
    if (wait <= 0) return this.repaint();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.repaint();
    }, wait);
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.unpark();
  }

  private park() {
    this.parked = true;
    for (const event of WAKE) window.addEventListener(event, this.onWake, LISTEN);
    document.addEventListener('visibilitychange', this.onWake);
    this.timer = setTimeout(this.look, PARKED_LOOK_MS);
  }

  private unpark() {
    if (!this.parked) return;
    this.parked = false;
    for (const event of WAKE) window.removeEventListener(event, this.onWake, LISTEN);
    document.removeEventListener('visibilitychange', this.onWake);
  }

  /** After the page has answered the event; one look for a burst of them. */
  private onWake = () => {
    clearTimeout(this.timer);
    this.timer = setTimeout(this.look, 0);
  };

  private look = () => {
    this.timer = undefined;
    // Its return is one of the things that wake
    if (document.hidden) return;
    this.lookedAt = performance.now();
    if (this.covered()) {
      this.timer = setTimeout(this.look, PARKED_LOOK_MS);
      return;
    }
    this.unpark();
    this.repaint();
  };
}
