/**
 * An AbortSignal that aborts when `signal` does or after `ms`, whichever comes first.
 * Built on AbortController + setTimeout so it works everywhere (no AbortSignal.any needed) and
 * the timer is released as soon as the caller aborts.
 */
export function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const ctl = new AbortController();
  if (signal?.aborted) {
    ctl.abort(signal.reason);
    return ctl.signal;
  }
  const onCallerAbort = () => {
    clearTimeout(timer);
    ctl.abort(signal?.reason);
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onCallerAbort);
    ctl.abort(new DOMException('Timeout', 'TimeoutError'));
  }, ms);
  signal?.addEventListener('abort', onCallerAbort, { once: true });
  return ctl.signal;
}

/** Resolves when `work` ends, well or badly, and after `ms` at the latest. */
export function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const end = () => {
      clearTimeout(timer);
      resolve();
    };
    work.then(end, end);
  });
}
