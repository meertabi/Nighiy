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
  staticClass = readStaticClass();
  probeResult = readStoredProbe() ?? 'ok';
  apply();
  initialized = true;
  if (!readStoredProbe()) scheduleProbes();
  watchPressure();
  watchBattery();
  document.addEventListener('scroll', markScroll, { capture: true, passive: true });
  window.addEventListener('wheel', markScroll, { passive: true });
}
