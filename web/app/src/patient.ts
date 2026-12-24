// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

// For whatever needs the network: a line that breaks for a moment ends nothing. tools/prover-wasm/page-worker.mjs does
// the same for the prover's pieces, which are many.

/** How long to wait before each new try, in milliseconds. After about half a minute it's the reader's turn. */
const WAITS = [1000, 2000, 4000, 8000, 15000];

export interface Patience {
  signal?: AbortSignal;
  /** Says when the line is cut, and when it's back. */
  onLost?: (lost: boolean) => void;
}

/** Until the time is over, or the browser says that it's online again, or nobody waits any more. */
function pause(time: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const end = () => {
      clearTimeout(timer);
      removeEventListener('online', end);
      signal?.removeEventListener('abort', end);
      resolve();
    };
    const timer = setTimeout(end, time);
    addEventListener('online', end);
    signal?.addEventListener('abort', end);
  });
}

/**
 * Does a job, and does it again if the network broke it, which browsers say with a TypeError. Any other error is final.
 * `job` gets the number of the try. Where the browser knows from the start that it's offline, one try is enough.
 */
export async function patiently<T>(job: (tried: number) => Promise<T>, { signal, onLost }: Patience = {}): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      const it = await job(n);
      if (n) onLost?.(false);
      return it;
    } catch (error) {
      if (!(error instanceof TypeError) || signal?.aborted || n === WAITS.length || (!n && !navigator.onLine)) throw error;
      onLost?.(true);
      await pause(WAITS[n], signal);
      if (signal?.aborted) throw error;
    }
  }
}

/** A site that is overloaded, or restarts, is worth another try too. */
export const unwell = (status: number, message: string) => (status >= 500 || [408, 425, 429].includes(status) ? new TypeError(message) : new Error(message));

/** The same work, but whoever cancels needn't wait for it: then this throws at once. */
export const unlessCanceled = <T>(signal: AbortSignal, work: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
  const end = () => reject(signal.reason);
  if (signal.aborted) end();
  signal.addEventListener('abort', end, { once: true });
  work.then(resolve, reject).finally(() => signal.removeEventListener('abort', end));
});
