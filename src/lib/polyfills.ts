/**
 * Small polyfills for older iPhones / iPads (iOS 15 – 17.3) and older Android WebViews.
 *
 * P2P Books' e-book engine (foliate-js) uses Object.groupBy / Map.groupBy (Safari 17.4+),
 * Array.prototype.at / findLast (Safari 15.4+) and friends. Without these, EPUB files cannot
 * be imported or opened on those devices (no cover, nothing opens).
 *
 * Each polyfill is only installed when the browser does not have the feature, so modern
 * browsers are untouched. When any polyfill was needed, `window.__p2pLegacyBrowser` is set,
 * which lets P2P Books load the legacy (older-browser) build of pdf.js.
 *
 * This file must be the FIRST import in src/main.tsx.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
let legacy = false;

function define(target: any, name: string, value: unknown) {
  if (!target || typeof target[name] !== 'undefined') return;
  legacy = true;
  try {
    Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
  } catch {
    try {
      target[name] = value;
    } catch {
      // ignore
    }
  }
}

function at(this: any, n: number) {
  const len = this.length >>> 0;
  let i = Math.trunc(Number(n)) || 0;
  if (i < 0) i += len;
  return i < 0 || i >= len ? undefined : this[i];
}

if (typeof window !== 'undefined' || typeof self !== 'undefined') {
  // ---- Object.groupBy / Map.groupBy (Safari 17.4) ----
  define(Object, 'groupBy', function groupBy(items: Iterable<any>, fn: (item: any, index: number) => PropertyKey) {
    const out: Record<PropertyKey, any[]> = Object.create(null);
    let i = 0;
    for (const item of items) {
      const key = fn(item, i++);
      (out[key as any] ||= []).push(item);
    }
    return out;
  });
  define(Map, 'groupBy', function groupBy(items: Iterable<any>, fn: (item: any, index: number) => unknown) {
    const out = new Map<unknown, any[]>();
    let i = 0;
    for (const item of items) {
      const key = fn(item, i++);
      const list = out.get(key);
      if (list) list.push(item);
      else out.set(key, [item]);
    }
    return out;
  });

  // ---- .at() (Safari 15.4) ----
  define(Array.prototype, 'at', at);
  define(String.prototype, 'at', at);
  const typedProto = Object.getPrototypeOf(Int8Array.prototype);
  define(typedProto, 'at', at);

  // ---- findLast / findLastIndex (Safari 15.4) ----
  define(Array.prototype, 'findLast', function findLast(this: any[], fn: (v: any, i: number, a: any[]) => unknown, thisArg?: unknown) {
    for (let i = this.length - 1; i >= 0; i--) if (fn.call(thisArg, this[i], i, this)) return this[i];
    return undefined;
  });
  define(Array.prototype, 'findLastIndex', function findLastIndex(this: any[], fn: (v: any, i: number, a: any[]) => unknown, thisArg?: unknown) {
    for (let i = this.length - 1; i >= 0; i--) if (fn.call(thisArg, this[i], i, this)) return i;
    return -1;
  });

  // ---- toSorted / toReversed (Safari 16) ----
  define(Array.prototype, 'toSorted', function toSorted(this: any[], cmp?: (a: any, b: any) => number) {
    return Array.prototype.slice.call(this).sort(cmp);
  });
  define(Array.prototype, 'toReversed', function toReversed(this: any[]) {
    return Array.prototype.slice.call(this).reverse();
  });

  // ---- Object.hasOwn (Safari 15.4) ----
  define(Object, 'hasOwn', function hasOwn(obj: object, key: PropertyKey) {
    return Object.prototype.hasOwnProperty.call(Object(obj), key);
  });

  // ---- Promise.withResolvers (Safari 17.4) ----
  define(Promise, 'withResolvers', function withResolvers<T>() {
    let resolve!: (v: T | PromiseLike<T>) => void;
    let reject!: (e?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  });

  // ---- crypto.randomUUID (Safari 15.4) ----
  try {
    const c: any = (globalThis as any).crypto;
    if (c && typeof c.getRandomValues === 'function' && typeof c.randomUUID !== 'function') {
      define(c, 'randomUUID', function randomUUID() {
        const b = c.getRandomValues(new Uint8Array(16));
        b[6] = (b[6] & 0x0f) | 0x40;
        b[8] = (b[8] & 0x3f) | 0x80;
        const h = Array.from(b, (x: number) => x.toString(16).padStart(2, '0')).join('');
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      });
    }
  } catch {
    // ignore
  }

  // pdf.js' modern build also needs these (Safari 17.4+ / 18); flag older engines.
  if (typeof (Array.prototype as any).toSpliced !== 'function' || typeof (globalThis as any).structuredClone !== 'function') {
    legacy = true;
  }

  try {
    (globalThis as any).__p2pLegacyBrowser = legacy;
  } catch {
    // ignore
  }
}

export const isLegacyBrowser = (): boolean => Boolean((globalThis as any).__p2pLegacyBrowser);
