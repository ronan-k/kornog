/// <reference lib="webworker" />
/** Web Worker: builds the land mask from the basemap's tiles and finds the way round (see water-router.ts). */
import { createWaterService, type WaterCall, type WorkerReply } from './water-router';

const service = createWaterService(undefined, (stage) => self.postMessage({ stage } satisfies WorkerReply));

self.onmessage = async (e: MessageEvent<{ id: number; call: WaterCall }>) => {
  const { id, call } = e.data;
  let reply: WorkerReply;
  try {
    reply = { id, value: await service.handle(call) };
  } catch (err) {
    const { name, message } = err as Error;
    reply = { id, error: { name, message } };
  }
  self.postMessage(reply);
};
