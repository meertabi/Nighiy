/**
 * Round 33: "the book stays on the device".
 *
 * 1. prepareBookOnDevice(): the EPUB is parsed in a Web Worker (same parser as the server) and
 *    only its text is sent to /api/translate/upload-parsed, so a job starts in seconds.
 * 2. The original EPUB is kept in IndexedDB and uploaded slowly in the background to Backblaze B2
 *    through the server (one request per 8 MiB part, far below Cloud Run's 32 MiB limit).
 *    Uploads resume after a reload / app restart.
 * 3. When the translation is done, the server takes the original from B2 and builds the
 *    translated EPUB (the download link works on every device).
 */
import { getAuthToken } from './api.ts';

export interface DeviceUploadConfig {
  enabled: boolean;
  maxBytes: number;
  maxMb: number;
  partBytes: number;
  wholeMaxBytes: number;
  payloadMaxBytes: number;
}

export interface DeviceUploadProgress {
  jobId: string;
  pct: number;
  state: 'uploading' | 'retrying' | 'offline' | 'done' | 'error' | 'stopped';
  error?: string;
}

interface DeviceUploadRecord {
  jobId: string;
  file: Blob;
  fileName: string;
  size: number;
  sha256: string;
  mode?: 'whole' | 'parts';
  fileId?: string;
  sig?: string;
  partBytes?: number;
  sha1s?: (string | null)[];
  createdAt: number;
  updatedAt: number;
}

const DB_NAME = 'p2p-translate-device';
const STORE = 'uploads';
const RECORD_MAX_AGE_MS = 21 * 86400_000;
const REQUEST_TIMEOUT_MS = 4 * 60 * 1000;

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
let configCache: { at: number; value: DeviceUploadConfig | null } | null = null;

export async function getDeviceUploadConfig(): Promise<DeviceUploadConfig | null> {
  if (configCache && Date.now() - configCache.at < 5 * 60_000) return configCache.value;
  let value: DeviceUploadConfig | null = null;
  try {
    const res = await fetch('/api/translate/device-upload/config', {
      credentials: 'include',
      headers: authHeaders(),
    });
    if (res.ok) {
      const data = (await res.json()) as Partial<DeviceUploadConfig>;
      if (data.enabled && Number(data.maxBytes) > 0 && Number(data.partBytes) > 0) value = data as DeviceUploadConfig;
    }
  } catch {
    value = null;
  }
  configCache = { at: Date.now(), value };
  return value;
}

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = { 'X-Requested-With': 'XMLHttpRequest', ...(extra || {}) };
  const token = getAuthToken();
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

// ---------------------------------------------------------------------------
// Worker: parse + hash on the device
// ---------------------------------------------------------------------------
type WorkerResult =
  | { ok: true; type: 'prepare'; body: ArrayBuffer; encoding: 'gzip' | 'identity'; sha256: string; size: number; title: string; chapters: number; paragraphs: number }
  | { ok: true; type: 'hash'; sha256: string; size: number }
  | { ok: false; error: string; code?: string };

function runWorker(msg: Record<string, unknown>, timeoutMs: number): Promise<WorkerResult> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./epubDeviceWorker.ts', import.meta.url), { type: 'module' });
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Worker unavailable'));
      return;
    }
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error('Reading the book took too long.'));
    }, timeoutMs);
    worker.onmessage = (ev: MessageEvent<WorkerResult>) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(ev.data);
    };
    worker.onerror = (ev) => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(ev.message || 'Book reader failed.'));
    };
    worker.postMessage(msg);
  });
}

export class DeviceFlowError extends Error {
  /** true: the classic whole-file upload may be tried instead. */
  fallback: boolean;
  constructor(message: string, fallback: boolean) {
    super(message);
    this.fallback = fallback;
  }
}

/**
 * Parses the book on the device, sends only its text, stores the original locally and starts the
 * background upload. Returns the new job.
 */
