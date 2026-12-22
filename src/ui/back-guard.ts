/**
 * Browser Back closes what is open (dialog, sheet, panel, tool) instead of leaving the app, the way
 * phone users expect. One extra history entry is enough: it is added when something opens, and when
 * Back is pressed with nothing open the press goes through to the page before.
 */
export interface Closable {
  isOpen(): boolean;
  close(): void;
}

/** Time left to press Back again and really leave. */
export const LEAVE_MS = 5000;

/**
 * Bottom layer for what a stray Back must not end (an anchor watch, a navigation): the first press
 * only warns, a second one within a few seconds goes through.
 */
export function holdWhile(active: () => boolean, warn: () => void, now: () => number = Date.now): Closable {
  let leaveUntil = -Infinity;
  return {
    isOpen: () => active() && now() >= leaveUntil,
    close: () => {
      leaveUntil = now() + LEAVE_MS;
      warn();
    }
  };
}

const MARK = 'kornogBack';
const marked = (state: unknown) => Boolean((state as Record<string, unknown> | null)?.[MARK]);

export class BackGuard {
  /** `layers`: from the top one down. `link`: address of the view on screen. */
  constructor(
    private win: Window,
    private layers: Closable[],
    private link: () => string
  ) {
    win.addEventListener('popstate', () => this.onBack());
  }

  /** To call after anything may have opened. */
  check(): void {
    if (!marked(this.win.history.state) && this.layers.some((l) => l.isOpen())) this.win.history.pushState({ [MARK]: true }, '', this.link());
  }

  /** Check by itself whenever something under `root` opens, even long after the press that asked for it. */
  watch(root: Node): void {
    new MutationObserver(() => this.check()).observe(root, { subtree: true, attributes: true, attributeFilter: ['open', 'hidden', 'data-open'] });
  }

  private onBack(): void {
    // Forward, onto the extra entry
    if (marked(this.win.history.state)) return;
    const top = this.layers.find((l) => l.isOpen());
    if (!top) return this.win.history.back();
    top.close();
    // This entry kept the link it had when the panel opened
    this.win.history.replaceState(this.win.history.state, '', this.link());
    this.check();
  }
}
