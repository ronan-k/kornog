/**
 * Finds out whether the network is really gone when the chart gets no tiles. The chart alone asks
 * for no weather, so nothing else would notice; and a tile service that is down is not an outage.
 * The app's own site is asked, past every cache.
 */
import type { Connectivity } from './connectivity';

/** Once in this time at most, however many tiles fail. */
const QUIET_MS = 10_000;
/** While offline, asked again after these delays; the last one repeats. */
const AGAIN_MS = [3_000, 20_000];
const TIMEOUT_MS = 8_000;

/** The service worker leaves HEAD requests alone: this one meets the network or fails. */
export const askOwnSite = async (): Promise<void> => {
  await fetch(new URL('./manifest.webmanifest', document.baseURI), { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
};

export class Reachability {
  private quiet = false;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private connectivity: Pick<Connectivity, 'reportFailure' | 'reportSuccess'>,
    private probe: () => Promise<void> = askOwnSite
  ) {}

  /** Something did not come: is it the network? */
  suspect(): void {
    if (this.quiet || this.stopped) return;
    this.quiet = true;
    void this.ask(0);
  }

  dispose(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private async ask(turn: number): Promise<void> {
    let up = true;
    try {
      await this.probe();
    } catch {
      up = false;
    }
    if (this.stopped) return;
    if (up) this.connectivity.reportSuccess();
    else this.connectivity.reportFailure();
    const next = () => {
      if (up) this.quiet = false;
      else void this.ask(turn + 1);
    };
    this.timer = setTimeout(next, up ? QUIET_MS : AGAIN_MS[Math.min(turn, AGAIN_MS.length - 1)]);
  }
}
