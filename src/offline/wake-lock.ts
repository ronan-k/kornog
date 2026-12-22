/**
 * Keeps the screen on while a region downloads. The browser drops the lock when the page is hidden,
 * so it is asked again on return. A refusal is ignored: the lock is a comfort, resuming is the
 * guarantee.
 */

/** The part of `navigator.wakeLock` used here. */
export interface WakeLockApi {
  request(type: 'screen'): Promise<{ release(): Promise<void> }>;
}

/** The part of `document` that tells whether the page is on screen. */
export interface VisibilitySource {
  readonly visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export class ScreenWakeLock {
  private sentinel: { release(): Promise<void> } | null = null;
  private wanted = false;
  private requesting = false;
  private onChange = () => {
    if (this.visibility.visibilityState === 'visible') void this.request();
    else void this.drop();
  };

  constructor(
    private api: WakeLockApi | undefined,
    private visibility: VisibilitySource
  ) {}

  async acquire(): Promise<void> {
    if (!this.wanted) this.visibility.addEventListener('visibilitychange', this.onChange);
    this.wanted = true;
    await this.request();
  }

  async release(): Promise<void> {
    this.wanted = false;
    this.visibility.removeEventListener('visibilitychange', this.onChange);
    await this.drop();
  }

  private async request(): Promise<void> {
    if (!this.api || !this.wanted || this.sentinel || this.requesting) return;
    this.requesting = true;
    try {
      this.sentinel = await this.api.request('screen');
    } catch {
      // Refused: battery saver, hidden page
    } finally {
      this.requesting = false;
    }
    // Released while the request was pending
    if (!this.wanted) await this.drop();
  }

  private async drop(): Promise<void> {
    const sentinel = this.sentinel;
    this.sentinel = null;
    try {
      await sentinel?.release();
    } catch {
      // Already released by the browser
    }
  }
}
