// Lets the workers that a page starts run in Node, as they are.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

/** Like the page's `new Worker(url)`. `stackSizeMb` is the engine's stack; a browser's is about 1. */
export function nodeWorker({ stackSizeMb = 1 } = {}) {
  return (url) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { url: url.href }, resourceLimits: { stackSizeMb } });
    const like = {
      onmessage: null,
      onerror: null,
      postMessage: (message, transfer) => worker.postMessage(message, transfer),
      terminate: () => { worker.terminate(); },
    };
    worker.on('message', (data) => like.onmessage?.({ data }));
    worker.on('error', (error) => like.onerror?.(error));
    return like;
  };
}

if (!isMainThread && workerData?.url) {
  globalThis.onmessage = null; // a module can assign only to a name that exists
  const waiting = [];
  let ready = false;
  globalThis.postMessage = (message, transfer) => parentPort.postMessage(message, transfer);
  parentPort.on('message', (data) => (ready ? globalThis.onmessage({ data }) : waiting.push(data)));
  await import(workerData.url);
  ready = true;
  for (const data of waiting) globalThis.onmessage({ data });
}
