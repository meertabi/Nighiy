/**
 * Stop signal of the translation job that is running in the current async call chain.
 *
 * Pause / Stop must take effect right away, also while a request to an AI provider is in flight
 * (a single request can take a minute or more, plus retries). The job runner starts its work inside
 * `runWithJobSignal()`; every provider request made anywhere below it (fetch, the Gemini SDK, retry
 * waits) picks the signal up from here, so pressing Pause aborts them at once instead of waiting
 * for them to finish. Requests made outside a job (chat translation etc.) are not affected.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage<AbortSignal>();

export function runWithJobSignal<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  return store.run(signal, fn);
}

export function currentJobSignal(): AbortSignal | undefined {
  return store.getStore();
}

function abortReason(signal: AbortSignal): Error {
  const r = signal.reason;
  return r instanceof Error ? r : new Error(typeof r === 'string' && r ? r : 'JOB_PAUSED');
}

/** `signal` combined with the current job's stop signal (if any). */
export function withJobAbort(signal?: AbortSignal | null): AbortSignal | undefined {
  const job = store.getStore();
  if (!job) return signal || undefined;
  if (!signal) return job;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, job]);
  // Very old runtimes: forward the job's abort to a fresh controller.
  const ctrl = new AbortController();
  const fwd = (s: AbortSignal) => () => ctrl.abort(s.reason);
  if (signal.aborted) ctrl.abort(signal.reason);
  else if (job.aborted) ctrl.abort(job.reason);
  else {
    signal.addEventListener('abort', fwd(signal), { once: true });
    job.addEventListener('abort', fwd(job), { once: true });
  }
  return ctrl.signal;
}

/** fetch() that is also cancelled when the current job is paused or stopped. */
export const jobFetch: typeof fetch = (input, init) => {
  const signal = withJobAbort(init?.signal ?? undefined);
  return fetch(input, signal ? { ...init, signal } : init);
};

/** setTimeout-based wait that ends early (with the stop reason) when the current job stops. */
export function jobSleep(ms: number): Promise<void> {
  const job = store.getStore();
  if (!job) return new Promise((resolve) => setTimeout(resolve, ms));
  if (job.aborted) return Promise.reject(abortReason(job));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(job));
    };
    const timer = setTimeout(() => {
      job.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    job.addEventListener('abort', onAbort, { once: true });
  });
}

/** Rejects as soon as the current job stops, even if `p` (e.g. an SDK call) ignores the signal. */
export function raceJobAbort<T>(p: Promise<T>): Promise<T> {
  const job = store.getStore();
  if (!job) return p;
  if (job.aborted) {
    p.catch(() => {});
    return Promise.reject(abortReason(job));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      p.catch(() => {});
      reject(abortReason(job));
    };
    job.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        job.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        job.removeEventListener('abort', onAbort);
        reject(e);
      }
    );
  });
}
