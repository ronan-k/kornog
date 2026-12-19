/// <reference lib="webworker" />
/** Web Worker: runs the isochrone search off the main thread; cancelling = terminating the worker. */
import { runIsochroneInline, type RunRequest } from './runner';

self.onmessage = (e: MessageEvent<RunRequest>) => {
  const result = runIsochroneInline(e.data, (p) => self.postMessage({ type: 'progress', progress: p }));
  self.postMessage({ type: 'done', result });
};
