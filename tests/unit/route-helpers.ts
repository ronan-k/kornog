/** Waits in real time for a condition (timers of the page are not faked). */
export async function until(ok: () => unknown, ms = 8000): Promise<void> {
  const end = performance.now() + ms;
  while (!ok()) {
    if (performance.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}