export async function addBookFromDevice<TJob extends { id: string }>(
  file: File,
  cfg: DeviceUploadConfig,
  onStage: (stage: 'reading' | 'sending', pct: number | null) => void
): Promise<{ job: TJob; stored: boolean }> {
  onStage('reading', null);
  let prepared: WorkerResult;
  try {
    prepared = await runWorker(
      { type: 'prepare', file, fileName: file.name, maxBytes: cfg.maxBytes, payloadMaxBytes: cfg.payloadMaxBytes },
      5 * 60_000
    );
  } catch (err) {
    throw new DeviceFlowError(err instanceof Error ? err.message : 'Unable to read this EPUB.', true);
  }
  if (!prepared.ok) throw new DeviceFlowError(prepared.error, true);
  if (prepared.type !== 'prepare') throw new DeviceFlowError('Unexpected reader result.', true);

  onStage('sending', 0);
  const job = await sendParsedBook<TJob>(prepared.body, prepared.encoding, (p) => onStage('sending', p));

  const now = Date.now();
  const rec: DeviceUploadRecord = {
    jobId: job.id,
    file,
    fileName: file.name,
    size: prepared.size,
    sha256: prepared.sha256,
    createdAt: now,
    updatedAt: now,
  };
  const stored = await saveRecord(rec);
  startDeviceUpload(job.id);
  return { job, stored };
}

function sendParsedBook<TJob>(body: ArrayBuffer, encoding: string, onProgress: (pct: number) => void): Promise<TJob> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/translate/upload-parsed');
    xhr.withCredentials = true;
    xhr.timeout = 10 * 60_000;
    for (const [k, v] of Object.entries(authHeaders({ 'Content-Type': 'application/octet-stream', 'X-Payload-Encoding': encoding }))) {
      xhr.setRequestHeader(k, v);
    }
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
    };
    xhr.onload = () => {
      let data: { job?: TJob; error?: string; fallback?: boolean } | null = null;
      try {
        data = JSON.parse(xhr.responseText || 'null');
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.job) {
        resolve(data.job);
        return;
      }
      if (xhr.status === 429) {
        reject(new DeviceFlowError(data?.error || 'Too many requests. Please wait a moment and try again.', false));
        return;
      }
      // Validation problems / server errors: the classic upload may still work.
      const fallback = xhr.status >= 500 || xhr.status === 413 || Boolean(data?.fallback) || !data;
      reject(new DeviceFlowError(data?.error || `Upload failed (${xhr.status || 'network'}).`, fallback));
    };
    xhr.onerror = () => reject(new DeviceFlowError('Upload failed. Please check your internet connection and try again.', true));
    xhr.ontimeout = () => reject(new DeviceFlowError('Upload is taking too long. Please check your connection and try again.', true));
    xhr.send(body);
  });
}

/** Re-attach the book file on a device that lost it (or another device). Must be the same file. */
export async function reattachBookFile(jobId: string, file: File, expected: { sha256: string; size: number }): Promise<void> {
  if (file.size !== expected.size) throw new Error('This is not the same EPUB file.');
  const res = await runWorker({ type: 'hash', file }, 3 * 60_000);
  if (!res.ok || res.type !== 'hash') throw new Error(res.ok ? 'Unable to check the file.' : res.error);
  if (res.sha256 !== expected.sha256) throw new Error('This is not the same EPUB file.');
  const now = Date.now();
  await saveRecord({ jobId, file, fileName: file.name, size: file.size, sha256: res.sha256, createdAt: now, updatedAt: now });
  stoppedJobs.delete(jobId);
  startDeviceUpload(jobId);
}

// ---------------------------------------------------------------------------
// IndexedDB (with an in-memory fallback, e.g. private mode)
// ---------------------------------------------------------------------------
const memRecords = new Map<string, DeviceUploadRecord>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'jobId' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function idbRun<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB error'));
    } catch (err) {
      reject(err);
    }
  });
}

async function saveRecord(rec: DeviceUploadRecord): Promise<boolean> {
  rec.updatedAt = Date.now();
  memRecords.set(rec.jobId, rec);
  try {
    const db = await openDb();
    if (!db) return false;
    await idbRun('readwrite', (s) => s.put(rec));
    return true;
  } catch {
    return false;
  }
}

async function getRecord(jobId: string): Promise<DeviceUploadRecord | null> {
  const mem = memRecords.get(jobId);
  if (mem) return mem;
  try {
    const rec = (await idbRun('readonly', (s) => s.get(jobId))) as DeviceUploadRecord | undefined;
    if (rec) memRecords.set(jobId, rec);
    return rec || null;
  } catch {
    return null;
  }
}

async function deleteRecord(jobId: string): Promise<void> {
  memRecords.delete(jobId);
  try {
    await idbRun('readwrite', (s) => s.delete(jobId));
  } catch {
    // ignore
  }
}

async function allRecordKeys(): Promise<string[]> {
  try {
    const keys = (await idbRun('readonly', (s) => s.getAllKeys())) as IDBValidKey[] | undefined;
    const set = new Set<string>([...memRecords.keys(), ...((keys || []).map(String))]);
    return Array.from(set);
  } catch {
    return Array.from(memRecords.keys());
  }
}

