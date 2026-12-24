/**
 * Safari on iPhone draws the keyboard's focus ring on the button a window opens on, even when a finger
 * opened it. The root says how the app is being used: the ring comes back with the first key.
 */
export function followTouch(root: HTMLElement = document.documentElement): void {
  document.addEventListener('pointerdown', (e) => root.toggleAttribute('data-touch', e.pointerType === 'touch'), { capture: true, passive: true });
  document.addEventListener('keydown', () => root.removeAttribute('data-touch'), { capture: true, passive: true });
}
