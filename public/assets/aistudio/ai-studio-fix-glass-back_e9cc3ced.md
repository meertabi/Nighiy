# P2P Chats: FIX "the whole UI suddenly looks old" (Liquid Glass turned itself off)

**For Google AI Studio.** Apply EVERYTHING in this one file. Builds on the current repo (commit `a18b49a`). Tested on top of that exact commit: `npm run lint` (tsc) passes, `npm run build` passes, production server run and checked.

## Rules
- Only this one file changes: `src/lib/perf.ts`. Do NOT change any other file, layout, feature or logic.
- Do NOT add npm packages.

## What went wrong
`src/lib/perf.ts` (added in the performance round) had a live frame-rate probe. When it saw a few slow frames it switched the phone to "potato mode" and saved that for 24 hours. Slow frames happen while the app is loading, and they also came from the Miko 3D buddy during scrolling before the last fix. Potato mode removes all glass blur and turns Liquid Glass "Auto" off, so the whole app looked like the old UI. It even beat the Liquid Glass **On** setting.

## The fix (replace the whole file)
- **Live frame-rate probe removed.** Old saved probe results are deleted at start, so every affected phone gets the glass back on the next app open.
- **Low-battery and CPU-pressure triggers removed.** Busy moments never change the look.
- **Potato mode** now applies only to really weak hardware: 2 GB RAM or less, 2 CPU cores or less, or Data Saver on.
- **Mid-range phones are not marked weak any more.** Chrome's CPU tier 2 no longer turns glass off. Only tier 1 does.
- **Liquid Glass "On" in Settings always wins.** Potato mode never strips the glass then.
- **iPhones keep the glass** (they still don't count as weak just because Safari reports 4 CPU cores).
- **Last round's smoothness fixes stay.** Buddy and landing animation still pause while scrolling (`shouldYieldToScroll`).

Checked in the test browser:

| Device | Result |
|---|---|
| 120 Hz phone with an old saved "potato" result | glass ON |
| Mid phone (CPU tier 2) | glass ON |
| CPU tier 1 phone | classic look |
| 2 GB phone | potato mode; after choosing Liquid Glass "On" → glass ON |
| iPhone | glass ON |

---

## The change: replace the ENTIRE content of `src/lib/perf.ts` with this

```ts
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
```

---

## Check after applying
1. `npm run lint` and `npm run build` pass.
2. Open the app on a normal phone: glass is back (headers, dock, sheets, login card).
3. Settings → Liquid Glass shows "Auto: on for this device."
4. Scrolling stays smooth, no page flash (last round's fixes are untouched).
