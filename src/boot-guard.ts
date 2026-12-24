/**
 * Crash guard. When a page uses too much memory, iOS kills it and reloads it, and the reloaded page
 * is killed again: the user sees an app that reloads for ever, and no script error is ever raised.
 * The page therefore leaves a mark while it is on screen and removes it when it is left normally.
 * A fresh mark found at start means the last page died: Kornog then starts in light mode.
 */
const KEY = 'kornog.running.v1';
/** When light mode ends. */
const LIGHT_KEY = 'kornog.light-until.v2';
const CRASH_KEY = 'kornog.crashed.v1';
const BEAT_MS = 4000;
/** A mark older than this says nothing: the phone was switched off, the browser was quit. */
const FRESH_MS = 30_000;
const DAY_MS = 24 * 3_600_000;
/**
 * Light mode ends by itself: the next visit after this tries the full map again. A single mark can
 * be a false alarm (a second window, a browser quit at once), so it costs an hour of moving wind.
 * A page that dies twice in a day cannot hold the full map: it stays light for a day.
 */
const FIRST_LIGHT_MS = 3_600_000;

let light = false;

/** True when the map must use as little memory as it can. */
export function lightMode(): boolean {
  return light;
}

export interface BootReport {
  /** The previous page was killed while on screen. */
  crashed: boolean;
  light: boolean;
}

function read(storage: Storage | undefined, key: string): number {
  try {
    return Number(storage?.getItem(key)) || 0;
  } catch {
    return 0;
  }
}

function write(storage: Storage | undefined, key: string, value: number | null): void {
  try {
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, String(value));
  } catch {
    // storage refused: no guard, nothing else to do
  }
}

/** Read the last page's mark, decide on light mode, and start leaving this page's own mark. */
export function startBootGuard(storage: Storage | undefined, now: () => number = Date.now): BootReport {
  const mark = read(storage, KEY);
  const age = now() - mark;
  const crashed = mark > 0 && age >= 0 && age < FRESH_MS;
  if (crashed) {
    const last = read(storage, CRASH_KEY);
    const again = last > 0 && now() - last < DAY_MS;
    write(storage, LIGHT_KEY, now() + (again ? DAY_MS : FIRST_LIGHT_MS));
    write(storage, CRASH_KEY, now());
  }
  light = now() < read(storage, LIGHT_KEY);

  const beat = () => write(storage, KEY, document.visibilityState === 'visible' ? now() : null);
  beat();
  setInterval(beat, BEAT_MS);
  // Being killed in the background is normal on a phone: only a visible page leaves a mark
  document.addEventListener('visibilitychange', beat);
  addEventListener('pagehide', () => write(storage, KEY, null));
  addEventListener('pageshow', beat);
  return { crashed, light };
}

/** Back to the full map from the next start. */
export function leaveLightMode(storage: Storage | undefined): void {
  write(storage, LIGHT_KEY, null);
}

/** Drawing scale of the map: capped, and close to one device pixel per CSS pixel in light mode. */
export function mapPixelRatio(): number {
  return Math.min(window.devicePixelRatio || 1, lightMode() ? 1.25 : 2);
}

/**
 * Multisampling keeps four copies of the picture in memory (about 50 MB measured in Safari). A
 * phone's pixels are too small for the difference to show.
 */
export function smoothEdges(): boolean {
  return !lightMode() && !matchMedia('(pointer: coarse)').matches;
}
