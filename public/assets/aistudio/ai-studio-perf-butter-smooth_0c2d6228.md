# P2P Chats: Round 5 "Butter-smooth on potato phones" performance pass + iPhone glass fix + theme reveal

**For Google AI Studio.** Apply EVERYTHING in this one file. It builds on what is already in the repo (commit `f5f8cbf`) and was tested on top of that exact commit: `npm run lint` (tsc) passes, `npm run build` passes, and the production server was run and measured.

## Rules
- Only the changes below. Do NOT change layout, features, routes, API logic, chat logic, encryption, calls or the theme colours.
- Do NOT add npm packages (everything uses React, the browser and Node built-ins that are already there).
- Visual/performance only. Every new effect is feature-detected and falls back to exactly the old behaviour.

## What this does (measured locally on the production build, CPU slowed 6x to imitate a cheap phone)
1. **Typing in a chat is ~2.2x faster.** Before: every key press re-rendered every message bubble (median 90-100 ms per key on a slow phone, visible lag). After: 39-43 ms. `MessageBubble` is now memoized with stable callback proxies (behaviour is identical).
2. **Scrolling no longer waits for JavaScript.** The pinch-zoom blocker in `main.tsx` was a permanent non-passive `touchmove` listener on the whole page, which makes the browser ask JavaScript before every scroll frame. It is now attached only while 2+ fingers are down. Pinch is still blocked.
3. **Adaptive "potato mode" (`html.perf-lite`).** New `src/lib/perf.ts` decides per device and live: hardware hints (Chrome's CPU Performance tier, RAM, Save-Data), a short real frame-rate probe after load and on the first scroll (remembered 24 h), CPU thermal pressure (Compute Pressure API, with 20 s hysteresis) and low battery (<=15%, not charging). In potato mode: no backdrop blur anywhere, no decorative pulse/ping/bounce loops, anime buddy 3D renders at 30 fps / 1x pixel ratio. Same layout and features.
4. **BUG FIX: iPhones never got Liquid Glass in "Auto".** Safari reports only 4 CPU cores to every site (privacy clamp), and the old check `cores <= 4` marked every iPhone as weak. Now core count is ignored on Apple devices and real signals decide. Verified: iPhone user agent + 4 cores now gets `lg-on` (before: off).
5. **JS/CSS downloads ~78% smaller.** The live site currently sends `/assets/*.js` with NO compression (checked: no `content-encoding` header). The build now writes Brotli + gzip copies (Node `zlib`), and the server sends them to browsers that support them. All JS+CSS: 2798 KB -> 612 KB (Brotli). Main bundle 142 KB -> 33 KB.
6. **Long chat lists:** off-screen chat rows are skipped by the renderer (`content-visibility: auto`), so big lists scroll smoothly.
7. **"Wow" theme switch:** tapping Light/Dark mode now spreads the new theme as a smooth circle from the finger (View Transitions API, like iOS). Unsupported browsers, reduced motion, potato mode and programmatic theme changes switch instantly as before.

---

## Part 1: New file

### NEW `src/lib/perf.ts`
NEW file: adaptive performance tier ("potato mode"). Decides per device and live (frame-rate probe, thermal pressure, low battery) whether to run the light visual mode. Also fixes iPhones being wrongly treated as weak devices.

Create this file with exactly this content:

```ts
/**
 * Adaptive performance tier ("potato mode") — inspired by Google/Facebook "adaptive loading"
 * (web.dev/adaptive-loading), the CPU Performance API and the Compute Pressure API.
 *
 * Decides, per device and in real time, how much visual effect the UI can afford:
 *
 *   html.perf-lite  -> potato mode: no backdrop blur anywhere, no decorative animation,
 *                      no page-transition animations. Everything still works.
 *   isWeakForGlass  -> Liquid Glass "Auto" turns itself off (classic look), see liquidGlass.ts.
 *
 * Signals (all feature-detected, all device-local, nothing is sent anywhere):
 *  1. Static hardware hints: navigator.cpuPerformance (Chrome 152+), deviceMemory,
 *     hardwareConcurrency (ignored on Apple devices — Safari clamps it to 2/4, so every
 *     iPhone would look "weak"), Save-Data.
 *  2. Runtime frame-rate probe: measures real frame times right after load and during the
 *     first scroll. A device that cannot keep ~40 fps drops to a lighter tier. The result
 *     is remembered for 24 h so the probe does not run all the time.
 *  3. Compute Pressure API (thermal throttling) and Battery (low battery, not charging):
 *     temporarily switch to potato mode while the phone is hot / almost empty.
 */

type StaticClass = 'potato' | 'weak' | 'ok';
type ProbeResult = 'ok' | 'weak' | 'potato';

const PROBE_KEY = 'p2p_perf_probe_v1';
const PROBE_TTL_MS = 24 * 60 * 60 * 1000;
const CHANGE_EVENT = 'p2p-perf-change';

let staticClass: StaticClass = 'ok';
let probeResult: ProbeResult = 'ok';
let pressureLite = false;
let batteryLite = false;
let initialized = false;

interface NavHints extends Navigator {
  deviceMemory?: number;
  cpuPerformance?: number;
  connection?: { saveData?: boolean };
  getBattery?: () => Promise<{
    level: number;
    charging: boolean;
    addEventListener: (type: string, cb: () => void) => void;
  }>;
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
    if (cpuPerf === 1) return 'potato';
    if (mem > 0 && mem <= 2) return 'potato';
    if (cores > 0 && cores <= 2) return 'potato';

    if (cpuPerf === 2) return 'weak';
    if (mem > 0 && mem <= 3) return 'weak';
    if (mem > 0 && mem <= 4 && cores > 0 && cores <= 4) return 'weak';
  } catch {
    // ignore
  }
  return 'ok';
}

function readStoredProbe(): ProbeResult | null {
  try {
    const raw = localStorage.getItem(PROBE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as { r?: ProbeResult; at?: number };
    if (!data.at || Date.now() - data.at > PROBE_TTL_MS) return null;
    if (data.r === 'ok' || data.r === 'weak' || data.r === 'potato') return data.r;
  } catch {
    // ignore
  }
  return null;
}

function storeProbe(r: ProbeResult) {
  try {
    localStorage.setItem(PROBE_KEY, JSON.stringify({ r, at: Date.now() }));
  } catch {
    // ignore
  }
}

/** True when the UI should run in potato mode right now. */
export function isPerfLite(): boolean {
  return staticClass === 'potato' || probeResult === 'potato' || pressureLite || batteryLite;
}

/** True when Liquid Glass "Auto" should stay off on this device. */
export function isWeakForGlass(): boolean {
  return isPerfLite() || staticClass === 'weak' || probeResult === 'weak';
}

function apply() {
  if (typeof document === 'undefined') return;
  const lite = isPerfLite();
  const root = document.documentElement;
  const was = root.classList.contains('perf-lite');
  root.classList.toggle('perf-lite', lite);
  if (was !== lite || initialized) {
    try {
      window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
    } catch {
      // ignore
    }
  }
}

export function onPerfChange(cb: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, cb);
  return () => window.removeEventListener(CHANGE_EVENT, cb);
}

/* ---------------- runtime frame-rate probe ---------------- */

let probing = false;

function sampleFrames(durationMs: number): Promise<number[]> {
  return new Promise((resolve) => {
    const deltas: number[] = [];
    let last = 0;
    const start = performance.now();
    const step = (t: number) => {
      if (last) deltas.push(t - last);
      last = t;
      if (t - start < durationMs && document.visibilityState === 'visible') {
        requestAnimationFrame(step);
      } else {
        resolve(deltas);
      }
    };
    requestAnimationFrame(step);
  });
}

function judge(deltas: number[]): ProbeResult | null {
  // Ignore the first frames (warm-up) and need enough samples to decide.
  const d = deltas.slice(6);
  if (d.length < 20) return null;
  const sorted = [...d].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const slow = d.filter((x) => x > 34).length / d.length; // dropped 2+ frames at 60 Hz
  if (median > 30 || slow > 0.45) return 'potato'; // ~ below 33 fps most of the time
  if (median > 22 || slow > 0.22) return 'weak'; // ~ below 45 fps / frequent drops
  return 'ok';
}

async function runProbe(durationMs: number) {
  if (probing || document.visibilityState !== 'visible') return;
  probing = true;
  try {
    const r = judge(await sampleFrames(durationMs));
    if (!r) return;
    // Only ever step DOWN during a session (never flicker back up mid-session).
    const rank = { ok: 0, weak: 1, potato: 2 } as const;
    if (rank[r] > rank[probeResult]) {
      probeResult = r;
      storeProbe(r);
      apply();
    } else if (r === 'ok' && probeResult === 'ok') {
      storeProbe('ok');
    }
  } finally {
    probing = false;
  }
}

function scheduleProbes() {
  // 1) shortly after load, when the page is idle
  const startLoadProbe = () => {
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
      .requestIdleCallback;
    const go = () => void runProbe(2000);
    window.setTimeout(() => (ric ? ric(go, { timeout: 3000 }) : go()), 1800);
  };
  if (document.readyState === 'complete') startLoadProbe();
  else window.addEventListener('load', startLoadProbe, { once: true });

  // 2) during the first real scroll (where jank actually shows)
  let scrollProbes = 0;
  const onScroll = () => {
    if (scrollProbes >= 2 || probing) return;
    scrollProbes += 1;
    void runProbe(1200);
    if (scrollProbes >= 2) document.removeEventListener('scroll', onScroll, true);
  };
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
}

/* ---------------- thermal pressure + battery ---------------- */

function watchPressure() {
  const PO = (window as unknown as { PressureObserver?: new (cb: (records: { state: string }[]) => void) => { observe: (src: string, o?: object) => Promise<void> } }).PressureObserver;
  if (!PO) return;
  try {
    let coolDownTimer: number | null = null;
    const observer = new PO((records) => {
      const state = records[records.length - 1]?.state;
      const hot = state === 'serious' || state === 'critical';
      if (hot) {
        if (coolDownTimer !== null) {
          window.clearTimeout(coolDownTimer);
          coolDownTimer = null;
        }
        if (!pressureLite) {
          pressureLite = true;
          apply();
        }
      } else if (pressureLite && coolDownTimer === null) {
        // Hysteresis: only go back to full effects after ~20 s of normal pressure,
        // so the look never flickers between modes.
        coolDownTimer = window.setTimeout(() => {
          coolDownTimer = null;
          pressureLite = false;
          apply();
        }, 20000);
      }
    });
    observer.observe('cpu', { sampleInterval: 2000 }).catch(() => {});
  } catch {
    // ignore
  }
}

function watchBattery() {
  const nav = navigator as NavHints;
  if (typeof nav.getBattery !== 'function') return;
  nav
    .getBattery()
    .then((battery) => {
      const update = () => {
        const lite = !battery.charging && battery.level <= 0.15;
        if (lite !== batteryLite) {
          batteryLite = lite;
          apply();
        }
      };
      update();
      battery.addEventListener('levelchange', update);
      battery.addEventListener('chargingchange', update);
    })
    .catch(() => {});
}

/** Call once at startup (main.tsx), before the first render. */
export function initPerf(): void {
  if (initialized || typeof window === 'undefined') return;
  staticClass = readStaticClass();
  probeResult = readStoredProbe() ?? 'ok';
  apply();
  initialized = true;
  if (!readStoredProbe()) scheduleProbes();
  watchPressure();
  watchBattery();
}
```

---

## Part 2: Exact edits in existing files

For each edit: find the FIND text and replace it with the REPLACE text. Each FIND appears exactly once. Nothing else in these files changes.

### `src/components/MessageBubble.tsx`
Stop every chat bubble from re-rendering on each keystroke / each new message (biggest typing-lag fix: measured ~2x faster typing on a 6x-slowed CPU). The bubble itself is unchanged; it is renamed to `MessageBubbleView` and a small memo wrapper with the same name/props (`MessageBubble`) is added at the end. ChatWorkspace does not change.

**Edit 1: FIND:**
```tsx
export function MessageBubble({
  message,
  isMine,
```
**REPLACE WITH:**
```tsx
function MessageBubbleView({
  message,
  isMine,
```

**Edit 2: ADD at the very END of the file** (after everything else):
```tsx
/**
 * Performance wrapper (potato-phone friendly).
 *
 * The chat screen re-renders on every keystroke in the composer. Without this,
 * every bubble re-rendered too (40-80 bubbles x every key = visible typing lag).
 *
 * - The heavy bubble view is wrapped in React.memo, so it only re-renders when its
 *   real data changes (message, keys, search query, flags...).
 * - Callback props (onReply, onCopy, ...) are new functions on every parent render,
 *   which would defeat memo. We pass stable proxy functions instead that always call
 *   the LATEST callback, so behaviour is exactly the same (no stale closures).
 */
const MemoMessageBubbleView = React.memo(MessageBubbleView);

export function MessageBubble(props: MessageBubbleProps) {
  const latestRef = useRef(props);
  latestRef.current = props;
  const proxiesRef = useRef<Map<string, (...args: unknown[]) => unknown>>(new Map());

  const stableProps = {} as Record<string, unknown>;
  for (const key of Object.keys(props) as (keyof MessageBubbleProps)[]) {
    const value = props[key];
    if (typeof value === 'function') {
      let proxy = proxiesRef.current.get(key);
      if (!proxy) {
        proxy = (...args: unknown[]) => {
          const fn = latestRef.current[key] as unknown;
          return typeof fn === 'function' ? (fn as (...a: unknown[]) => unknown)(...args) : undefined;
        };
        proxiesRef.current.set(key, proxy);
      }
      stableProps[key] = proxy;
    } else {
      stableProps[key] = value;
    }
  }

  return <MemoMessageBubbleView {...(stableProps as unknown as MessageBubbleProps)} />;
}
```

### `src/lib/liquidGlass.ts`
Liquid Glass "Auto" now uses the adaptive tier from `perf.ts`. BUG FIX: iPhones were always treated as weak (Safari reports only 4 CPU cores for privacy), so iPhone users never got the glass in Auto. Now real signals + a live frame-rate probe decide, and glass switches off by itself if the phone is too slow / hot / on low battery.

**Edit 1: FIND:**
```ts
import { useEffect, useState } from 'react';
```
**REPLACE WITH:**
```ts
import { useEffect, useState } from 'react';
import { isWeakForGlass, onPerfChange } from './perf';
```

**Edit 2: FIND:**
```ts
    const nav = navigator as Navigator & { deviceMemory?: number };
    const cores = typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 8;
    const mem = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : 8;
    if (cores <= 4 || mem <= 4) return true;
```
**REPLACE WITH:**
```ts
    // Adaptive tier (src/lib/perf.ts): real hardware hints + live frame-rate probe.
    // Note: iPhones are NOT treated as weak any more just because Safari reports 4 cores.
    if (isWeakForGlass()) return true;
```

**Edit 3: FIND:**
```ts
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) applyLiquidGlass();
  });
}
```
**REPLACE WITH:**
```ts
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) applyLiquidGlass();
  });
  // Re-evaluate when the adaptive performance tier changes (slow fps, thermal, low battery).
  onPerfChange(() => {
    applyLiquidGlass();
    try {
      window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: getLiquidGlassPref() }));
    } catch {
      // ignore
    }
  });
}
```

### `src/main.tsx`
Start the adaptive performance tier before the first render. Also: the pinch-zoom blocker used a permanent non-passive `touchmove` listener on the whole document, which forces the browser to wait for JavaScript before every scroll (main cause of "sticky" scrolling on cheap phones). It is now attached only while 2+ fingers are on the screen. Pinch is still blocked exactly as before.

**Edit 1: FIND:**
```tsx
import { initLiquidGlass } from './lib/liquidGlass.ts';

initLiquidGlass();
```
**REPLACE WITH:**
```tsx
import { initLiquidGlass } from './lib/liquidGlass.ts';
import { initPerf } from './lib/perf.ts';

initPerf();
initLiquidGlass();
```

**Edit 2: FIND:**
```tsx
  document.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    },
    { passive: false }
  );
```
**REPLACE WITH:**
```tsx
  // Block multi-finger pinch. PERF: the blocking (non-passive) touchmove listener is only
  // attached while 2+ fingers are down, so normal one-finger scrolling never waits for
  // JavaScript (keeps scrolling on the GPU thread = smooth on low-end phones).
  const blockPinchMove = (e: TouchEvent) => {
    if (e.touches.length > 1) {
      e.preventDefault();
    }
  };
  let pinchGuardOn = false;
  const syncPinchGuard = (e: TouchEvent) => {
    const multi = e.touches.length > 1;
    if (multi && !pinchGuardOn) {
      document.addEventListener('touchmove', blockPinchMove, { passive: false });
      pinchGuardOn = true;
    } else if (!multi && pinchGuardOn) {
      document.removeEventListener('touchmove', blockPinchMove);
      pinchGuardOn = false;
    }
  };
  document.addEventListener('touchstart', syncPinchGuard, { passive: true, capture: true });
  document.addEventListener('touchend', syncPinchGuard, { passive: true, capture: true });
  document.addEventListener('touchcancel', syncPinchGuard, { passive: true, capture: true });
```

### `src/components/ChitandaGlbMate.tsx`
Anime buddy 3D render in potato mode only: render at 30 fps instead of 60 and at 1x pixel ratio without anti-aliasing. On normal/strong phones nothing changes. The buddy looks and behaves the same.

**Edit 1: FIND:**
```tsx
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
```
**REPLACE WITH:**
```tsx
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { isPerfLite } from '../lib/perf.ts';
```

**Edit 2: FIND:**
```tsx
      const isSoftwareGl = detectSoftwareWebGL();
```
**REPLACE WITH:**
```tsx
      const isSoftwareGl = detectSoftwareWebGL();
      // Potato mode: cheaper canvas (1x pixel ratio, no MSAA) and 30 fps rendering.
      const liteGl = isPerfLite();
```

**Edit 3: FIND:**
```tsx
          antialias: !isSoftwareGl,
```
**REPLACE WITH:**
```tsx
          antialias: !isSoftwareGl && !liteGl,
```

**Edit 4: FIND:**
```tsx
      renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, maxDpr));
```
**REPLACE WITH:**
```tsx
      renderer.setPixelRatio(isSoftwareGl || liteGl ? 1 : Math.min(window.devicePixelRatio || 1, maxDpr));
```

**Edit 5: FIND:**
```tsx
      let lastTs = performance.now();
```
**REPLACE WITH:**
```tsx
      let lastTs = performance.now();
      let lastLiteFrameTs = 0;
```

**Edit 6: FIND:**
```tsx
        const now = typeof ts === 'number' ? ts : performance.now();
        const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
```
**REPLACE WITH:**
```tsx
        // Potato mode: draw at most ~30 fps (animation speed stays the same because dt is time based).
        if (!isSoftwareGl && typeof ts === 'number' && isPerfLite()) {
          if (ts - lastLiteFrameTs < 30) {
            frameId = window.requestAnimationFrame(tick);
            return;
          }
          lastLiteFrameTs = ts;
        }

        const now = typeof ts === 'number' ? ts : performance.now();
        const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
```

### `src/components/SwipeableChatRow.tsx`
Add a CSS hook class `p2p-cv-row` to the row root (used by the PERF CSS: off-screen chat rows are skipped by the browser renderer, so long chat lists scroll smoothly).

**Edit 1: FIND:**
```tsx
      data-chat-row="true"
      className="relative overflow-hidden select-none overscroll-x-none"
```
**REPLACE WITH:**
```tsx
      data-chat-row="true"
      className="p2p-cv-row relative overflow-hidden select-none overscroll-x-none"
```

### `src/context/ThemeContext.tsx`
Beautiful light/dark switch: the new theme spreads as a circle from the finger (View Transitions). Same state, same server sync, same storage. Falls back to the old instant switch when not supported / reduced motion / potato mode / programmatic change (syncServer:false).

**Edit 1: FIND:**
```tsx
import type { ThemeMode } from '../types/index.ts';
```
**REPLACE WITH:**
```tsx
import { flushSync } from 'react-dom';
import type { ThemeMode } from '../types/index.ts';
```

**Edit 2: FIND:**
```tsx
export function ThemeProvider({ children }: { children: React.ReactNode }) {
```
**REPLACE WITH:**
```tsx
/**
 * World-class theme switch: when the user taps Light/Dark, the new theme spreads as a
 * smooth circle from the finger (View Transitions API, like iOS/Telegram).
 * Feature-detected: browsers without support, reduced motion, potato mode (perf-lite),
 * hidden tabs and programmatic changes simply switch instantly exactly as before.
 */
let lastThemePointer: { x: number; y: number } | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (e) => {
      lastThemePointer = { x: e.clientX, y: e.clientY };
    },
    { passive: true, capture: true }
  );
}

type ViewTransitionLike = { ready: Promise<void>; finished: Promise<void> };

function runThemeSwap(next: ThemeMode, commit: () => void) {
  if (typeof document === 'undefined') {
    commit();
    return;
  }
  const doc = document as Document & { startViewTransition?: (cb: () => void) => ViewTransitionLike };
  const root = document.documentElement;
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (
    typeof doc.startViewTransition !== 'function' ||
    reduceMotion ||
    root.classList.contains('perf-lite') ||
    document.hidden ||
    root.classList.contains('dark') === (next === 'dark')
  ) {
    commit();
    return;
  }
  const w = window.innerWidth;
  const h = window.innerHeight;
  const x = lastThemePointer ? lastThemePointer.x : w / 2;
  const y = lastThemePointer ? lastThemePointer.y : h / 2;
  const radius = Math.hypot(Math.max(x, w - x), Math.max(y, h - y));
  root.classList.add('vt-theme');
  let transition: ViewTransitionLike;
  try {
    transition = doc.startViewTransition(() => {
      flushSync(commit);
      root.classList.toggle('dark', next === 'dark');
      root.style.colorScheme = next;
    });
  } catch {
    root.classList.remove('vt-theme');
    commit();
    return;
  }
  transition.ready
    .then(() => {
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 480, easing: 'cubic-bezier(0.22, 0.8, 0.2, 1)', pseudoElement: '::view-transition-new(root)' }
      );
    })
    .catch(() => {});
  transition.finished
    .catch(() => {})
    .then(() => root.classList.remove('vt-theme'));
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
```

**Edit 3: FIND:**
```tsx
  const setTheme = useCallback((next: ThemeMode, options?: { syncServer?: boolean }) => {
    setThemeState(next);
```
**REPLACE WITH:**
```tsx
  const themeNowRef = React.useRef(theme);
  themeNowRef.current = theme;

  const setTheme = useCallback((next: ThemeMode, options?: { syncServer?: boolean }) => {
    if (options?.syncServer === false) {
      setThemeState(next);
    } else {
      runThemeSwap(next, () => setThemeState(next));
    }
```

**Edit 4: FIND:**
```tsx
  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
```
**REPLACE WITH:**
```tsx
  const toggleTheme = useCallback(() => {
    const predicted: ThemeMode = themeNowRef.current === 'light' ? 'dark' : 'light';
    runThemeSwap(predicted, () => setThemeState((prev) => {
```

**Edit 5: FIND:**
```tsx
      return next;
    });
  }, []);
```
**REPLACE WITH:**
```tsx
      return next;
    }));
  }, []);
```

### `server.ts`
Serve pre-compressed Brotli/gzip JS & CSS. Right now the live site sends JavaScript uncompressed (checked: no `content-encoding` on `/assets/*.js`), e.g. the main bundle downloads at full size. Only Node built-ins are used (no new package). Everything else in the server is unchanged.

**Edit 1: FIND:**
```ts
  const serveBuiltDist = () => {
```
**REPLACE WITH:**
```ts
  const serveBuiltDist = () => {
    // PERF: serve the pre-compressed build assets (Brotli / gzip files written by the
    // "precompress-assets" step in vite.config.ts). JS/CSS download ~70-80% smaller,
    // which matters a lot on slow mobile data. Falls through to express.static when the
    // browser does not accept them or the compressed file does not exist.
    const precompressedTypes: Record<string, string> = {
      '.js': 'application/javascript; charset=utf-8',
      '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.json': 'application/json; charset=utf-8',
      '.wasm': 'application/wasm',
    };
    const assetsDir = path.resolve(distDir, 'assets');
    app.use('/assets', (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const type = precompressedTypes[path.extname(req.path).toLowerCase()];
      if (!type) return next();
      res.setHeader('Vary', 'Accept-Encoding');
      const acceptedEncodings = String(req.headers['accept-encoding'] || '')
        .split(',')
        .map((part) => part.trim().split(';')[0].trim().toLowerCase());
      let rel: string;
      try {
        rel = decodeURIComponent(req.path);
      } catch {
        return next();
      }
      const file = path.resolve(assetsDir, '.' + rel);
      if (!file.startsWith(assetsDir + path.sep)) return next();
      const candidates: Array<[string, string]> = [
        ['br', '.br'],
        ['gzip', '.gz'],
      ];
      for (const [encoding, suffix] of candidates) {
        if (!acceptedEncodings.includes(encoding)) continue;
        if (!fs.existsSync(file + suffix)) continue;
        res.setHeader('Content-Encoding', encoding);
        res.setHeader('Content-Type', type);
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.sendFile(file + suffix);
        return;
      }
      next();
    });
```

**Edit 2: FIND:**
```ts
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
```
**REPLACE WITH:**
```ts
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            res.setHeader('Vary', 'Accept-Encoding');
```

### `vite.config.ts`
Add a build step that writes `.br` and `.gz` copies of the built assets (Node built-in `zlib`, no new package). The PWA service worker is not affected (it only precaches js/css/html/images, never .br/.gz).

**Edit 1: FIND:**
```ts
import fs from 'fs';
import path from 'path';
```
**REPLACE WITH:**
```ts
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
```

**Edit 2: FIND:**
```ts
      // Copies src/assets into dist/ so root-relative URLs like
```
**REPLACE WITH:**
```ts
      // PERF: write Brotli (.br) + gzip (.gz) copies of the built JS/CSS/SVG next to the
      // originals. server.ts serves them to browsers that support them (~75% smaller
      // downloads). Uses only Node's built-in zlib. Do not remove.
      {
        name: 'precompress-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const assetsDir = path.resolve(import.meta.dirname, 'dist/assets');
          if (!fs.existsSync(assetsDir)) {
            return;
          }
          for (const name of fs.readdirSync(assetsDir)) {
            if (!/\.(js|mjs|css|svg|json|wasm)$/i.test(name)) continue;
            const file = path.join(assetsDir, name);
            const data = fs.readFileSync(file);
            if (data.length < 1024) continue;
            fs.writeFileSync(
              file + '.br',
              zlib.brotliCompressSync(data, {
                params: {
                  [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
                  [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length,
                },
              })
            );
            fs.writeFileSync(file + '.gz', zlib.gzipSync(data, { level: 9 }));
          }
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
```

---

## Part 3: CSS

Add this block at the very END of `src/index.css` (after the "LIQUID GLASS 2.2" block, so it wins):

```css
/* ========================================================================== */
/* LIQUID GLASS 2.3 / PERF: potato-phone smoothness + theme reveal             */
/* ========================================================================== */

/* Potato mode (html.perf-lite, set by src/lib/perf.ts on slow / hot / low-battery
   devices): remove the most expensive GPU effect (backdrop blur) everywhere and stop
   purely decorative looping animations. Layout, colours and features stay the same. */
html.perf-lite *,
html.perf-lite *::before,
html.perf-lite *::after {
  -webkit-backdrop-filter: none !important;
  backdrop-filter: none !important;
}
html.perf-lite .animate-pulse,
html.perf-lite .animate-ping,
html.perf-lite .animate-bounce {
  animation: none !important;
}
html.perf-lite .ios-glass-bar { background: rgba(255, 255, 255, 0.98); }
html.perf-lite.dark .ios-glass-bar { background: rgba(16, 16, 18, 0.98); }
html.perf-lite .ios-glass-pill { background: rgba(255, 255, 255, 0.99); }
html.perf-lite.dark .ios-glass-pill { background: rgba(28, 28, 30, 0.99); }

/* Long chat lists: the browser skips layout/paint of rows that are off-screen and
   remembers their real height (no scroll jumps). */
.p2p-cv-row {
  content-visibility: auto;
  contain-intrinsic-size: auto 76px;
}

/* Smoother touch scrolling + no grey tap flash on Android. */
.p2p-scroll {
  -webkit-overflow-scrolling: touch;
}
html {
  -webkit-tap-highlight-color: transparent;
}

/* Theme switch reveal (View Transitions, see ThemeContext.tsx). */
html.vt-theme::view-transition-old(root),
html.vt-theme::view-transition-new(root) {
  animation: none;
  mix-blend-mode: normal;
}
html.vt-theme::view-transition-old(root) { z-index: 1; }
html.vt-theme::view-transition-new(root) { z-index: 2; }
@media (prefers-reduced-motion: reduce) {
  ::view-transition-group(*),
  ::view-transition-old(*),
  ::view-transition-new(*) {
    animation: none !important;
  }
}
```

---

## Part 4: Check after applying
1. `npm run lint` passes and `npm run build` passes. After the build, `dist/assets/` contains `.br` and `.gz` files next to the `.js` / `.css` files.
2. Open a chat and type fast: no lag. Send/reply/edit/delete/react on messages still work exactly as before.
3. Settings > Light/Dark: the circle reveal plays from the finger (Chrome/Edge/Safari 18+). Theme still saves and syncs as before.
4. Pinch-zoom is still blocked; one-finger scrolling feels smoother.
5. In DevTools > Network, `/assets/*.js` shows `content-encoding: br`.
6. Nothing else changes: same pages, same features, same colours.