/** True when this device still holds the original of the job (upload pending). */
export async function hasLocalBook(jobId: string): Promise<boolean> {
  return Boolean(await getRecord(jobId));
}

/** Called when a job is deleted. */
export async function forgetDeviceUpload(jobId: string): Promise<void> {
  stoppedJobs.add(jobId);
  progress.delete(jobId);
  emit();
  await deleteRecord(jobId);
}

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------
const progress = new Map<string, DeviceUploadProgress>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) {
    try {
      l();
    } catch {
      // ignore
    }
  }
}

function setProgress(p: DeviceUploadProgress): void {
  progress.set(p.jobId, p);
  emit();
}

export function getDeviceUploadProgress(jobId: string): DeviceUploadProgress | null {
  return progress.get(jobId) || null;
}

export function subscribeDeviceUploads(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

// ---------------------------------------------------------------------------
// Uploader
// ---------------------------------------------------------------------------
const running = new Map<string, Promise<void>>();
const stoppedJobs = new Set<string>();

class UploadStepError extends Error {
  code: 'gone' | 'restart' | 'mismatch' | 'retry';
  constructor(code: 'gone' | 'restart' | 'mismatch' | 'retry', message: string) {
    super(message);
    this.code = code;
  }
}

function sendRequest(
  method: string,
  url: string,
  body: Blob | string | null,
  headers: Record<string, string>,
  onUpProgress?: (loaded: number) => void
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.withCredentials = true;
    xhr.timeout = REQUEST_TIMEOUT_MS;
    for (const [k, v] of Object.entries(authHeaders(headers))) xhr.setRequestHeader(k, v);
    if (onUpProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onUpProgress(e.loaded);
      };
    }
    xhr.onload = () => {
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(xhr.responseText || '{}') as Record<string, unknown>;
      } catch {
        data = {};
      }
      const err = typeof data.error === 'string' ? data.error : `Request failed (${xhr.status})`;
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else if (xhr.status === 404 || (xhr.status === 409 && data.code === 'not_device')) reject(new UploadStepError('gone', err));
      else if (xhr.status === 400 && data.code === 'mismatch') reject(new UploadStepError('mismatch', err));
      else if (xhr.status === 400 && data.code === 'restart') reject(new UploadStepError('restart', err));
      else reject(new UploadStepError('retry', err));
    };
    xhr.onerror = () => reject(new UploadStepError('retry', 'Network error'));
    xhr.ontimeout = () => reject(new UploadStepError('retry', 'Request timed out'));
    xhr.send(body);
  });
}

async function uploadOnce(rec: DeviceUploadRecord): Promise<void> {
  const base = `/api/translate/jobs/${encodeURIComponent(rec.jobId)}/original`;
  const json = { 'Content-Type': 'application/json' };
  if (!rec.mode) {
    const begin = await sendRequest('POST', `${base}/begin`, '{}', json);
    if (begin.done) return;
    if (begin.mode === 'parts' && typeof begin.fileId === 'string' && typeof begin.sig === 'string') {
      rec.mode = 'parts';
      rec.fileId = begin.fileId;
      rec.sig = begin.sig;
      rec.partBytes = Number(begin.partBytes) || 8 * 1024 * 1024;
      rec.sha1s = new Array(Math.max(1, Math.ceil(rec.size / rec.partBytes))).fill(null);
    } else {
      rec.mode = 'whole';
    }
    await saveRecord(rec);
  }

  if (rec.mode === 'whole') {
    await sendRequest('PUT', `${base}/whole`, rec.file, { 'Content-Type': 'application/octet-stream' }, (loaded) =>
      setProgress({ jobId: rec.jobId, pct: Math.min(99, Math.round((loaded / rec.size) * 100)), state: 'uploading' })
    );
    return;
  }

  const partBytes = rec.partBytes || 8 * 1024 * 1024;
  const sha1s = rec.sha1s || [];
  for (let i = 0; i < sha1s.length; i += 1) {
    if (sha1s[i]) continue;
    if (stoppedJobs.has(rec.jobId)) throw new UploadStepError('gone', 'stopped');
    const start = i * partBytes;
    const end = Math.min(rec.size, start + partBytes);
    const doneBytes = sha1s.filter(Boolean).length * partBytes;
    const res = await sendRequest(
      'PUT',
      `${base}/part?n=${i + 1}`,
      rec.file.slice(start, end),
      { 'Content-Type': 'application/octet-stream', 'X-B2-File-Id': rec.fileId || '', 'X-Upload-Sig': rec.sig || '' },
      (loaded) =>
        setProgress({ jobId: rec.jobId, pct: Math.min(99, Math.round(((doneBytes + loaded) / rec.size) * 100)), state: 'uploading' })
    );
    if (typeof res.sha1 !== 'string') throw new UploadStepError('retry', 'Bad part response');
    sha1s[i] = res.sha1;
    rec.sha1s = sha1s;
    await saveRecord(rec);
  }
  await sendRequest('POST', `${base}/finish`, JSON.stringify({ fileId: rec.fileId, sig: rec.sig, sha1s }), json);
}

