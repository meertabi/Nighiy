import React, { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../lib/api.ts';
import { playBuddyVoice, stopBuddyVoice, VOICE_TAP_KEY } from '../lib/buddyVoice.ts';
import { shouldYieldToScroll } from '../lib/perf.ts';
import {
  DEFAULT_BUDDY_MODEL_URL,
  syncBuddyModelsNow,
  useSelectedBuddyEmoteSettings,
  useSelectedBuddyVoices,
  useSelectedBuddyModelScale,
  useSelectedBuddyModelUrl,
  useUnlockedBuddyModels,
} from '../lib/buddyModels.ts';
import type { MateEmoteMeta } from '../lib/mate/mateClips.ts';
import type { MateRoleInfo } from './MateBuddy3D.tsx';
import BuddyEmoteWheel, { type EmoteWheelHandle } from './BuddyEmoteWheel.tsx';
import { useCalls } from '../context/CallContext.tsx';
import {
  incrementBuddyPetCount,
  saveBuddyPositionRatio,
  useBuddyPrefs,
  type BuddyAnimationFrequency,
} from '../lib/p2pBuddyPrefs.ts';
import {
  DEFAULT_BUDDY_POSE,
  subscribeBuddyEmotion,
  type BadgeMode,
  type BuddyEmotion,
  type BuddyMateHandle,
  type BuddyPose,
  type FaceExpression,
} from '../types/buddy.ts';

const LazyChitandaGlbMate = lazy(() => import('./ChitandaGlbMate.tsx'));
// Desktop-mate engine: one shared animation library drives every VRM / humanoid GLB model.
const LazyMateBuddy3D = lazy(() => import('./MateBuddy3D.tsx'));

class GlbErrorBoundary extends Component<
  { onError: () => void; children: React.ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

type BehaviorState =
  | 'idle'
  | 'walk'
  | 'run'
  | 'approachComposer'
  | 'climb'
  | 'ledgeSit'
  | 'hopDown'
  | 'sit'
  | 'yawn'
  | 'sleep'
  | 'wave'
  | 'jump'
  | 'curious'
  | 'edgePeek'
  | 'pet'
  | 'drag'
  | 'excited'
  | 'secret'
  | 'emotion'
  // plays one animation of the model (own / admin-shared / base) — see simRef.emoteId
  | 'emote';

/** Hold still this long on the buddy to open the animation wheel (phone / APK / PWA). */
const WHEEL_LONG_PRESS_MS = 600;
/** Moving more than this cancels the long press (so dragging never opens the wheel). */
const WHEEL_MOVE_TOLERANCE_PX = 8;
/** Three mouse clicks within this gap each open the wheel on PC. */
const TRIPLE_CLICK_GAP_MS = 450;

type BuddyMood = 'curious' | 'happy' | 'bored' | 'sleepy' | 'affectionate';

/**
 * The ONLY places the buddy sits (never in the middle of the screen). A spot is used only while
 * its page is open and it is really visible:
 *  - composer:       the top line of the chat message box
 *  - dock:           the top edge of the bottom tab bar (Translate / Calls / Chats / You)
 *  - title:          on top of the big "Chats" heading
 *  - search:         the top edge of the "Search chats or messages" box
 *  - callsTitle:     on top of the big "Calls" heading (Calls tab)
 *  - callsSearch:    the top edge of the "Search call history" box (Calls tab)
 *  - translateTitle: on top of the big "Translate" heading (Translate tab)
 *  - meEdit/meShare: on top of the "Edit" / "Share" buttons (You tab)
 */
type PerchKind =
  | 'composer'
  | 'dock'
  | 'title'
  | 'search'
  | 'callsTitle'
  | 'callsSearch'
  | 'translateTitle'
  | 'meEdit'
  | 'meShare';
const PERCH_KINDS: PerchKind[] = [
  'composer',
  'dock',
  'title',
  'search',
  'callsTitle',
  'callsSearch',
  'translateTitle',
  'meEdit',
  'meShare',
];
/** data-buddy-perch markers of the extra spots (set on those elements in the pages). */
const PERCH_MARKERS: Partial<Record<PerchKind, string>> = {
  callsTitle: 'calls-title',
  callsSearch: 'calls-search',
  translateTitle: 'translate-title',
  meEdit: 'me-edit',
  meShare: 'me-share',
};
const TITLE_PERCHES = new Set<PerchKind>(['title', 'callsTitle', 'translateTitle']);
interface PerchGeometry {
  perchX: number;
  perchY: number;
  left: number;
  right: number;
}

interface FloatingParticle {
  id: number;
  text: string;
  offsetX: number;
}

function getTimePeriod(): 'morning' | 'day' | 'night' {
  const hr = new Date().getHours();
  if (hr >= 5 && hr < 12) return 'morning';
  if (hr >= 12 && hr < 21) return 'day';
  return 'night';
}

/** Top edge of the bottom tab bar (phone layout), cached for 500 ms. null = no bottom tab bar. */
let dockTopCache = { at: 0, top: null as number | null };
function getBottomDockTop(vh: number): number | null {
  const now = Date.now();
  if (now - dockTopCache.at < 500) return dockTopCache.top;
  let top: number | null = null;
  const el = document.querySelector('[role="tablist"][aria-label="Primary navigation"]');
  if (el) {
    const r = el.getBoundingClientRect();
    // Only a horizontal bar at the bottom (not the desktop side bar).
    if (r.width > r.height * 2 && r.height >= 30 && r.top > vh * 0.6 && r.top < vh) top = r.top;
  }
  dockTopCache = { at: now, top };
  return top;
}

function getViewportBounds(spriteW: number, spriteH: number) {
  const vv = window.visualViewport;
  const vw = vv ? vv.width : window.innerWidth;
  const vh = vv ? vv.height : window.innerHeight;
  const offsetTop = vv ? vv.offsetTop : 0;
  const offsetLeft = vv ? vv.offsetLeft : 0;
  const minX = offsetLeft + 4;
  const maxX = Math.max(minX + 8, offsetLeft + vw - spriteW - 4);
  const minY = offsetTop + 56;
  let maxY = Math.max(minY + 12, offsetTop + vh - spriteH - 12);
  // The floor is the top of the bottom tab bar: she never stands on the Translate/Calls/Chats/You
  // buttons (she can still sit ON the bar as a perch).
  const dockTop = getBottomDockTop(window.innerHeight);
  if (dockTop !== null) maxY = Math.max(minY + 12, Math.min(maxY, dockTop - spriteH * 0.95 - 2));
  return { vw, vh, offsetLeft, offsetTop, minX, maxX, minY, maxY };
}

/**
 * Next spot for a roaming walk / run animation: a random point anywhere on the screen, far enough
 * away (≥ 35 % of the screen) that she really travels, with only a gentle change in height.
 */
function pickRoamTarget(
  s: { x: number; y: number; spriteW: number; spriteH: number; targetX: number; targetY: number },
  fromY: number
): void {
  const b = getViewportBounds(s.spriteW, s.spriteH);
  const spanX = b.maxX - b.minX;
  const minDist = Math.max(90, spanX * 0.35);
  let tx = s.x;
  let ty = fromY;
  for (let i = 0; i < 8; i++) {
    tx = b.minX + Math.random() * spanX;
    ty = Math.max(b.minY, Math.min(b.maxY, fromY + (Math.random() * 2 - 1) * Math.min(220, (b.maxY - b.minY) * 0.4)));
    if (Math.hypot(tx - s.x, ty - s.y) >= minDist) break;
  }
  s.targetX = tx;
  s.targetY = ty;
}

function freqFactor(freq: BuddyAnimationFrequency): number {
  if (freq === 'low') return 0.45;
  if (freq === 'lively') return 1.45;
  return 1;
}

function mapEmotionToVisual(emotion: BuddyEmotion): {
  expression: FaceExpression;
  badge: BadgeMode;
  particle: string;
} {
  switch (emotion) {
    case 'love':
      return { expression: 'love', badge: 'heart', particle: '♥' };
    case 'flirt':
      return { expression: 'flirt', badge: 'heart', particle: '💕' };
    case 'blush':
      return { expression: 'blush', badge: 'blush', particle: '✨' };
    case 'sad':
      return { expression: 'sad', badge: 'tear', particle: '💧' };
    case 'cry':
      return { expression: 'cry', badge: 'tear', particle: '💧' };
    case 'angry':
      return { expression: 'angry', badge: 'angry', particle: '💢' };
    case 'pout':
      return { expression: 'pout', badge: 'angry', particle: '😤' };
    case 'excited':
      return { expression: 'excited', badge: 'music', particle: '★' };
    case 'sleepy':
      return { expression: 'yawn', badge: 'zzz', particle: 'Zzz' };
    case 'curious':
      return { expression: 'curious', badge: 'question', particle: '?' };
    case 'happy':
    default:
      return { expression: 'happy', badge: 'sparks', particle: '✨' };
  }
}

interface P2PBuddyChitandaProps {
  adminEnabled: boolean;
  suspended?: boolean;
}

export function P2PBuddyChitanda({ adminEnabled, suspended = false }: P2PBuddyChitandaProps) {
  const { activeCall } = useCalls();
  const prefs = useBuddyPrefs();
  const isCallActive = Boolean(activeCall);
  const isMounted = adminEnabled && prefs.enabled && !prefs.hidden && !isCallActive;
  const isVisible = isMounted && !suspended;
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const glb3DRef = useRef<BuddyMateHandle | null>(null);
  const [glbStatus, setGlbStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  // Selected buddy model (Nezuko by default). If selected or default model fails, fall back through unlocked alternatives.
  const selectedModelUrl = useSelectedBuddyModelUrl(adminEnabled);
  const unlockedModels = useUnlockedBuddyModels();
  // Admin-set display size of the selected model (1 = default sprite size).
  const selectedModelScale = useSelectedBuddyModelScale();
  const emoteSettings = useSelectedBuddyEmoteSettings();
  // Character voice lines (admin: per animation + 'tap' lines).
  const voices = useSelectedBuddyVoices();
  // Animations the current model can play (own → admin-shared → base), reported by the mate engine.
  const emotesRef = useRef<MateEmoteMeta[]>([]);
  const emotePlaylistRef = useRef<string[]>([]);
  const [wheel, setWheel] = useState<{ x: number; y: number; items: { id: string; label: string }[] } | null>(null);
  const wheelOpenRef = useRef(false);
  /** Until when an animation the user picked is playing (she is never moved aside during it). */
  const userEmoteUntilRef = useRef(0);
  wheelOpenRef.current = Boolean(wheel);
  const wheelRef = useRef<EmoteWheelHandle | null>(null);
  // Seated animation picked from the wheel: played once the buddy sits on the perch it walks to.
  const pendingPerchClipRef = useRef('');
  const handleEmotes = useCallback((list: MateEmoteMeta[], roles?: MateRoleInfo) => {
    emotesRef.current = list;
    emotePlaylistRef.current = [];
    simRef.current.walkMove = roles?.walkMove || 0;
    simRef.current.runMove = roles?.runMove || 0;
  }, []);
  const [failedUrls, setFailedUrls] = useState<string[]>([]);
  const [retryTick, setRetryTick] = useState(0);
  const autoRetryCountRef = useRef(0);
  const mateRetryCountRef = useRef(0);
  const mateRetryTimerRef = useRef(0);
  const webglDisabledRef = useRef(false);
  const prevSelectedUrlRef = useRef(selectedModelUrl);
  useEffect(() => {
    if (prevSelectedUrlRef.current !== selectedModelUrl) {
      prevSelectedUrlRef.current = selectedModelUrl;
      autoRetryCountRef.current = 0;
      mateRetryCountRef.current = 0;
      if (mateRetryTimerRef.current) {
        window.clearTimeout(mateRetryTimerRef.current);
        mateRetryTimerRef.current = 0;
      }
      setFailedUrls([]);
      setLegacyModelUrl(null);
      setGlbStatus('loading');
    }
  }, [selectedModelUrl]);
  useEffect(
    () => () => {
      if (mateRetryTimerRef.current) {
        window.clearTimeout(mateRetryTimerRef.current);
        mateRetryTimerRef.current = 0;
      }
    },
    []
  );
  const fallbackModel = useMemo(() => {
    if (!failedUrls.includes(selectedModelUrl)) return null;
    if (selectedModelUrl !== DEFAULT_BUDDY_MODEL_URL && !failedUrls.includes(DEFAULT_BUDDY_MODEL_URL)) {
      return {
        url: DEFAULT_BUDDY_MODEL_URL,
        scale: 1,
        animConfig: undefined,
        voices: undefined,
      };
    }
    const alt = unlockedModels.find((m) => m.unlocked && !m.isDefault && !failedUrls.includes(m.url));
    return alt
      ? {
          url: alt.url,
          scale: Math.min(1.8, Math.max(0.6, Number(alt.scale) || 1)),
          animConfig: alt.animConfig,
          voices: alt.voices,
        }
      : null;
  }, [failedUrls, selectedModelUrl, unlockedModels]);
  const hasFailedAllCandidates = failedUrls.includes(selectedModelUrl) && !fallbackModel;
  const activeModelUrl = fallbackModel ? fallbackModel.url : selectedModelUrl;
  const activeModelScale = fallbackModel ? fallbackModel.scale : selectedModelScale;
  const activeAnimConfig = fallbackModel ? fallbackModel.animConfig : emoteSettings.animConfig;
  const activeVoices = fallbackModel ? (fallbackModel.voices || []) : voices;
  const prevModelUrlRef = useRef(activeModelUrl);
  useEffect(() => {
    if (prevModelUrlRef.current !== activeModelUrl) {
      prevModelUrlRef.current = activeModelUrl;
      setGlbStatus('loading');
    }
  }, [activeModelUrl]);
  // Models that sit with their own Sit clip rest ON the message box (seat line = input top).
  const sitClipSeatRef = useRef(false);
  // Seat height inside the sprite while sitting on the message box (mate engine reports it).
  const sitSeatRatioRef = useRef(0.94);
  // Top of the head inside the sprite while sitting (mate engine reports it per model).
  const sitTopRatioRef = useRef(0.1);
  // Models the mate engine could not drive (no humanoid skeleton) use the legacy renderer.
  const [legacyModelUrl, setLegacyModelUrl] = useState<string | null>(null);
  useEffect(() => {
    // New model: forget the old model's animations until the engine reports the new list.
    emotesRef.current = [];
    emotePlaylistRef.current = [];
    simRef.current.walkMove = 0;
    simRef.current.runMove = 0;
    pendingPerchClipRef.current = '';
    setWheel(null);
  }, [activeModelUrl, legacyModelUrl, retryTick]);

  const recoverModelNow = useCallback((resetAutoCount = false) => {
    if (webglDisabledRef.current) return;
    if (mateRetryTimerRef.current) {
      window.clearTimeout(mateRetryTimerRef.current);
      mateRetryTimerRef.current = 0;
    }
    if (resetAutoCount) autoRetryCountRef.current = 0;
    mateRetryCountRef.current = 0;
    setFailedUrls([]);
    setLegacyModelUrl(null);
    setGlbStatus('loading');
    setRetryTick((n) => n + 1);
    void syncBuddyModelsNow(true);
  }, []);

  const handleModelFailure = useCallback(() => {
    if (mateRetryTimerRef.current) {
      window.clearTimeout(mateRetryTimerRef.current);
      mateRetryTimerRef.current = 0;
    }
    mateRetryCountRef.current = 0;
    const nextFailed = failedUrls.includes(activeModelUrl) ? failedUrls : [...failedUrls, activeModelUrl];
    const hasAlt =
      (selectedModelUrl !== DEFAULT_BUDDY_MODEL_URL && !nextFailed.includes(DEFAULT_BUDDY_MODEL_URL)) ||
      unlockedModels.some((m) => m.unlocked && !m.isDefault && !nextFailed.includes(m.url));
    setFailedUrls(nextFailed);
    if (hasAlt) {
      setLegacyModelUrl(null);
      setGlbStatus('loading');
    } else {
      setGlbStatus('error');
    }
  }, [activeModelUrl, failedUrls, selectedModelUrl, unlockedModels]);

  const handleMateFailure = useCallback(
    (reason?: string) => {
      if (reason === 'webgl_init_failed') {
        webglDisabledRef.current = true;
        setGlbStatus('error');
        return;
      }
      if (reason === 'no_humanoid_rig') {
        setLegacyModelUrl(activeModelUrl);
        return;
      }
      // Transient WebGL context loss or parse/network glitch: give WebView 300ms to release the old context before retrying once.
      if (mateRetryCountRef.current < 1) {
        mateRetryCountRef.current += 1;
        setLegacyModelUrl(null);
        setGlbStatus('loading');
        if (mateRetryTimerRef.current) window.clearTimeout(mateRetryTimerRef.current);
        mateRetryTimerRef.current = window.setTimeout(() => {
          mateRetryTimerRef.current = 0;
          setRetryTick((n) => n + 1);
        }, 300);
        return;
      }
      mateRetryCountRef.current = 0;
      handleModelFailure();
    },
    [activeModelUrl, handleModelFailure]
  );

  const isUsingFallbackModel = activeModelUrl !== selectedModelUrl;

  // Explicit user re-selection retry (from BuddyModelsSheet) even when the same model previously failed.
  useEffect(() => {
    if (!isMounted) return;
    const onManualRetry = () => {
      webglDisabledRef.current = false;
      recoverModelNow(true);
    };
    window.addEventListener('p2p:buddy-model-retry', onManualRetry);
    return () => window.removeEventListener('p2p:buddy-model-retry', onManualRetry);
  }, [isMounted, recoverModelNow]);

  useEffect(() => {
    if (!isMounted || webglDisabledRef.current) return;
    const hardError = glbStatus === 'error' || hasFailedAllCandidates;
    if (!hardError && !isUsingFallbackModel) return;

    const handleOnlineRecover = () => {
      if (document.visibilityState === 'visible') {
        recoverModelNow(true);
      }
    };
    // When fallback Nezuko is already rendering cleanly, do NOT run periodic timers or
    // visibility/foreground listeners that hide her (opacity-0) and cause vanish/reappear flicker.
    if (!hardError && isUsingFallbackModel) {
      window.addEventListener('online', handleOnlineRecover);
      return () => {
        window.removeEventListener('online', handleOnlineRecover);
      };
    }

    const retryDelays = [4000, 12000, 30000];
    const delay = retryDelays[autoRetryCountRef.current];
    let timer = 0;
    if (delay !== undefined) {
      timer = window.setTimeout(() => {
        autoRetryCountRef.current += 1;
        recoverModelNow(false);
      }, delay);
    }
    const handleNativeRecover = (evt: Event) => {
      const detail = (evt as CustomEvent<{ type?: string; action?: string; event?: string } | string>).detail;
      const evType = typeof detail === 'string' ? detail : detail?.type ?? detail?.action ?? detail?.event;
      if (evType === 'foreground' || evType === 'ready') recoverModelNow(true);
    };
    window.addEventListener('online', handleOnlineRecover);
    window.addEventListener('pageshow', handleOnlineRecover);
    document.addEventListener('visibilitychange', handleOnlineRecover);
    window.addEventListener('p2p:native', handleNativeRecover);
    return () => {
      if (timer) window.clearTimeout(timer);
      window.removeEventListener('online', handleOnlineRecover);
      window.removeEventListener('pageshow', handleOnlineRecover);
      document.removeEventListener('visibilitychange', handleOnlineRecover);
      window.removeEventListener('p2p:native', handleNativeRecover);
    };
  }, [glbStatus, hasFailedAllCandidates, isMounted, isUsingFallbackModel, recoverModelNow]);

  const [speech, setSpeech] = useState<string | null>(null);
  const [particles, setParticles] = useState<FloatingParticle[]>([]);
  const [isLedgeSitting, setIsLedgeSitting] = useState(false);
  const [mood, setMood] = useState<BuddyMood>(() =>
    getTimePeriod() === 'night' ? 'sleepy' : 'affectionate'
  );
  const [miniGame, setMiniGame] = useState<{
    active: boolean;
    score: number;
    secondsLeft: number;
  }>({ active: false, score: 0, secondsLeft: 0 });

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const voicesRef = useRef(activeVoices);
  voicesRef.current = activeVoices;
  /** Plays a voice line for an animation key (or 'tap'), if the admin added one and voice is on. */
  const speak = useCallback((key: string, interrupt = true): boolean => {
    if (!prefsRef.current.voiceEnabled || !key) return false;
    return playBuddyVoice(voicesRef.current, key, { interrupt });
  }, []);
  useEffect(() => {
    if (!prefs.voiceEnabled || !prefs.enabled || prefs.hidden) stopBuddyVoice();
  }, [prefs.voiceEnabled, prefs.enabled, prefs.hidden]);
  useEffect(() => {
    if (!isVisible) {
      setWheel(null);
      const d = dragRef.current;
      d.active = false;
      d.wheelOpened = false;
      if (d.longPressTimer !== null) {
        window.clearTimeout(d.longPressTimer);
        d.longPressTimer = null;
      }
    }
  }, [isVisible]);
  useEffect(
    () => () => {
      stopBuddyVoice();
      if (dragRef.current.longPressTimer !== null) {
        window.clearTimeout(dragRef.current.longPressTimer);
        dragRef.current.longPressTimer = null;
      }
      dragRef.current.active = false;
    },
    []
  );
  const miniGameRef = useRef(miniGame);
  miniGameRef.current = miniGame;

  const simRef = useRef({
    x: 0,
    y: 0,
    targetX: 0,
    targetY: 0,
    vx: 0,
    vy: 0,
    spriteW: 120,
    spriteH: 156,
    behavior: 'wave' as BehaviorState,
    stateUntil: 0,
    gaitPhase: 0,
    turnPauseUntil: 0,
    facing: 1 as 1 | -1,

    activeEmotion: 'love' as BuddyEmotion,
    emotionUntil: 0,

    squashX: 1,
    squashY: 1,
    headTiltDeg: 0,
    smoothYaw: 0,
    yawVel: 0,
    smoothPupilX: 0,
    smoothPupilY: 0,
    winkUntil: 0,
    dragStartedAt: 0,
    dragVx: 0,
    dragVy: 0,

    falling: false,
    fallTargetY: 0,

    nextBlinkAt: 0,
    blinkUntil: 0,
    idlePoseIndex: 0,
    nextIdleVariantAt: 0,

    composerFocused: false,
    lastKeyAt: 0,
    keyTimestamps: [] as number[],
    caretApproxX: 0,
    perchX: 0,
    perchY: 0,
    perchKind: 'composer' as PerchKind,
    perchSleep: false,
    perchFrac: 0.5,
    climbStartX: 0,
    climbStartY: 0,
    climbStartedAt: 0,
    ledgeSatAt: 0,
    excitedFlashUntil: 0,

    peekSide: 'right' as 'left' | 'right',

    pointerX: -9999,
    pointerY: -9999,
    pointerMovedAt: 0,
    lastInteractionAt: Date.now(),
    lastSpeechAt: 0,
    lastCursorApproachAt: 0,
    lastAttentionAt: 0,
    rapidTapCount: 0,
    lastTapAt: 0,
    mouseClickCount: 0,
    lastMouseClickAt: 0,
    emoteId: '',
    emoteMove: 0,
    /** On-screen speed (px/s) of a walking / running animation picked from the wheel or the rotation. */
    emoteSpeed: 0,
    // forward speed (sprite heights / s) of the walk / run clips the admin picked (0 = default)
    walkMove: 0,
    runMove: 0,
    perchClip: '',
    dragTiltDeg: 0,
    initialized: false,
    reducedMotion: false,
  });

  const dragRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    startSpriteX: number;
    startSpriteY: number;
    lastClientX: number;
    movedDistance: number;
    headZone: boolean;
    headRubDistance: number;
    headLastDx: number;
    headDirChanges: number;
    petTriggered: boolean;
    wheelOpened: boolean;
    longPressTimer: number | null;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    startSpriteX: 0,
    startSpriteY: 0,
    lastClientX: 0,
    movedDistance: 0,
    headZone: false,
    headRubDistance: 0,
    headLastDx: 0,
    headDirChanges: 0,
    petTriggered: false,
    wheelOpened: false,
    longPressTimer: null,
  });

  const speechTimerRef = useRef<number | null>(null);
  const particleIdRef = useRef(1);
  const aiAbortRef = useRef<AbortController | null>(null);
  const lastAiReqAtRef = useRef(0);
  const aiCooldownUntilRef = useRef(0);
  const greetedOnceRef = useRef(false);

  const showBubble = useCallback((text: string, durationMs = 3400) => {
    const clean = text.trim();
    if (!clean) return;
    setSpeech(clean);
    simRef.current.lastSpeechAt = Date.now();
    if (speechTimerRef.current !== null) {
      window.clearTimeout(speechTimerRef.current);
    }
    speechTimerRef.current = window.setTimeout(() => {
      setSpeech(null);
      speechTimerRef.current = null;
    }, durationMs);
  }, []);

  const spawnParticle = useCallback((symbol: string) => {
    const id = particleIdRef.current++;
    const offsetX = Math.round((Math.random() - 0.5) * 44);
    setParticles((prev) => [...prev.slice(-4), { id, text: symbol, offsetX }]);
    window.setTimeout(() => {
      setParticles((prev) => prev.filter((p) => p.id !== id));
    }, 1150);
  }, []);

  const setBehaviorState = useCallback((next: BehaviorState, durationMs: number) => {
    const s = simRef.current;
    const prev = s.behavior;
    s.behavior = next;
    s.stateUntil = Date.now() + durationMs;
    if (next !== 'emote') {
      s.emoteMove = 0;
      s.emoteSpeed = 0;
    }
    if (prev === 'ledgeSit' && next !== 'ledgeSit') s.perchClip = '';
    if ((prev === 'ledgeSit') !== (next === 'ledgeSit')) {
      setIsLedgeSitting(next === 'ledgeSit');
    }
  }, []);

  /**
   * Plays one of the model's animations. Walk-style ones (catwalk…) stroll across the screen at
   * their own speed; seated ones are played sitting on a perch; the rest play in place.
   */
  const playEmote = useCallback(
    (meta: MateEmoteMeta, fromUser: boolean): boolean => {
      const s = simRef.current;
      const now = Date.now();
      const minMs = fromUser ? 5000 : 3600;
      const clipMs = Math.max(400, meta.duration * 1000);
      const durMs = Math.min(fromUser ? 24000 : 16000, clipMs * Math.max(1, Math.ceil(minMs / clipMs)));
      if (fromUser) userEmoteUntilRef.current = now + durMs + 1500;
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      if (meta.seated) {
        if (s.behavior === 'ledgeSit') {
          s.perchClip = meta.id;
          s.perchSleep = false;
          s.ledgeSatAt = now;
          s.stateUntil = now + Math.max(durMs, 9000);
          return true;
        }
        return false;
      }
      if (s.behavior === 'ledgeSit' || s.behavior === 'climb' || s.behavior === 'approachComposer') {
        // Hop off the perch first, then play it on the floor.
        s.perchSleep = false;
        s.falling = true;
        s.vy = -120;
        s.fallTargetY = Math.min(bounds.maxY, Math.max(bounds.minY, s.y + (s.perchKind === 'composer' ? 52 : 110)));
      }
      s.emoteId = meta.id;
      if (meta.move > 0.02) {
        // Walking / running animations: the clip loops while she roams freely around the screen
        // like her normal walk — how long the clip itself is never shows.
        const runLike = /run|jog|sprint|dash/i.test(meta.label);
        s.emoteMove = meta.move;
        s.emoteSpeed = runLike
          ? Math.max(105, Math.min(155, 1.05 * s.spriteH))
          : Math.max(48, Math.min(95, Math.max(meta.move, 0.42) * s.spriteH));
        setBehaviorState('emote', fromUser ? 8000 + Math.random() * 2500 : 5500 + Math.random() * 2500);
        pickRoamTarget(s, s.falling ? s.fallTargetY : s.y);
        return true;
      }
      setBehaviorState('emote', durMs);
      return true;
    },
    [setBehaviorState]
  );

  const triggerSmartCompanionReaction = useCallback(
    async (
      trigger: 'greet' | 'pet' | 'tap' | 'doubleTap' | 'rapidTap' | 'idle_attention',
      petCountSnapshot?: number
    ) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (now < aiCooldownUntilRef.current) return;
      if (trigger !== 'greet' && now - lastAiReqAtRef.current < 18000) return;
      lastAiReqAtRef.current = now;

      aiAbortRef.current?.abort();
      const ctrl = new AbortController();
      aiAbortRef.current = ctrl;

      try {
        const res = await apiRequest<{ line: string; emotion: BuddyEmotion; unavailable?: boolean }>('/buddy/react', {
          method: 'POST',
          signal: ctrl.signal,
          body: JSON.stringify({
            trigger,
            period: getTimePeriod(),
            petCount: petCountSnapshot ?? prefsRef.current.petCount,
          }),
        });
        if (res?.unavailable) {
          aiCooldownUntilRef.current = Date.now() + 10 * 60_000;
          return;
        }
        if (!res?.line) return;
        const emotion = res.emotion || 'love';
        const vis = mapEmotionToVisual(emotion);
        simRef.current.activeEmotion = emotion;
        simRef.current.emotionUntil = Date.now() + 4200;
        if (
          simRef.current.behavior !== 'drag' &&
          simRef.current.behavior !== 'ledgeSit' &&
          simRef.current.behavior !== 'walk' &&
          simRef.current.behavior !== 'run'
        ) {
          setBehaviorState('emotion', 3200);
        }
        showBubble(res.line, 3800);
        spawnParticle(vis.particle);
      } catch (err) {
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        if (msg.includes('quota') || msg.includes('resting') || msg.includes('429') || msg.includes('too many')) {
          aiCooldownUntilRef.current = Date.now() + 90_000;
        } else if (msg.includes('turned off') || msg.includes('403')) {
          aiCooldownUntilRef.current = Date.now() + 10 * 60_000;
        }
      }
    },
    [setBehaviorState, showBubble, spawnParticle]
  );

  // Listen to live chat / emotion events (dispatched when Miko replies in P2P Chat)
  useEffect(() => {
    if (!isVisible) return;
    return subscribeBuddyEmotion((detail) => {
      const s = simRef.current;
      s.activeEmotion = detail.emotion;
      s.emotionUntil = Date.now() + (detail.durationMs || 4800);
      s.lastInteractionAt = Date.now();
      const vis = mapEmotionToVisual(detail.emotion);
      if (detail.emotion === 'sad' || detail.emotion === 'cry') {
        setMood('bored');
      } else if (detail.emotion === 'sleepy') {
        setMood('sleepy');
      } else {
        setMood('affectionate');
      }
      if (s.behavior !== 'drag' && s.behavior !== 'ledgeSit') {
        setBehaviorState('emotion', detail.durationMs || 4200);
      }
      if (detail.bubble) {
        showBubble(detail.bubble, 4400);
      }
      spawnParticle(vis.particle);
    });
  }, [isVisible, setBehaviorState, showBubble, spawnParticle]);

  const composerGeoCacheRef = useRef<{
    geo: {
      barRect: DOMRect;
      inputRect: DOMRect;
      perchX: number;
      perchY: number;
      caretX: number;
    } | null;
    at: number;
  }>({ geo: null, at: 0 });

  const getComposerGeometry = useCallback((forceRefresh = false) => {
    const now = Date.now();
    if (!forceRefresh && now - composerGeoCacheRef.current.at < 250) {
      return composerGeoCacheRef.current.geo;
    }
    const bar = document.querySelector('[data-buddy-composer-bar="true"]') as HTMLElement | null;
    const input = document.querySelector('[data-buddy-composer="true"]') as
      | HTMLTextAreaElement
      | HTMLInputElement
      | null;
    if (!bar || !input) {
      composerGeoCacheRef.current = { geo: null, at: now };
      return null;
    }
    const barRect = bar.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    // The visible rounded message box around the textarea (its top border is the seat line).
    const boxEl = (input.closest('.ios-glass-pill') as HTMLElement | null) || input.parentElement || input;
    const boxRect = boxEl.getBoundingClientRect();
    if (barRect.width < 120 || barRect.height < 20) {
      composerGeoCacheRef.current = { geo: null, at: now };
      return null;
    }

    const s = simRef.current;
    // Own Sit clip (Nezuko): she sits ON the message box itself — her seat (≈94% of the sprite
    // height, the model's floor line) rests on the input's top edge, legs in front of the box.
    // Procedural ledge sit (models without a Sit clip): legs dangle over the composer bar edge.
    const sitOnInput = sitClipSeatRef.current;
    const seatYInContainer = (sitOnInput ? sitSeatRatioRef.current : 0.74) * s.spriteH;
    const seatLine = sitOnInput ? boxRect.top : barRect.top + 2;
    const perchY = Math.max(52, seatLine - seatYInContainer);
    const safeMinX = Math.max(barRect.left + 96, inputRect.left + 32);
    const safeMaxX = Math.max(safeMinX + 4, inputRect.right - s.spriteW * 0.85);
    const perchX = Math.max(
      barRect.left + 12,
      Math.min(barRect.right - s.spriteW - 60, safeMaxX)
    );

    const charLen = input.value ? input.value.length : 0;
    const caretX = Math.min(inputRect.right - 20, inputRect.left + 16 + charLen * 7.1);

    const geo = { barRect, inputRect, perchX, perchY, caretX };
    composerGeoCacheRef.current = { geo, at: now };
    return geo;
  }, []);

  const perchVisibleAt = (el: Element, x: number, y: number): boolean => {
    const hit = document.elementFromPoint(x, y);
    if (!hit) return false;
    if (containerRef.current && containerRef.current.contains(hit)) return true;
    return el === hit || el.contains(hit) || hit.contains(el);
  };

  /** Where the buddy sits for a given perch (null = that place is not on screen right now). */
  const getPerchGeometry = useCallback(
    (kind: PerchKind, forceRefresh = false): PerchGeometry | null => {
      if (kind === 'composer') {
        const g = getComposerGeometry(forceRefresh);
        return g ? { perchX: g.perchX, perchY: g.perchY, left: g.barRect.left, right: g.barRect.right } : null;
      }
      const s = simRef.current;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const seatInSprite = (sitClipSeatRef.current ? sitSeatRatioRef.current : 0.74) * s.spriteH;
      let el: Element | null = null;
      let line = 0;
      let left = 0;
      let right = 0;
      let perchX = 0;
      if (kind === 'dock') {
        el = document.querySelector('[role="tablist"][aria-label="Primary navigation"]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (r.width < 150 || r.height < 30) return null;
        line = r.top;
        left = r.left;
        right = r.right;
        perchX = r.left + 8 + s.perchFrac * Math.max(0, r.width - 16 - s.spriteW);
      } else if (kind === 'search') {
        el = document.querySelector('input[placeholder="Search chats or messages..."]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (r.width < 120 || r.height < 20) return null;
        line = r.top;
        left = r.left;
        right = r.right;
        perchX = r.left + 6 + s.perchFrac * Math.max(0, r.width - 12 - s.spriteW);
      } else if (TITLE_PERCHES.has(kind)) {
        const marker = PERCH_MARKERS[kind];
        const candidates = marker
          ? Array.from(document.querySelectorAll(`[data-buddy-perch="${marker}"]`))
          : Array.from(document.querySelectorAll('h1')).filter((h) => (h.textContent || '').trim() === 'Chats');
        for (const h of candidates) {
          const range = document.createRange();
          range.selectNodeContents(h);
          const r = range.getBoundingClientRect();
          if (r.width < 20 || r.height < 16) continue;
          el = h;
          // sits on top of the letters of the big title (lowercase letter tops)
          line = r.top + r.height * 0.38;
          left = r.left;
          right = r.right;
          perchX = r.left + r.width / 2 - s.spriteW / 2;
          break;
        }
        if (!el) return null;
      } else {
        // Boxes / buttons marked with data-buddy-perch (call search, Edit, Share): sits on the top edge.
        const marker = PERCH_MARKERS[kind];
        if (!marker) return null;
        for (const cand of Array.from(document.querySelectorAll(`[data-buddy-perch="${marker}"]`))) {
          const r = cand.getBoundingClientRect();
          if (r.width < 40 || r.height < 20) continue;
          el = cand;
          line = r.top;
          left = r.left;
          right = r.right;
          perchX =
            r.width > s.spriteW + 24
              ? r.left + 6 + s.perchFrac * Math.max(0, r.width - 12 - s.spriteW)
              : r.left + r.width / 2 - s.spriteW / 2;
          break;
        }
        if (!el) return null;
      }
      if (line < 40 || line > vh - 8 || right < 0 || left > vw) return null;
      // Must really be visible (not covered by a sheet, dialog or another page).
      if (!perchVisibleAt(el, Math.min(vw - 2, Math.max(2, (left + right) / 2)), line + 5)) return null;
      const perchY = line - seatInSprite;
      // The head must stay on screen while sitting there.
      // (the reported head top is a slightly high estimate, so a few px of tolerance is safe)
      if (perchY + (sitTopRatioRef.current + 0.06) * s.spriteH < 0) return null;
      perchX = Math.max(2, Math.min(vw - s.spriteW - 2, perchX));
      return { perchX, perchY, left, right };
    },
    [getComposerGeometry]
  );

  useEffect(() => {
    const updateMetrics = () => {
      const s = simRef.current;
      const isCompact = window.innerWidth < 640;
      const k = Math.min(1.8, Math.max(0.6, activeModelScale || 1));
      s.spriteW = Math.round((isCompact ? 96 : 120) * k);
      s.spriteH = Math.round((isCompact ? 124 : 156) * k);
      composerGeoCacheRef.current.at = 0;
      if (containerRef.current) {
        containerRef.current.style.width = `${s.spriteW}px`;
        containerRef.current.style.height = `${s.spriteH}px`;
      }
      s.reducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      if (!s.initialized) {
        s.x = Math.round(bounds.minX + prefsRef.current.xRatio * (bounds.maxX - bounds.minX));
        s.y = Math.round(bounds.minY + prefsRef.current.yRatio * (bounds.maxY - bounds.minY));
        s.targetX = s.x;
        s.targetY = s.y;
        s.nextBlinkAt = Date.now() + 2600;
        s.nextIdleVariantAt = Date.now() + 4000;
        s.initialized = true;
      } else if (s.behavior === 'ledgeSit') {
        const geo = getPerchGeometry(s.perchKind, true);
        if (geo) {
          s.x = geo.perchX;
          s.y = geo.perchY;
          s.perchX = geo.perchX;
          s.perchY = geo.perchY;
        }
      } else {
        s.x = Math.max(bounds.minX, Math.min(bounds.maxX, s.x));
        s.y = Math.max(bounds.minY, Math.min(bounds.maxY, s.y));
        s.targetX = Math.max(bounds.minX, Math.min(bounds.maxX, s.targetX));
        s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, s.targetY));
      }
      if (containerRef.current) {
        containerRef.current.style.transform = `translate3d(${Math.round(s.x)}px, ${Math.round(s.y)}px, 0)`;
      }
    };

    updateMetrics();
    window.addEventListener('resize', updateMetrics, { passive: true });
    window.visualViewport?.addEventListener('resize', updateMetrics, { passive: true });
    window.visualViewport?.addEventListener('scroll', updateMetrics, { passive: true });
    return () => {
      window.removeEventListener('resize', updateMetrics);
      window.visualViewport?.removeEventListener('resize', updateMetrics);
      window.visualViewport?.removeEventListener('scroll', updateMetrics);
    };
  }, [activeModelScale, getPerchGeometry]);

  // Initial time-aware warm greeting via Gemini (at most once per session)
  useEffect(() => {
    if (!isMounted) return;
    setBehaviorState('wave', 2300);
    if (greetedOnceRef.current) return;
    greetedOnceRef.current = true;
    const t = window.setTimeout(() => {
      void triggerSmartCompanionReaction('greet');
    }, 800);
    return () => window.clearTimeout(t);
  }, [isMounted, setBehaviorState, triggerSmartCompanionReaction]);

  // Passive mouse/pointer tracking + privacy-safe composer typing observer
  useEffect(() => {
    if (!isMounted) return;

    const onPointerMove = (e: PointerEvent) => {
      const s = simRef.current;
      s.pointerX = e.clientX;
      s.pointerY = e.clientY;
      s.pointerMovedAt = Date.now();
    };

    const handleTypingSignal = (target: HTMLElement | null, isKeyEvent: boolean) => {
      if (!target || target.dataset?.buddyComposer !== 'true') return;
      const geo = getComposerGeometry(true);
      if (!geo) return;

      const s = simRef.current;
      const now = Date.now();
      s.composerFocused = true;
      s.caretApproxX = geo.caretX;
      const onComposer =
        s.perchKind === 'composer' &&
        (s.behavior === 'approachComposer' || s.behavior === 'climb' || s.behavior === 'ledgeSit');
      if (onComposer) {
        s.perchX = geo.perchX;
        s.perchY = geo.perchY;
      }

      if (isKeyEvent) {
        s.lastKeyAt = now;
        s.lastInteractionAt = now;
        s.keyTimestamps = [...s.keyTimestamps.filter((t) => now - t < 1400), now];
        const fast = s.keyTimestamps.length >= 5;
        setMood(fast ? 'happy' : 'curious');

        if (
          !dragRef.current.active &&
          !miniGameRef.current.active &&
          !s.reducedMotion &&
          !onComposer
        ) {
          s.perchKind = 'composer';
          s.perchSleep = false;
          s.falling = false;
          s.perchX = geo.perchX;
          s.perchY = geo.perchY;
          s.targetX = geo.perchX;
          s.targetY = Math.min(getViewportBounds(s.spriteW, s.spriteH).maxY, geo.perchY + 34);
          setBehaviorState('approachComposer', 6000);
        } else if (onComposer && s.behavior === 'ledgeSit' && fast) {
          s.excitedFlashUntil = now + 950;
          if (now - s.lastSpeechAt > 12000) {
            spawnParticle('✨');
          }
        }
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      handleTypingSignal(e.target as HTMLElement | null, false);
    };
    const onInput = (e: Event) => {
      handleTypingSignal(e.target as HTMLElement | null, true);
    };
    const onFocusOut = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.dataset?.buddyComposer === 'true') {
        simRef.current.composerFocused = false;
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('focusin', onFocusIn, { passive: true });
    document.addEventListener('input', onInput, { passive: true });
    document.addEventListener('focusout', onFocusOut, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('input', onInput);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, [isMounted, getComposerGeometry, setBehaviorState, spawnParticle, triggerSmartCompanionReaction]);

  // Mini-Game ("Catch Miko") 1s countdown loop
  useEffect(() => {
    if (!isMounted || !miniGame.active) return;
    const timer = window.setInterval(() => {
      setMiniGame((prev) => {
        if (!prev.active) return prev;
        if (prev.secondsLeft <= 1) {
          setBehaviorState('secret', 2600);
          showBubble(`Hehe~ ${prev.score}! You caught me! ♥`, 3000);
          spawnParticle('★');
          return { active: false, score: prev.score, secondsLeft: 0 };
        }
        return { ...prev, secondsLeft: prev.secondsLeft - 1 };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isMounted, miniGame.active, setBehaviorState, showBubble, spawnParticle]);

  // Optional window event hook so mini-game could still be launched externally if needed
  useEffect(() => {
    if (!isMounted) {
      setMiniGame({ active: false, score: 0, secondsLeft: 0 });
      return;
    }
    const onStartGame = () => {
      setMiniGame({ active: true, score: 0, secondsLeft: 15 });
      setMood('happy');
      setBehaviorState('jump', 1600);
      showBubble('Catch me if you can~!', 2400);
    };
    window.addEventListener('p2p:buddy-start-minigame', onStartGame);
    return () => window.removeEventListener('p2p:buddy-start-minigame', onStartGame);
  }, [isMounted, setBehaviorState, showBubble]);

  // Main 60fps Animation + Physics + Behavior Engine
  useEffect(() => {
    if (!isMounted) return;

    let rafId = 0;
    let hopTimerId: number | null = null;
    let pauseTimerId: number | null = null;
    let lastTs = performance.now();
    let sleepTick = 0;
    let disposed = false;
    let lastAvoidCheckAt = 0;

    /**
     * True when the buddy's body at (x, y) would cover a button, link, input or tab of the page
     * (e.g. Pause/Stop on the Translate page). Samples 3×3 points of the body with
     * elementsFromPoint (skips the buddy itself). Cheap: only runs about once a second at rest.
     */
    const AVOID_SELECTOR =
      'button, a[href], input, select, textarea, label, summary, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="link"], [contenteditable="true"]';
    const coversControl = (x: number, y: number): boolean => {
      const s = simRef.current;
      const top = y + Math.max(0.12, Math.min(0.5, sitTopRatioRef.current)) * s.spriteH;
      const bottom = y + s.spriteH * 0.92;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      for (const fy of [0, 0.5, 1]) {
        for (const fx of [0.28, 0.5, 0.72]) {
          const px = x + s.spriteW * fx;
          const py = top + (bottom - top) * fy;
          if (px < 1 || py < 1 || px > vw - 1 || py > vh - 1) continue;
          const stack = document.elementsFromPoint(px, py);
          for (const el of stack) {
            if (containerRef.current && containerRef.current.contains(el)) continue;
            if ((el as HTMLElement).closest?.('[data-buddy-ui="true"]')) break;
            if ((el as HTMLElement).closest?.(AVOID_SELECTOR)) return true;
            break; // only the top-most page element counts
          }
        }
      }
      return false;
    };

    /** Nearest spot (same height first, then a bit higher/lower) where no control is covered. */
    const findFreeSpot = (b: ReturnType<typeof getViewportBounds>): { x: number; y: number } | null => {
      const s = simRef.current;
      const dxs = [40, -40, 80, -80, 120, -120, 170, -170, 230, -230, 300, -300];
      const dys = [0, -70, 70, -140, -210];
      for (const dy of dys) {
        const y = Math.max(b.minY, Math.min(b.maxY, s.y + dy));
        for (const dx of dxs) {
          const x = Math.max(b.minX, Math.min(b.maxX, s.x + dx));
          if (Math.abs(x - s.x) < 20 && Math.abs(y - s.y) < 20) continue;
          if (!coversControl(x, y)) return { x, y };
        }
      }
      return null;
    };

    /** Walk to a visible perch and sit there (optionally to nap). False = no perch on screen. */
    const goToPerch = (sleep: boolean): boolean => {
      const s = simRef.current;
      const kinds = [...PERCH_KINDS].sort(() => Math.random() - 0.5);
      for (const kind of kinds) {
        s.perchFrac = 0.12 + Math.random() * 0.76;
        const geo = getPerchGeometry(kind, true);
        if (!geo) continue;
        const b = getViewportBounds(s.spriteW, s.spriteH);
        s.perchKind = kind;
        s.perchSleep = sleep;
        s.perchX = geo.perchX;
        s.perchY = geo.perchY;
        s.targetX = Math.max(b.minX, Math.min(b.maxX, geo.perchX));
        s.targetY = Math.max(b.minY, Math.min(b.maxY, geo.perchY + 34));
        setBehaviorState('approachComposer', 7000);
        return true;
      }
      return false;
    };

    const leavePerch = () => {
      const s = simRef.current;
      s.perchSleep = false;
      setBehaviorState('wave', 1100);
      if (hopTimerId !== null) window.clearTimeout(hopTimerId);
      hopTimerId = window.setTimeout(() => {
        hopTimerId = null;
        if (disposed) return;
        const cur = simRef.current;
        if (cur.behavior === 'wave' || cur.behavior === 'ledgeSit') {
          const b = getViewportBounds(cur.spriteW, cur.spriteH);
          cur.falling = true;
          cur.vy = -180;
          cur.fallTargetY = Math.min(b.maxY, Math.max(b.minY, cur.y + (cur.perchKind === 'composer' ? 52 : 110)));
          setBehaviorState('hopDown', 1100);
        }
      }, 950);
    };

    const chooseNextAutonomousAction = (now: number) => {
      const s = simRef.current;
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      const freq = freqFactor(prefsRef.current.animationFrequency);
      const period = getTimePeriod();
      const idleFor = now - s.lastInteractionAt;

      if (s.reducedMotion) {
        setBehaviorState('idle', 5000);
        return;
      }

      if (miniGameRef.current.active) {
        s.targetX = bounds.minX + Math.random() * (bounds.maxX - bounds.minX);
        s.targetY = bounds.minY + Math.random() * (bounds.maxY - bounds.minY);
        setBehaviorState('run', 1800);
        return;
      }

      if (idleFor > 60000 && period === 'night') setMood('sleepy');
      else if (idleFor > 45000) setMood('bored');

      if (
        idleFor > 36000 / freq &&
        now - s.lastAttentionAt > 42000 / freq &&
        s.behavior !== 'sleep' &&
        s.behavior !== 'ledgeSit'
      ) {
        s.lastAttentionAt = now;
        const pick: BehaviorState = Math.random() < 0.45 ? 'wave' : Math.random() < 0.75 ? 'jump' : 'edgePeek';
        if (pick === 'edgePeek') {
          s.peekSide = s.x < (bounds.minX + bounds.maxX) / 2 ? 'left' : 'right';
          s.targetX = s.peekSide === 'left' ? bounds.offsetLeft - 6 : bounds.offsetLeft + bounds.vw - s.spriteW + 6;
          s.targetY = Math.max(bounds.minY + 30, Math.min(bounds.maxY - 60, s.y));
          setBehaviorState('edgePeek', 4200);
          return;
        }
        setBehaviorState(pick, 2200);
        spawnParticle(pick === 'jump' ? '✨' : '♥');
        void triggerSmartCompanionReaction('idle_attention');
        return;
      }

      // The model's own (and admin-shared) animations play now and then in a shuffled rotation.
      const pool = emotesRef.current.filter((m) => m.random && !m.seated && m.source !== 'base');
      if (pool.length && Math.random() < (prefsRef.current.animationFrequency === 'low' ? 0.14 : 0.24)) {
        let list = emotePlaylistRef.current.filter((id) => pool.some((m) => m.id === id));
        if (!list.length) {
          list = pool.map((m) => m.id).sort(() => Math.random() - 0.5);
          if (list.length > 1 && list[0] === s.emoteId) list.push(list.shift() as string);
        }
        const id = list.shift() as string;
        emotePlaylistRef.current = list;
        const meta = pool.find((m) => m.id === id);
        if (meta && playEmote(meta, false)) return;
      }

      const roll = Math.random();
      const wanderBias = prefsRef.current.animationFrequency === 'low' ? 0.22 : 0.36;
      if (roll < wanderBias) {
        const maxDx = Math.min(280, (bounds.maxX - bounds.minX) * 0.7);
        const maxDy = Math.min(180, (bounds.maxY - bounds.minY) * 0.55);
        // Prefer a spot where she does not stand on a button (up to 6 tries).
        for (let i = 0; i < 6; i++) {
          s.targetX = Math.max(bounds.minX, Math.min(bounds.maxX, s.x + (Math.random() * 2 - 1) * maxDx));
          s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, s.y + (Math.random() * 2 - 1) * maxDy));
          if (!coversControl(s.targetX, s.targetY)) break;
        }
        setBehaviorState('walk', 3000 + Math.random() * 2600);
      } else if (roll < wanderBias + 0.1) {
        s.targetX =
          s.x > (bounds.minX + bounds.maxX) / 2
            ? bounds.minX + Math.random() * 80
            : bounds.maxX - Math.random() * 80;
        for (let i = 0; i < 6; i++) {
          s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, bounds.maxY - Math.random() * 140));
          if (!coversControl(s.targetX, s.targetY)) break;
        }
        setBehaviorState('walk', 3200 + Math.random() * 1600);
      } else if (roll < 0.56) {
        s.peekSide = Math.random() < 0.5 ? 'left' : 'right';
        s.targetX = s.peekSide === 'left' ? bounds.offsetLeft - 6 : bounds.offsetLeft + bounds.vw - s.spriteW + 6;
        s.targetY = Math.max(bounds.minY + 40, Math.min(bounds.maxY - 60, s.y));
        setBehaviorState('edgePeek', 4200);
        if (Math.random() < 0.5 && now - s.lastSpeechAt > 14000) {
          spawnParticle('?');
        }
      } else if (roll < 0.68) {
        setBehaviorState('curious', 2600 + Math.random() * 1600);
      } else if (roll < 0.8) {
        // Sit only on a real perch (chat box, tab bar, "Chats" title, search box).
        if (!goToPerch(false)) setBehaviorState('idle', 3000 + Math.random() * 2000);
      } else if (roll < 0.9 || (period === 'night' && roll < 0.96)) {
        setMood('sleepy');
        setBehaviorState('yawn', 1900);
      } else {
        const act: BehaviorState = Math.random() < 0.55 ? 'jump' : 'wave';
        setBehaviorState(act, 1900);
        if (act === 'jump') {
          s.squashX = 1.12;
          s.squashY = 0.86;
          spawnParticle('✨');
        }
      }
    };

    const tick = (ts: number) => {
      if (disposed) return;
      // Smoothness: freeze the buddy for a moment while the user scrolls (no movement work,
      // no layer updates), so scrolling stays at full frame rate. Resumes right after.
      if (shouldYieldToScroll() && !document.hidden && !suspendedRef.current) {
        lastTs = ts;
        rafId = window.requestAnimationFrame(tick);
        return;
      }
      if (document.hidden || suspendedRef.current) {
        lastTs = ts;
        pauseTimerId = window.setTimeout(() => {
          pauseTimerId = null;
          if (!disposed) rafId = window.requestAnimationFrame(tick);
        }, 180);
        return;
      }

      const dt = Math.min(0.05, Math.max(0.004, (ts - lastTs) / 1000));
      lastTs = ts;
      const now = Date.now();
      const s = simRef.current;
      const freq = freqFactor(prefsRef.current.animationFrequency);
      const bounds = getViewportBounds(s.spriteW, s.spriteH);

      s.squashX += (1 - s.squashX) * Math.min(1, dt * 11);
      s.squashY += (1 - s.squashY) * Math.min(1, dt * 11);

      const eyeCenterX = s.x + s.spriteW * 0.5;
      const eyeCenterY = s.y + s.spriteH * 0.38;
      let targetLookX = s.pointerX;
      let hasLookTarget = now - s.pointerMovedAt < 3500 && s.pointerX > -500;
      if (s.behavior === 'ledgeSit' && s.perchKind === 'composer' && s.composerFocused) {
        targetLookX = s.caretApproxX;
        hasLookTarget = true;
      }
      if (hasLookTarget && s.behavior !== 'drag' && s.behavior !== 'sleep') {
        const ldx = targetLookX - eyeCenterX;
        const desiredTilt =
          s.behavior === 'curious' || s.behavior === 'ledgeSit'
            ? Math.max(-5, Math.min(5, (ldx / 200) * 5))
            : Math.max(-2.5, Math.min(2.5, (ldx / 240) * 2.5));
        s.headTiltDeg += (desiredTilt - s.headTiltDeg) * Math.min(1, dt * 7);
      } else {
        s.headTiltDeg += (0 - s.headTiltDeg) * Math.min(1, dt * 6);
      }

      if (now >= s.nextBlinkAt) {
        s.blinkUntil = now + (Math.random() < 0.16 ? 200 : 135);
        s.nextBlinkAt = now + (2400 + Math.random() * 2900) / Math.max(0.7, freq);
      }
      if (now >= s.nextIdleVariantAt) {
        s.idlePoseIndex = (s.idlePoseIndex + 1) % 4;
        s.nextIdleVariantAt = now + 3200 + Math.random() * 2400;
      }
      const isBlinking = now < s.blinkUntil;

      if (!dragRef.current.active) {
        if (s.falling) {
          s.vy += 1250 * dt;
          s.y += s.vy * dt;
          if (s.y >= s.fallTargetY) {
            s.y = s.fallTargetY;
            s.vy = 0;
            s.falling = false;
            s.squashX = 1.16;
            s.squashY = 0.84;
            const xRatio = (s.x - bounds.minX) / Math.max(1, bounds.maxX - bounds.minX);
            const yRatio = (s.y - bounds.minY) / Math.max(1, bounds.maxY - bounds.minY);
            saveBuddyPositionRatio(xRatio, yRatio);
            if (s.behavior === 'hopDown') {
              setBehaviorState('idle', 1800);
            }
          }
        }

        if (s.behavior === 'ledgeSit') {
          const geo = getPerchGeometry(s.perchKind);
          if (!geo) {
            s.perchSleep = false;
            setBehaviorState('hopDown', 900);
            s.falling = true;
            s.fallTargetY = Math.min(bounds.maxY, Math.max(bounds.minY, s.y + 110));
            s.vy = -120;
          } else {
            s.x += (geo.perchX - s.x) * Math.min(1, dt * 10);
            s.y += (geo.perchY - s.y) * Math.min(1, dt * 10);
            const typingHere = s.perchKind === 'composer' && (s.composerFocused || now - s.lastKeyAt < 8000);
            if (typingHere) {
              s.perchClip = '';
              const cg = getComposerGeometry();
              if (cg) s.facing = cg.caretX < s.x + s.spriteW * 0.5 ? -1 : 1;
              const silenceMs = now - Math.max(s.lastKeyAt, s.ledgeSatAt);
              if ((!s.composerFocused && silenceMs > 2600) || silenceMs > 5600) leavePerch();
            } else if (now >= s.stateUntil) {
              leavePerch();
            }
          }
        } else if (s.behavior === 'climb') {
          const tClimb = Math.min(1, (now - s.climbStartedAt) / 620);
          const ease = 1 - Math.pow(1 - tClimb, 3);
          s.x = s.climbStartX + (s.perchX - s.climbStartX) * ease;
          s.y = s.climbStartY + (s.perchY - s.climbStartY) * ease - Math.sin(tClimb * Math.PI) * 14;
          if (tClimb >= 1) {
            s.x = s.perchX;
            s.y = s.perchY;
            s.squashX = 1.1;
            s.squashY = 0.9;
            s.ledgeSatAt = now;
            const typingNow = s.perchKind === 'composer' && (s.composerFocused || now - s.lastKeyAt < 8000);
            setBehaviorState(
              'ledgeSit',
              typingNow ? 60000 : s.perchSleep ? 14000 + Math.random() * 8000 : 7000 + Math.random() * 7000
            );
            // Sometimes use one of the model's own seated animations (e.g. "Sitting Talking").
            const seated = emotesRef.current.filter((m) => m.seated && m.random);
            if (pendingPerchClipRef.current) {
              s.perchClip = pendingPerchClipRef.current;
              pendingPerchClipRef.current = '';
              const picked = emotesRef.current.find((m) => m.id === s.perchClip);
              if (picked) speak(picked.key);
              s.stateUntil = now + 16000;
            } else if (!typingNow && !s.perchSleep && seated.length && Math.random() < 0.5) {
              s.perchClip = seated[Math.floor(Math.random() * seated.length)].id;
            }
          }
        } else if (s.behavior === 'approachComposer') {
          const geo = getPerchGeometry(s.perchKind);
          if (!geo) {
            s.perchSleep = false;
            setBehaviorState('idle', 1600);
          } else {
            s.perchX = geo.perchX;
            s.perchY = geo.perchY;
            s.targetX = Math.max(bounds.minX, Math.min(bounds.maxX, geo.perchX));
            s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, geo.perchY + 34));
          }
        } else if (
          !s.reducedMotion &&
          now - s.pointerMovedAt < 2500 &&
          (s.behavior === 'idle' || s.behavior === 'sit' || s.behavior === 'curious')
        ) {
          const dist = Math.hypot(s.pointerX - eyeCenterX, s.pointerY - eyeCenterY);
          if (dist < 220 && dist > 38) {
            s.facing = s.pointerX >= eyeCenterX ? 1 : -1;
            if (
              now - s.lastCursorApproachAt > 17000 / freq &&
              dist > 88 &&
              Math.random() < 0.016 * freq
            ) {
              s.lastCursorApproachAt = now;
              s.targetX = Math.max(
                bounds.minX,
                Math.min(bounds.maxX, s.pointerX - s.spriteW * 0.5 + (s.pointerX > eyeCenterX ? -54 : 54))
              );
              s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, s.pointerY - s.spriteH * 0.5));
              setBehaviorState('walk', 2400);
            }
          }
        }

        // Never rest on top of a button / input (e.g. Translate page Pause/Stop): step aside.
        // Not right after the user dragged or tapped her, and never on the chat box perch
        // (sitting on the message box is the designed spot).
        if (
          !s.falling &&
          now - lastAvoidCheckAt > 600 &&
          now - s.lastInteractionAt > 5000 &&
          !miniGameRef.current.active &&
          !wheelOpenRef.current &&
          now >= userEmoteUntilRef.current &&
          (s.behavior === 'idle' ||
            s.behavior === 'sit' ||
            s.behavior === 'sleep' ||
            s.behavior === 'yawn' ||
            s.behavior === 'curious' ||
            (s.behavior === 'edgePeek' && Math.abs(s.targetX - s.x) < 10 && Math.abs(s.targetY - s.y) < 10) ||
            s.behavior === 'wave' ||
            s.behavior === 'excited' ||
            s.behavior === 'emotion' ||
            (s.behavior === 'emote' && !(s.emoteMove > 0)) ||
            // The chat box and the tab bar are designed seats (legs hang over their edge).
            (s.behavior === 'ledgeSit' && s.perchKind !== 'composer' && s.perchKind !== 'dock'))
        ) {
          lastAvoidCheckAt = now;
          if (coversControl(s.x, s.y)) {
            if (s.behavior === 'ledgeSit') {
              leavePerch();
            } else {
              const spot = findFreeSpot(bounds);
              if (spot) {
                s.targetX = spot.x;
                s.targetY = spot.y;
                setBehaviorState('walk', 2600);
              }
            }
          }
        }

        if (!s.falling && s.behavior !== 'ledgeSit' && s.behavior !== 'climb' && now >= s.stateUntil) {
          if (s.behavior === 'yawn') {
            // Naps happen only while sitting on a perch — never lying in the middle of the screen.
            if (!goToPerch(true)) setBehaviorState('idle', 2400);
          } else if (s.behavior === 'approachComposer') {
            s.climbStartX = s.x;
            s.climbStartY = s.y;
            s.climbStartedAt = now;
            setBehaviorState('climb', 900);
          } else {
            chooseNextAutonomousAction(now);
          }
        }

        if (
          s.behavior === 'walk' ||
          s.behavior === 'run' ||
          s.behavior === 'approachComposer' ||
          s.behavior === 'edgePeek' ||
          (s.behavior === 'emote' && s.emoteMove > 0 && !s.falling)
        ) {
          const dx = s.targetX - s.x;
          const dy = s.targetY - s.y;
          const dist = Math.hypot(dx, dy);

          if (dist < 6) {
            s.vx *= Math.max(0, 1 - dt * 12);
            s.vy *= Math.max(0, 1 - dt * 12);
            if (s.behavior === 'approachComposer') {
              s.climbStartX = s.x;
              s.climbStartY = s.y;
              s.climbStartedAt = now;
              setBehaviorState('climb', 900);
            } else if (s.behavior === 'edgePeek') {
              s.facing = s.peekSide === 'left' ? 1 : -1;
            } else if (s.behavior === 'emote') {
              // Reached the spot: keep roaming to another one until the animation time is over.
              pickRoamTarget(s, s.y);
            } else if (now < s.stateUntil - 600) {
              setBehaviorState('idle', 2400);
            }
          } else {
            const desiredDir: 1 | -1 = dx >= 0 ? 1 : -1;
            if (desiredDir !== s.facing && Math.abs(dx) > 12) {
              s.facing = desiredDir;
              s.turnPauseUntil = now + 85;
            }
            const fast = s.behavior === 'run' || s.behavior === 'approachComposer';
            const speedCap =
              s.behavior === 'emote'
                ? s.emoteSpeed || Math.max(30, Math.min(140, s.emoteMove * s.spriteH))
                : fast && s.runMove > 0
                  ? Math.max(95, Math.min(150, s.runMove * s.spriteH))
                  : fast
                    ? s.behavior === 'run'
                      ? 130
                      : 128
                    : s.walkMove > 0
                      ? Math.max(38, Math.min(90, s.walkMove * s.spriteH))
                      : 74;
            const slowFactor = s.behavior === 'emote' ? 1 : Math.min(1, dist / 28);
            const targetVx = now < s.turnPauseUntil ? 0 : (dx / dist) * speedCap * slowFactor;
            const targetVy = now < s.turnPauseUntil ? 0 : (dy / dist) * speedCap * slowFactor;
            const accel = Math.min(1, dt * 8);
            s.vx += (targetVx - s.vx) * accel;
            s.vy += (targetVy - s.vy) * accel;

            s.x += s.vx * dt;
            s.y += s.vy * dt;

            const actualSpeed = Math.hypot(s.vx, s.vy);
            s.gaitPhase += dt * (3.6 + actualSpeed * 0.088);
          }
        } else {
          s.vx *= Math.max(0, 1 - dt * 10);
          s.vy *= Math.max(0, 1 - dt * 10);
        }

        if (s.behavior === 'sleep' || (s.behavior === 'ledgeSit' && s.perchSleep)) {
          sleepTick += dt;
          if (sleepTick > 2.4) {
            sleepTick = 0;
            spawnParticle('Zzz');
          }
        } else {
          sleepTick = 0;
        }
      }

      const speed = Math.hypot(s.vx, s.vy);
      const isMoving =
        (s.behavior === 'walk' ||
          s.behavior === 'run' ||
          s.behavior === 'approachComposer' ||
          s.behavior === 'edgePeek' ||
          (s.behavior === 'emote' && s.emoteMove > 0)) &&
        speed > 8;

      const blinkAmt = isBlinking
        ? Math.sin(Math.min(1, Math.max(0, (s.blinkUntil - now) / 140)) * Math.PI)
        : 0;
      const isWinking = now < s.winkUntil;

      let desiredPupilX = 0;
      let desiredPupilY = 0;
      if (s.behavior === 'ledgeSit' && s.perchKind === 'composer' && s.composerFocused) {
        const dxCare = s.caretApproxX - eyeCenterX;
        desiredPupilX = Math.max(-1, Math.min(1, dxCare / 120));
        desiredPupilY = 0.65;
      } else if (hasLookTarget && s.behavior !== 'sleep' && s.behavior !== 'drag') {
        const dxPtr = s.pointerX - eyeCenterX;
        const dyPtr = s.pointerY - eyeCenterY;
        desiredPupilX = Math.max(-1, Math.min(1, dxPtr / 180));
        desiredPupilY = Math.max(-1, Math.min(1, dyPtr / 160));
      } else if (s.behavior === 'idle' && s.idlePoseIndex === 1) {
        desiredPupilX = 0.55 * s.facing;
        desiredPupilY = -0.2;
      } else if (s.behavior === 'curious') {
        desiredPupilX = 0.35 * s.facing;
        desiredPupilY = -0.15;
      }
      s.smoothPupilX += (desiredPupilX - s.smoothPupilX) * Math.min(1, dt * 14);
      s.smoothPupilY += (desiredPupilY - s.smoothPupilY) * Math.min(1, dt * 14);

      const breathe = Math.sin(ts * 0.0038);
      const degToRad = Math.PI / 180;
      let targetTurn = 0;
      let badgeMode: BadgeMode = 'none';

      const pose: BuddyPose = {
        ...DEFAULT_BUDDY_POSE,
        squashX: s.squashX,
        squashY: s.squashY * (1 + breathe * 0.012),
        headTilt: s.headTiltDeg * degToRad,
        headNod: s.smoothPupilY * 2.2 + breathe * 0.9,
        pupilX: s.smoothPupilX,
        pupilY: s.smoothPupilY,
        blinkL: blinkAmt,
        blinkR: isWinking ? 1 : blinkAmt,
        velX: s.vx,
        velY: s.vy,
        windTime: ts * 0.001,
      };

      if (s.behavior === 'drag') {
        const heldMs = now - s.dragStartedAt;
        const w = Math.sin(ts * 0.018);
        const comfy = heldMs > 1550;
        pose.expression = comfy ? 'pet' : 'flustered';
        badgeMode = comfy ? 'heart' : 'alert';
        pose.blushIntensity = comfy ? 0.95 : 0.85;
        pose.dragTilt = (s.dragTiltDeg * degToRad) * 0.85;
        pose.offsetY = w * 3;
        pose.legL = 0.22 + w * 0.24;
        pose.kneeL = 0.18;
        pose.legR = -0.22 - w * 0.24;
        pose.kneeR = 0.18;
        if (comfy) {
          pose.claspedHands = true;
        } else {
          pose.armL = -0.35 + w * 0.22;
          pose.armFlareL = 0.44;
          pose.elbowL = -0.35;
          pose.armR = -0.35 - w * 0.22;
          pose.armFlareR = 0.44;
          pose.elbowR = -0.35;
        }
        pose.velX = s.dragVx;
        pose.velY = s.dragVy;
        s.dragVx *= Math.max(0, 1 - dt * 10);
        s.dragVy *= Math.max(0, 1 - dt * 10);
        s.dragTiltDeg *= Math.max(0, 1 - dt * 7);
        pose.shadowOpacity = 0.08;
        pose.shadowScale = 0.55;
        targetTurn = Math.max(-0.32, Math.min(0.32, s.dragVx * 0.0005));
      } else if (isMoving) {
        const phase = ((s.gaitPhase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        const isFast = s.behavior === 'run' || s.behavior === 'approachComposer';
        const sinP = Math.sin(phase);
        const stepArc = Math.abs(sinP);

        targetTurn = s.facing * (isFast ? 0.62 : 0.48);

        const maxHip = isFast ? 0.66 : 0.44;
        const maxKnee = isFast ? 0.72 : 0.42;
        const armSwing = isFast ? 0.62 : 0.42;

        pose.legL = -sinP * maxHip;
        pose.legR = sinP * maxHip;
        pose.kneeL = Math.max(0.05, -Math.cos(phase - 0.22) * maxKnee);
        pose.kneeR = Math.max(0.05, Math.cos(phase - 0.22) * maxKnee);
        pose.footL = Math.sin(phase + 0.4) * (isFast ? 0.22 : 0.14);
        pose.footR = -Math.sin(phase + 0.4) * (isFast ? 0.22 : 0.14);

        pose.armL = sinP * armSwing;
        pose.elbowL = -0.22 - Math.max(0, sinP) * (isFast ? 0.48 : 0.22);
        pose.armR = -sinP * armSwing;
        pose.elbowR = -0.22 - Math.max(0, -sinP) * (isFast ? 0.48 : 0.22);

        pose.offsetY = -stepArc * (isFast ? 7.5 : 4.2);
        pose.bodyLean = s.facing * (isFast ? 0.14 : 0.06);
        pose.shadowScale = 1 - stepArc * 0.15;
        pose.expression = isFast ? 'happy' : 'neutral';
        if (isFast) badgeMode = 'sparks';
      } else if (s.behavior === 'climb') {
        const cPhase = ts * 0.016;
        const alt = Math.sin(cPhase);
        targetTurn = s.facing * 0.42;
        pose.expression = 'curious';
        pose.offsetY = Math.sin(ts * 0.022) * 3;
        pose.legL = -0.35 + alt * 0.35;
        pose.kneeL = 0.55 - alt * 0.25;
        pose.legR = -0.35 - alt * 0.35;
        pose.kneeR = 0.55 + alt * 0.25;
        pose.armFlareL = 1.6 + alt * 0.35;
        pose.armFlareR = 1.6 - alt * 0.35;
        pose.shadowOpacity = 0.1;
        pose.shadowScale = 0.65;
      } else if (s.behavior === 'ledgeSit' && s.perchSleep) {
        pose.sittingPose = true;
        pose.sleepingPose = true;
        pose.expression = 'sleeping';
        badgeMode = 'zzz';
        pose.shadowOpacity = 0;
      } else if (s.behavior === 'ledgeSit') {
        const silenceMs = now - Math.max(s.lastKeyAt, s.ledgeSatAt);
        const fastTyping = now < s.excitedFlashUntil;
        targetTurn = s.smoothPupilX * 0.24;
        pose.sittingPose = true;
        pose.armFlareL = 0.14;
        pose.armFlareR = 0.14;
        pose.kneeL = fastTyping ? 0.35 : 0.15;
        pose.kneeR = fastTyping ? -0.35 : -0.15;
        pose.shadowOpacity = 0.12;
        pose.shadowScale = 0.85;

        if (fastTyping) {
          pose.expression = 'excited';
          badgeMode = 'music';
          pose.offsetY = -Math.abs(Math.sin(ts * 0.014)) * 4.5;
        } else if (s.composerFocused && silenceMs > 1800) {
          pose.expression = 'curious';
          badgeMode = 'question';
          pose.headTilt += 0.12;
        } else if (s.composerFocused && silenceMs < 700) {
          pose.expression = 'curious';
          pose.headNod += 2;
          pose.headTilt += 0.06;
        } else {
          pose.expression = 'happy';
        }
      } else if (s.behavior === 'jump' || s.behavior === 'hopDown') {
        const phase =
          s.behavior === 'hopDown' ? 0.5 : Math.max(0, Math.min(1, ((s.stateUntil - now) % 640) / 640));
        const isCrouch = s.behavior === 'jump' && phase < 0.16;
        if (isCrouch) {
          pose.offsetY = 7;
          pose.squashX *= 1.1;
          pose.squashY *= 0.88;
        } else {
          pose.expression = s.falling && s.vy > 180 ? 'flustered' : 'happy';
          badgeMode = s.behavior === 'jump' ? 'sparks' : 'none';
          pose.offsetY = s.behavior === 'hopDown' ? 0 : -Math.sin(phase * Math.PI) * 26;
          pose.legL = -0.32;
          pose.kneeL = 0.42;
          pose.legR = 0.28;
          pose.kneeR = 0.36;
          pose.armFlareL = 1.25;
          pose.armFlareR = 1.25;
          pose.shadowOpacity = 0.14;
          pose.shadowScale = 0.65;
        }
      } else if (s.behavior === 'sit') {
        pose.sittingPose = true;
        pose.offsetY = 18;
        pose.claspedHands = true;
        pose.expression = mood === 'happy' || mood === 'affectionate' ? 'happy' : 'neutral';
        pose.shadowScale = 1.08;
      } else if (s.behavior === 'sleep') {
        pose.sleepingPose = true;
        pose.expression = 'sleeping';
        badgeMode = 'zzz';
        pose.shadowScale = 1.16;
      } else if (s.behavior === 'yawn') {
        pose.expression = 'yawn';
        pose.halfLid = 0.48;
        pose.armFlareR = 2.15;
        pose.armR = -0.2;
        pose.elbowR = -1.6;
        pose.squashY *= 1.03;
      } else if (s.behavior === 'wave') {
        const useClasped = Math.floor(ts / 1150) % 2 === 0;
        pose.expression = 'happy';
        pose.claspedHands = useClasped;
        badgeMode = useClasped ? 'sparks' : 'heart';
        if (!useClasped) {
          pose.armFlareR = 2.08 + Math.sin(ts * 0.014) * 0.26;
          pose.armR = 0;
          pose.elbowR = -0.35;
        }
        pose.headTilt = 0.04 + Math.sin(ts * 0.009) * 0.05;
      } else if (s.behavior === 'pet') {
        pose.expression = 'pet';
        badgeMode = 'heart';
        pose.blushIntensity = 0.96;
        pose.claspedHands = true;
        pose.headTilt = Math.sin(ts * 0.008) * 0.11;
      } else if (s.behavior === 'excited') {
        pose.expression = 'excited';
        badgeMode = 'music';
        pose.blushIntensity = 0.85;
        pose.offsetY = -Math.abs(Math.sin(ts * 0.012)) * 8;
        pose.armFlareL = 2.05;
        pose.armFlareR = 2.05;
        pose.elbowL = -0.25;
        pose.elbowR = -0.25;
      } else if (s.behavior === 'secret') {
        pose.expression = 'secret';
        badgeMode = 'star';
        pose.blushIntensity = 0.92;
        pose.claspedHands = true;
        pose.offsetY = -Math.abs(Math.sin(ts * 0.01)) * 6;
      } else if (s.behavior === 'emotion') {
        const vis = mapEmotionToVisual(s.activeEmotion);
        pose.expression = vis.expression;
        badgeMode = vis.badge;
        pose.blushIntensity =
          s.activeEmotion === 'love' || s.activeEmotion === 'flirt' || s.activeEmotion === 'blush'
            ? 0.98
            : 0.55;
        if (s.activeEmotion === 'excited' || s.activeEmotion === 'happy') {
          pose.offsetY = -Math.abs(Math.sin(ts * 0.01)) * 5;
        }
      } else if (s.behavior === 'edgePeek') {
        targetTurn = s.peekSide === 'left' ? 0.35 : -0.35;
        pose.expression = 'curious';
        badgeMode = 'sparks';
        pose.headTilt = s.peekSide === 'left' ? -0.14 : 0.14;
        pose.shadowOpacity = 0.06;
      } else if (s.behavior === 'curious') {
        pose.expression = 'curious';
        badgeMode = 'question';
        pose.claspedHands = true;
        pose.headTilt += 0.11;
      } else {
        targetTurn = s.smoothPupilX * 0.18;
        const mode = s.idlePoseIndex % 4;
        if (mode === 2) {
          pose.expression = 'happy';
          pose.claspedHands = true;
        } else if (mode === 3) {
          pose.headTilt += 0.08;
        }
      }

      if (now < s.emotionUntil && s.behavior !== 'drag' && s.behavior !== 'sleep' && !isMoving) {
        const vis = mapEmotionToVisual(s.activeEmotion);
        pose.expression = vis.expression;
        badgeMode = vis.badge;
      }

      const prevTurn = s.smoothYaw;
      s.smoothYaw += (targetTurn - s.smoothYaw) * Math.min(1, dt * 9);
      s.yawVel = (s.smoothYaw - prevTurn) / Math.max(0.004, dt);
      pose.turnRatio = s.smoothYaw;

      if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) {
        s.x = bounds.minX;
        s.y = bounds.maxY;
        s.vx = 0;
        s.vy = 0;
      }

      if (containerRef.current) {
        containerRef.current.style.transform = `translate3d(${Math.round(s.x)}px, ${Math.round(s.y)}px, 0)`;
      }
      if (glb3DRef.current) {
        const behaviorKey =
          s.behavior === 'ledgeSit' && s.perchSleep
            ? 'sleep'
            : s.behavior === 'emote'
              ? `emote:${s.emoteId}`
              : s.behavior === 'ledgeSit' && s.perchClip
                ? `ledgeSit@${s.perchClip}`
                : s.behavior;
        glb3DRef.current.applyPose(pose, badgeMode, behaviorKey);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const onVisibility = () => {
      if (!document.hidden) lastTs = performance.now();
    };
    document.addEventListener('visibilitychange', onVisibility);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      disposed = true;
      if (hopTimerId !== null) window.clearTimeout(hopTimerId);
      if (pauseTimerId !== null) window.clearTimeout(pauseTimerId);
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [
    isMounted,
    mood,
    getComposerGeometry,
    getPerchGeometry,
    setBehaviorState,
    spawnParticle,
    triggerSmartCompanionReaction,
    playEmote,
  ]);

  /** Opens the GTA-style animation wheel next to the buddy (only for models on the mate engine). */
  const openEmoteWheel = useCallback((): boolean => {
    const list = emotesRef.current;
    if (!list.length) return false;
    const s = simRef.current;
    s.lastInteractionAt = Date.now();
    setWheel({
      x: s.x + s.spriteW * 0.5,
      y: s.y + s.spriteH * 0.5,
      items: list.map((m) => ({ id: m.id, label: m.label })),
    });
    return true;
  }, []);

  const pickEmoteFromWheel = useCallback(
    (id: string) => {
      setWheel(null);
      const meta = emotesRef.current.find((m) => m.id === id);
      if (!meta) return;
      const s = simRef.current;
      s.lastInteractionAt = Date.now();
      if (meta.seated && s.behavior !== 'ledgeSit') {
        // Seated animation: walk to a perch and play it there (never sitting mid-screen).
        const kinds = [...PERCH_KINDS].sort(() => Math.random() - 0.5);
        for (const kind of kinds) {
          s.perchFrac = 0.12 + Math.random() * 0.76;
          const geo = getPerchGeometry(kind, true);
          if (!geo) continue;
          const b = getViewportBounds(s.spriteW, s.spriteH);
          s.perchKind = kind;
          s.perchSleep = false;
          s.perchX = geo.perchX;
          s.perchY = geo.perchY;
          s.targetX = Math.max(b.minX, Math.min(b.maxX, geo.perchX));
          s.targetY = Math.max(b.minY, Math.min(b.maxY, geo.perchY + 34));
          setBehaviorState('approachComposer', 7000);
          pendingPerchClipRef.current = meta.id;
          return;
        }
        // No perch on this screen — she only ever sits on the real perches, never mid-screen.
        showBubble('No place to sit here~ open a chat and try again!', 2600);
        return;
      }
      if (playEmote(meta, true)) speak(meta.key);
    },
    [getPerchGeometry, playEmote, setBehaviorState, showBubble, speak]
  );

  const triggerPetReaction = useCallback(() => {
    const newCount = incrementBuddyPetCount();
    setMood('affectionate');
    if (newCount > 0 && newCount % 10 === 0) {
      setBehaviorState('secret', 2800);
      spawnParticle('★');
    } else {
      setBehaviorState('pet', 2400);
      spawnParticle('♥');
    }
    void triggerSmartCompanionReaction('pet', newCount);
  }, [setBehaviorState, spawnParticle, triggerSmartCompanionReaction]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.stopPropagation();

    const s = simRef.current;
    s.lastInteractionAt = Date.now();
    s.falling = false;

    const rect = e.currentTarget.getBoundingClientRect();
    const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
    const inHeadZone = relY <= 0.5;

    const d = dragRef.current;
    d.active = true;
    d.pointerId = e.pointerId;
    d.startX = e.clientX;
    d.startY = e.clientY;
    d.startSpriteX = s.x;
    d.startSpriteY = s.y;
    d.lastClientX = e.clientX;
    d.movedDistance = 0;
    d.headZone = inHeadZone;
    d.headRubDistance = 0;
    d.headLastDx = 0;
    d.headDirChanges = 0;
    d.petTriggered = false;
    d.wheelOpened = false;

    // Long press (holding still) opens the animation wheel; any drag cancels it. Models without
    // animations (legacy renderer) keep the old affectionate pet reaction.
    if (d.longPressTimer !== null) window.clearTimeout(d.longPressTimer);
    d.longPressTimer = window.setTimeout(() => {
      const cur = dragRef.current;
      cur.longPressTimer = null;
      if (!cur.active || cur.petTriggered || cur.movedDistance > WHEEL_MOVE_TOLERANCE_PX) return;
      if (simRef.current.behavior === 'drag') return;
      if (openEmoteWheel()) {
        cur.wheelOpened = true;
      } else {
        cur.petTriggered = true;
        triggerPetReaction();
      }
    }, WHEEL_LONG_PRESS_MS);

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handlePointerMoveOnBuddy = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d.active || d.pointerId !== e.pointerId) return;

    const s = simRef.current;
    const dxTotal = e.clientX - d.startX;
    const dyTotal = e.clientY - d.startY;
    const dist = Math.hypot(dxTotal, dyTotal);
    const stepDx = e.clientX - d.lastClientX;
    d.lastClientX = e.clientX;
    if (d.wheelOpened) {
      // Finger still down after the long press: slide onto a number (GTA style).
      wheelRef.current?.hover(e.clientX, e.clientY);
      return;
    }
    d.movedDistance = Math.max(d.movedDistance, dist);

    if (d.movedDistance > WHEEL_MOVE_TOLERANCE_PX && d.longPressTimer !== null) {
      window.clearTimeout(d.longPressTimer);
      d.longPressTimer = null;
    }

    if (d.headZone && !d.petTriggered && Math.abs(dyTotal) < 22 && dist < 34) {
      d.headRubDistance += Math.abs(stepDx);
      if (Math.abs(stepDx) > 1.5) {
        const sign = stepDx > 0 ? 1 : -1;
        if (d.headLastDx !== 0 && sign !== d.headLastDx) d.headDirChanges += 1;
        d.headLastDx = sign;
      }
      if (d.headRubDistance >= 26 && (d.headDirChanges >= 1 || d.headRubDistance >= 42)) {
        d.petTriggered = true;
        triggerPetReaction();
      }
      return;
    }

    if (d.petTriggered && Math.abs(dyTotal) < 28 && dist < 42) {
      if (Math.random() < 0.08) spawnParticle('♥');
      return;
    }

    if (d.movedDistance > 10) {
      if (s.behavior !== 'drag') {
        s.dragStartedAt = Date.now();
        setBehaviorState('drag', 60000);
      }
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      const nextX = Math.max(bounds.minX, Math.min(bounds.maxX, d.startSpriteX + dxTotal));
      const nextY = Math.max(bounds.minY, Math.min(bounds.maxY, d.startSpriteY + dyTotal));
      s.dragVx = (nextX - s.x) * 45;
      s.dragVy = (nextY - s.y) * 45;
      s.x = nextX;
      s.y = nextY;
      s.targetX = s.x;
      s.targetY = s.y;
      s.dragTiltDeg = Math.max(-20, Math.min(20, -stepDx * 1.6));
      if (Math.abs(stepDx) > 2) s.facing = stepDx >= 0 ? 1 : -1;
    }
  };

  const finishPointerInteraction = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d.active || d.pointerId !== e.pointerId) return;

    d.active = false;
    d.pointerId = null;
    if (d.longPressTimer !== null) {
      window.clearTimeout(d.longPressTimer);
      d.longPressTimer = null;
    }
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    const s = simRef.current;
    s.dragTiltDeg = 0;

    if (d.wheelOpened) {
      d.wheelOpened = false;
      if (e.type === 'pointerup') wheelRef.current?.release(e.clientX, e.clientY);
      return;
    }
    if (d.petTriggered) return;

    if (d.movedDistance > 10) {
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      // Dropped on a perch (chat box, tab bar, "Chats" title, search box) → sit there.
      // (spots can be close together, e.g. the "Calls" title and the search box under it → nearest one wins)
      const dropCands: { kind: PerchKind; dist: number; width0: NonNullable<ReturnType<typeof getPerchGeometry>> }[] = [];
      for (const kind of PERCH_KINDS) {
        const width0 = getPerchGeometry(kind, true);
        if (!width0) continue;
        const reachableY = Math.max(bounds.minY, Math.min(bounds.maxY, width0.perchY));
        // (near the top the sprite is clamped while dragging, so ties are broken by where the finger is)
        const dist = Math.abs(s.y - reachableY) + Math.abs(e.clientY - (width0.perchY + s.spriteH * 0.55)) * 0.01;
        if (Math.abs(s.y - reachableY) >= 42 || s.x + s.spriteW * 0.5 < width0.left || s.x + s.spriteW * 0.5 > width0.right) continue;
        dropCands.push({ kind, dist, width0 });
      }
      dropCands.sort((a, b) => a.dist - b.dist);
      for (const { kind, width0 } of dropCands) {
        const span = Math.max(1, width0.right - width0.left - 16 - s.spriteW);
        s.perchFrac = Math.max(0, Math.min(1, (s.x - width0.left - 8) / span));
        const geo = getPerchGeometry(kind, true);
        if (!geo) continue;
        s.perchKind = kind;
        s.perchSleep = false;
        s.x = geo.perchX;
        s.y = geo.perchY;
        s.ledgeSatAt = Date.now();
        setBehaviorState('ledgeSit', 9000);
        spawnParticle('✨');
        return;
      }
      s.falling = true;
      s.vy = 40;
      s.fallTargetY = Math.min(bounds.maxY, Math.max(s.y, bounds.maxY - Math.random() * 48));
      setBehaviorState('hopDown', 1200);
      return;
    }

    if (miniGameRef.current.active) {
      setMiniGame((prev) => (prev.active ? { ...prev, score: prev.score + 1 } : prev));
      setBehaviorState('jump', 1200);
      spawnParticle('★');
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      s.targetX = bounds.minX + Math.random() * (bounds.maxX - bounds.minX);
      s.targetY = bounds.minY + Math.random() * (bounds.maxY - bounds.minY);
      window.setTimeout(() => {
        if (miniGameRef.current.active) setBehaviorState('run', 1800);
      }, 280);
      return;
    }

    const now = Date.now();
    if (glbStatus === 'error' || hasFailedAllCandidates) {
      recoverModelNow(true);
    }
    // PC: triple click opens the animation wheel.
    if (e.pointerType === 'mouse' && e.type === 'pointerup') {
      s.mouseClickCount = now - s.lastMouseClickAt < TRIPLE_CLICK_GAP_MS ? s.mouseClickCount + 1 : 1;
      s.lastMouseClickAt = now;
      if (s.mouseClickCount >= 3 && emotesRef.current.length) {
        s.mouseClickCount = 0;
        s.rapidTapCount = 0;
        if (s.behavior === 'jump') setBehaviorState('idle', 2400);
        openEmoteWheel();
        return;
      }
    }
    const gap = now - s.lastTapAt;
    s.lastTapAt = now;
    s.rapidTapCount = gap < 1800 ? s.rapidTapCount + 1 : 1;

    if (s.rapidTapCount >= 5) {
      const cycle: BehaviorState[] = ['curious', 'jump', 'excited', 'secret'];
      const chosen = cycle[s.rapidTapCount % cycle.length];
      setMood(chosen === 'secret' ? 'affectionate' : 'curious');
      setBehaviorState(chosen, 2200);
      spawnParticle(chosen === 'secret' ? '★' : '💕');
      void triggerSmartCompanionReaction('rapidTap');
    } else if (gap < 340 && s.rapidTapCount >= 2) {
      s.squashX = 1.14;
      s.squashY = 0.86;
      s.winkUntil = now + 420;
      setMood('happy');
      setBehaviorState('jump', 1900);
      spawnParticle('✨');
      void triggerSmartCompanionReaction('doubleTap');
    } else if (d.headZone) {
      triggerPetReaction();
      speak(VOICE_TAP_KEY, false);
    } else {
      const pick: BehaviorState =
        Math.random() < 0.4 ? 'wave' : Math.random() < 0.72 ? 'curious' : 'excited';
      if (pick === 'wave') s.winkUntil = now + 380;
      setMood('affectionate');
      setBehaviorState(pick, 2200);
      spawnParticle(pick === 'curious' ? '?' : '♥');
      speak(VOICE_TAP_KEY, false);
      void triggerSmartCompanionReaction('tap');
    }
  };

  if (!isMounted) return null;

  const s = simRef.current;

  return (
    <div
      className={`fixed inset-0 pointer-events-none z-[42] overflow-hidden select-none ${
        suspended ? 'invisible' : ''
      }`}
      aria-hidden={suspended}
      aria-live="off"
    >
      {isVisible && wheel && (
        <BuddyEmoteWheel
          ref={wheelRef}
          items={wheel.items}
          anchorX={wheel.x}
          anchorY={wheel.y}
          onPick={pickEmoteFromWheel}
          onClose={() => setWheel(null)}
        />
      )}

      {miniGame.active && (
        <div className="pointer-events-none fixed top-16 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-xl bg-white/95 dark:bg-[#202C33]/95 border border-slate-200 dark:border-slate-700 shadow-lg text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-3 tabular-nums">
          <span>Catch Buddy</span>
          <span className="text-[#00A884]">Score: {miniGame.score}</span>
          <span className="text-slate-500 dark:text-slate-400">{miniGame.secondsLeft}s</span>
        </div>
      )}

      <div
        ref={containerRef}
        style={{
          width: `${s.spriteW}px`,
          height: `${s.spriteH}px`,
          transform: `translate3d(${Math.round(s.x)}px, ${Math.round(s.y)}px, 0)`,
          willChange: 'transform',
        }}
        className="fixed left-0 top-0 pointer-events-none"
      >
        {speech && (
          <div className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-10 w-max max-w-[196px] px-2.5 py-1.5 rounded-xl bg-white/95 dark:bg-[#202C33]/95 text-slate-800 dark:text-slate-100 border border-slate-200/90 dark:border-slate-700/90 shadow-md text-[11px] font-medium leading-tight text-center whitespace-normal break-words">
            {speech}
          </div>
        )}

        {particles.map((pt) => (
          <span
            key={pt.id}
            style={{ transform: `translate3d(${pt.offsetX}px, 0, 0)` }}
            className="pointer-events-none absolute -top-3 left-1/2 text-xs font-bold text-[#00A884] dark:text-emerald-300 animate-bounce drop-shadow-sm"
          >
            {pt.text}
          </span>
        ))}

        {glbStatus !== 'error' ? (
          <GlbErrorBoundary key={`${activeModelUrl}#${retryTick}`} onError={handleModelFailure}>
            <Suspense fallback={null}>
              <div
                className={
                  glbStatus === 'ready'
                    ? 'w-full h-full pointer-events-none'
                    : 'w-full h-full opacity-0 pointer-events-none'
                }
              >
                {legacyModelUrl === activeModelUrl ? (
                  <LazyChitandaGlbMate
                    key={`legacy:${activeModelUrl}#${retryTick}`}
                    ref={glb3DRef}
                    modelUrl={activeModelUrl}
                    paused={!isVisible}
                    onReady={(report) => {
                      autoRetryCountRef.current = 0;
                      mateRetryCountRef.current = 0;
                      sitClipSeatRef.current = Boolean(report.sitClip);
                      sitSeatRatioRef.current = 0.94;
                      sitTopRatioRef.current = 0.1;
                      composerGeoCacheRef.current.at = 0;
                      setGlbStatus('ready');
                    }}
                    onFallbackRequired={handleModelFailure}
                  />
                ) : (
                  <LazyMateBuddy3D
                    key={`mate:${activeModelUrl}#${retryTick}`}
                    ref={glb3DRef}
                    modelUrl={activeModelUrl}
                    paused={!isVisible}
                    onReady={(report) => {
                      autoRetryCountRef.current = 0;
                      mateRetryCountRef.current = 0;
                      sitClipSeatRef.current = Boolean(report.sitClip);
                      sitSeatRatioRef.current = report.seatRatio ?? 0.94;
                      sitTopRatioRef.current = report.sitTopRatio ?? 0.1;
                      composerGeoCacheRef.current.at = 0;
                      setGlbStatus('ready');
                    }}
                    onFallbackRequired={handleMateFailure}
                    animConfig={activeAnimConfig}
                    sharedClipsUrl={emoteSettings.sharedClipsUrl || undefined}
                    onEmotes={handleEmotes}
                  />
                )}
              </div>
            </Suspense>
          </GlbErrorBoundary>
        ) : (
          <div className="w-full h-full pointer-events-none flex items-end justify-center pb-1.5">
            <div
              className={`relative rounded-full shadow-lg ring-2 ring-white/95 dark:ring-slate-800/95 bg-white dark:bg-slate-900 overflow-visible transition-transform duration-300 ${
                speech ? 'scale-105' : isLedgeSitting ? 'translate-y-0.5' : 'scale-100'
              }`}
              style={{
                width: `${Math.max(52, Math.min(82, Math.round(Math.min(s.spriteW, s.spriteH) * 0.72)))}px`,
                height: `${Math.max(52, Math.min(82, Math.round(Math.min(s.spriteW, s.spriteH) * 0.72)))}px`,
              }}
            >
              <img
                src="/buddy/avatar.jpg"
                alt="P2P Buddy"
                draggable={false}
                className="w-full h-full rounded-full object-cover select-none"
              />
              <span
                className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-[#00A884] ring-2 ring-white dark:ring-slate-900"
                aria-hidden="true"
              />
            </div>
          </div>
        )}

        {/* Direct interaction hitbox — only mounted while visibly rendered so no invisible cursor-grab box can linger */}
        {isVisible && glbStatus !== 'loading' && (
          <div
            role="button"
            data-no-tab-swipe="true"
            tabIndex={0}
            aria-label="Buddy — tap, pet, drag around, or long-press (triple-click on PC) for animations"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMoveOnBuddy}
            onPointerUp={finishPointerInteraction}
            onPointerCancel={finishPointerInteraction}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                simRef.current.winkUntil = Date.now() + 450;
                setBehaviorState('wave', 2000);
                speak(VOICE_TAP_KEY, false);
                void triggerSmartCompanionReaction('tap');
              }
            }}
            style={{ touchAction: 'none' }}
            className={`pointer-events-auto absolute top-0 left-0 right-0 ${
              isLedgeSitting ? 'h-[68%]' : 'h-full'
            } cursor-grab active:cursor-grabbing focus:outline-none focus-visible:ring-2 focus-visible:ring-[#00A884] rounded-2xl`}
          />
        )}
      </div>
    </div>
  );
}
