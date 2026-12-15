/**
 * Adaptive performance tier ("potato mode"), v2: stable and predictable.
 *
 *   html.perf-lite  -> potato mode: no backdrop blur, no decorative loops. Only for really
 *                      weak hardware (<= 2 GB RAM, <= 2 CPU cores, Data Saver). Never
 *                      because of a one-off slow moment.
 *   isWeakForGlass  -> Liquid Glass "Auto" stays off on weak hardware (see liquidGlass.ts).
 *
 * v2 changes (fix for "the whole UI suddenly looks old"):
 *  - The live frame-rate probe is REMOVED. It measured a few slow frames (for example while
 *    the app was loading, or during scrolling before the round-6 fixes) and then switched the
 *    device to potato mode for 24 hours, which removed all glass. Old saved probe results are
 *    deleted on start, so affected users get the glass back right away.
 *  - The low-battery trigger is removed (surprising for users).
 *  - The thermal (Compute Pressure) trigger is removed too: busy moments (loading, a call)
 *    must never change the look.
 *  - Liquid Glass set to "On" in Settings always wins: potato mode never strips the glass then.
 *  - iPhones are still not treated as weak just because Safari reports 4 CPU cores.
 *
 * Everything is device-local. Nothing is sent anywhere.
 */

type StaticClass = 'potato' | 'weak' | 'ok';

const LEGACY_PROBE_KEY = 'p2p_perf_probe_v1';
const GLASS_PREF_KEY = 'p2p_liquid_glass';
const GLASS_CHANGE_EVENT = 'p2p-liquid-glass-change';
const CHANGE_EVENT = 'p2p-perf-change';

let staticClass: StaticClass = 'ok';
let initialized = false;
let lastStateKey = '';

interface NavHints extends Navigator {
  deviceMemory?: number;
  cpuPerformance?: number;
  connection?: { saveData?: boolean };
}

export function isAppleDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/.test(ua)) return true;
  // iPadOS reports "Macintosh" but has touch.
  if (/Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1) return true;
  // Desktop Safari
  return /Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\/|Android/.test(ua);
}

function readStaticClass(): StaticClass {
  try {
    const nav = navigator as NavHints;
    const apple = isAppleDevice();
    const cpuPerf = typeof nav.cpuPerformance === 'number' ? nav.cpuPerformance : 0;
    const mem = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : 0;
    const cores = !apple && typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 0;
    const saveData = Boolean(nav.connection?.saveData);

    if (saveData) return 'potato';
    if (mem > 0 && mem <= 2) return 'potato';
    if (cores > 0 && cores <= 2) return 'potato';

    if (cpuPerf === 1) return 'weak';
    if (mem > 0 && mem <= 3) return 'weak';
    if (mem > 0 && mem <= 4 && cores > 0 && cores <= 4) return 'weak';
  } catch {
    // ignore
  }
  return 'ok';
}

function userForcedGlassOn(): boolean {
  try {
    return localStorage.getItem(GLASS_PREF_KEY) === 'on';
  } catch {
    return false;
  }
}

/** True when the UI should run in potato mode right now. */
export function isPerfLite(): boolean {
  if (userForcedGlassOn()) return false;
  return staticClass === 'potato';
}

/**
 * True on weak or potato hardware (for example 3–4 GB RAM phones a few years old). Used by heavy
 * parts like the 3D buddy to run at 30 fps without antialiasing. It never changes the look of
 * the UI (that is only isPerfLite / Liquid Glass).
 */
export function isWeakDevice(): boolean {
  return staticClass === 'potato' || staticClass === 'weak';
}

/** True when Liquid Glass "Auto" should stay off on this device. */
export function isWeakForGlass(): boolean {
  return staticClass === 'potato' || staticClass === 'weak';
}

function apply() {
  if (typeof document === 'undefined') return;
  const lite = isPerfLite();
  document.documentElement.classList.toggle('perf-lite', lite);
  const key = `${lite}|${isWeakForGlass()}`;
  if (key === lastStateKey) return;
  const first = lastStateKey === '';
  lastStateKey = key;
  if (first) return;
  try {
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
  } catch {
    // ignore
  }
}

export function onPerfChange(cb: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, cb);
  return () => window.removeEventListener(CHANGE_EVENT, cb);
}

/* ---------------- yield to scrolling ---------------- */

let lastScrollTs = 0;
function markScroll() {
  lastScrollTs = performance.now();
}

/**
 * True while the user is scrolling (and ~180 ms after) or while the theme switch animation
 * runs. Decorative animations (anime buddy, landing page mesh) skip their frames then, so
 * scrolling gets the whole frame budget = smooth 90/120 Hz scrolling.
 */
export function shouldYieldToScroll(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.classList.contains('vt-theme')) return true;
  return performance.now() - lastScrollTs < 180;
}

/** Call once at startup (main.tsx), before the first render. */
export function initPerf(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  try {
    localStorage.removeItem(LEGACY_PROBE_KEY);
  } catch {
    // ignore
  }
  staticClass = readStaticClass();
  apply();
  // Re-evaluate when the user changes the Liquid Glass setting (here or in another tab).
  window.addEventListener(GLASS_CHANGE_EVENT, apply);
  window.addEventListener('storage', (e) => {
    if (e.key === GLASS_PREF_KEY) apply();
  });
  document.addEventListener('scroll', markScroll, { capture: true, passive: true });
  window.addEventListener('wheel', markScroll, { passive: true });
}