function waitMs(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function waitOnline(): Promise<void> {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) return Promise.resolve();
  return new Promise((resolve) => {
    const on = () => {
      window.removeEventListener('online', on);
      resolve();
    };
    window.addEventListener('online', on);
  });
}

async function runUpload(jobId: string): Promise<void> {
  let rec = await getRecord(jobId);
  if (!rec) return;
  let failures = 0;
  let goneCount = 0;
  setProgress({ jobId, pct: 0, state: 'uploading' });
  for (;;) {
    if (stoppedJobs.has(jobId)) return;
    try {
      await uploadOnce(rec);
      setProgress({ jobId, pct: 100, state: 'done' });
      await deleteRecord(jobId);
      // Continue a translation that paused while waiting for this upload (normally automatic).
      await sendRequest('POST', `/api/translate/jobs/${encodeURIComponent(jobId)}/original/resume`, '{}', {
        'Content-Type': 'application/json',
      }).catch(() => {});
      return;
    } catch (err) {
      const e = err instanceof UploadStepError ? err : new UploadStepError('retry', err instanceof Error ? err.message : 'Upload error');
      if (stoppedJobs.has(jobId)) return;
      if (e.code === 'mismatch') {
        setProgress({ jobId, pct: 0, state: 'error', error: 'This is not the same EPUB file.' });
        await deleteRecord(jobId);
        return;
      }
      if (e.code === 'gone') {
        // A fresh job may not be visible on every server instance yet: be patient, then stop for
        // this session (the book stays on the device; the next app start tries again).
        goneCount += 1;
        if (goneCount >= 6) {
          setProgress({ jobId, pct: 0, state: 'stopped', error: e.message });
          return;
        }
      } else {
        goneCount = 0;
      }
      if (e.code === 'restart') {
        rec = { ...rec, mode: undefined, fileId: undefined, sig: undefined, partBytes: undefined, sha1s: undefined };
        await saveRecord(rec);
        failures += 1;
      } else {
        failures += 1;
      }
      const cur = progress.get(jobId);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setProgress({ jobId, pct: cur?.pct || 0, state: 'offline' });
        await waitOnline();
        continue;
      }
      setProgress({ jobId, pct: cur?.pct || 0, state: 'retrying', error: e.message });
      await waitMs(Math.min(30_000, 2000 * 2 ** Math.min(4, failures - 1)));
    }
  }
}

/** Starts (or joins) the background upload of a job's original EPUB. One uploader per job (and per browser, via Web Locks). */
export function startDeviceUpload(jobId: string): void {
  if (running.has(jobId)) return;
  stoppedJobs.delete(jobId);
  const locks = (typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined) || null;
  const task = locks
    ? locks
        .request(`p2p-translate-upload-${jobId}`, { ifAvailable: true }, async (lock) => {
          if (!lock) return; // another tab is uploading this book
          await runUpload(jobId);
        })
        .then(() => undefined)
    : runUpload(jobId);
  const tracked = task
    .catch(() => undefined)
    .finally(() => {
      running.delete(jobId);
    });
  running.set(jobId, tracked);
}

let resumedOnce = false;

/** Resume every unfinished upload on this device (app start / Translate Studio open). */
export async function resumeAllDeviceUploads(force = false): Promise<void> {
  if (resumedOnce && !force) return;
  resumedOnce = true;
  const keys = await allRecordKeys();
  for (const jobId of keys) {
    const rec = await getRecord(jobId);
    if (!rec) continue;
    if (Date.now() - (rec.createdAt || 0) > RECORD_MAX_AGE_MS) {
      await deleteRecord(jobId);
      continue;
    }
    startDeviceUpload(jobId);
  }
}
