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
