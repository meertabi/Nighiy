/**
 * MateBuddy3D — the "desktop mate" engine for the P2P buddy, rewritten for the web.
 *
 * Inspired by desktop-mate apps (Mate-Engine / Desktop Mate): ONE animation library + ONE
 * behaviour brain drive ANY avatar. Admins just upload a .vrm (or a humanoid .glb) and it
 * walks, runs, sits on the chat box, waves, dances, sleeps, reacts to petting, hangs when
 * dragged, follows your cursor / finger with its head + eyes, blinks, shows emotions and has
 * hair / skirt physics — no per-model animation or code work.
 *
 * Drop-in replacement for ChitandaGlbMate: same props + BuddyMateHandle.applyPose() API.
 */
import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { isMediaFocusActive } from '../lib/mediaFocus.ts';
import * as THREE from 'three';
import { isPerfLite, isWeakDevice, shouldYieldToScroll } from '../lib/perf.ts';
import { isAndroidWebViewEnv, loadMateAvatar, MATE_TARGET_HEIGHT, type MateAvatar } from '../lib/mate/mateAvatar.ts';
import {
  bindMateClip,
  loadMateClips,
  loadSharedEmoteClips,
  defaultEmoteMode,
  emoteKey,
  trimTurnaround,
  WALK_CLIP_RE,
  type BuddyAnimConfig,
  type MateClipData,
  type MateEmoteMeta,
} from '../lib/mate/mateClips.ts';
import { DEFAULT_BUDDY_POSE, type BadgeMode, type BuddyMateHandle, type BuddyPose } from '../types/buddy.ts';
import type { GlbModelReport } from './ChitandaGlbMate.tsx';

export interface MateBuddy3DProps {
  modelUrl?: string;
  paused?: boolean;
  onReady?: (report: GlbModelReport) => void;
  onFallbackRequired?: (reason: string) => void;
  className?: string;
  /** Use the animations embedded in the model file (default true). */
  useOwnClips?: boolean;
  /** The admin's animation settings for this model (walk / run / sit clips, mode per animation). */
  animConfig?: BuddyAnimConfig;
  /** Animations the admin shared with every model (/buddy/shared-clips.json?v=…). */
  sharedClipsUrl?: string;
  /**
   * Emote list (own → shared → base, 'off' ones left out) once known; play one with behavior
   * `emote:<id>`. `roles` = forward speed (sprite heights / s) of the chosen walk / run clips.
   */
  onEmotes?: (emotes: MateEmoteMeta[], roles: MateRoleInfo) => void;
}

/** Forward speed of the walk / run clips the admin picked for this model (0 = default clip). */
export interface MateRoleInfo {
  walkMove: number;
  runMove: number;
}

/** Base emotes from the shared library that every model can do (shown in the emote wheel). */
const BASE_EMOTES: Array<[string, string]> = [
  ['wave', 'Wave'],
  ['bow', 'Bow'],
  ['clap', 'Clap'],
  ['laugh', 'Laugh'],
  ['danceHipHop', 'Hip-hop dance'],
  ['danceDisco', 'Disco dance'],
  ['backflip', 'Backflip'],
  ['bashful', 'Shy'],
  ['surprised', 'Surprised'],
  ['thinking', 'Thinking'],
  ['shrug', 'Shrug'],
  ['waveBoth', 'Big wave'],
];

/** Where the seat (hips) sits inside the sprite while sitting on the chat box (0 = top, 1 = bottom). */
export const MATE_SEAT_RATIO = 0.66;

const CAM_FOV = 27;
const CAM_DIST = 4.15;
const CAM_Y = 0.82;
const VIS_H = 2 * CAM_DIST * Math.tan(THREE.MathUtils.degToRad(CAM_FOV / 2));

function isSoftwareWebGLContext(gl: WebGLRenderingContext | WebGL2RenderingContext | null): boolean {
  if (!gl) return true;
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 60);
    g.addColorStop(0, 'rgba(10, 16, 26, 0.85)');
    g.addColorStop(0.55, 'rgba(10, 16, 26, 0.35)');
    g.addColorStop(1, 'rgba(10, 16, 26, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface ClipChoice {
  id: string;
  loop: boolean;
  speed: number;
  fade: number;
  /** start offset in seconds */
  from?: number;
}

const IDLE_POOL: Array<[string, number]> = [
  ['idle', 5],
  ['idleShift', 3],
  ['idleHappy', 2],
  ['armsCrossed', 1],
  ['thinking', 1],
];
const EXCITED_POOL = ['danceHipHop', 'clap', 'waveBoth', 'happy', 'danceDisco'];

function weightedPick(pool: Array<[string, number]>, avoid?: string): string {
  const list = pool.filter(([id]) => id !== avoid);
  const total = list.reduce((s, [, w]) => s + w, 0);
  let r = Math.random() * total;
  for (const [id, w] of list) {
    r -= w;
    if (r <= 0) return id;
  }
  return list[0][0];
}

function emotionClip(expr: string): string {
  switch (expr) {
    case 'love':
    case 'flirt':
    case 'blush':
    case 'pet':
      return 'bashful';
    case 'happy':
      return 'laugh';
    case 'excited':
      return 'clap';
    case 'sad':
    case 'cry':
      return 'facepalm';
    case 'angry':
      return 'shakeNo';
    case 'pout':
      return 'armsCrossed';
    case 'curious':
      return 'thinking';
    case 'yawn':
    case 'sleeping':
      return 'stretch';
    default:
      return 'happy';
  }
}

type ExprTargets = Record<'happy' | 'angry' | 'sad' | 'surprised' | 'relaxed' | 'aa', number>;
function faceFor(expr: string): ExprTargets {
  const f: ExprTargets = { happy: 0, angry: 0, sad: 0, surprised: 0, relaxed: 0, aa: 0 };
  switch (expr) {
    case 'happy':
    case 'excited':
      f.happy = 0.85;
      break;
    case 'love':
    case 'pet':
    case 'flirt':
      f.happy = 0.6;
      f.relaxed = 0.3;
      break;
    case 'blush':
    case 'secret':
      f.relaxed = 0.55;
      f.happy = 0.25;
      break;
    case 'curious':
      f.surprised = 0.35;
      break;
    case 'sad':
      f.sad = 0.7;
      break;
    case 'cry':
      f.sad = 1;
      break;
    case 'angry':
      f.angry = 0.85;
      break;
    case 'pout':
      f.angry = 0.45;
      break;
    case 'flustered':
      f.surprised = 0.5;
      f.relaxed = 0.2;
      break;
    case 'yawn':
      f.aa = 0.85;
      break;
    default:
      break;
  }
  return f;
}

export const MateBuddy3D = forwardRef<BuddyMateHandle, MateBuddy3DProps>(function MateBuddy3D(
  {
    modelUrl = '/buddy/neziko.glb',
    paused = false,
    onReady,
    onFallbackRequired,
    className = '',
    useOwnClips = true,
    animConfig,
    sharedClipsUrl = '',
    onEmotes,
  },
  ref
) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const badgeSparksRef = useRef<HTMLDivElement | null>(null);
  const badgeQuestionRef = useRef<HTMLDivElement | null>(null);
  const badgeMusicRef = useRef<HTMLDivElement | null>(null);
  const badgeStarRef = useRef<HTMLDivElement | null>(null);
  const badgeAlertRef = useRef<HTMLDivElement | null>(null);
  const badgeHeartRef = useRef<HTMLDivElement | null>(null);
  const badgeZzzRef = useRef<HTMLDivElement | null>(null);
  const badgeAngryRef = useRef<HTMLDivElement | null>(null);
  const badgeTearRef = useRef<HTMLDivElement | null>(null);
  const badgeBlushRef = useRef<HTMLDivElement | null>(null);

  const poseRef = useRef<BuddyPose>({ ...DEFAULT_BUDDY_POSE });
  const behaviorRef = useRef<string>('idle');
  const badgeRef = useRef<BadgeMode>('none');
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onFallbackRef = useRef(onFallbackRequired);
  onFallbackRef.current = onFallbackRequired;
  const onEmotesRef = useRef(onEmotes);
  onEmotesRef.current = onEmotes;
  const emoteOptsRef = useRef({ useOwnClips, animConfig: animConfig || {}, sharedClipsUrl });
  emoteOptsRef.current = { useOwnClips, animConfig: animConfig || {}, sharedClipsUrl };
  const refreshEmotesRef = useRef<(() => void) | null>(null);
  const configKey = JSON.stringify(animConfig || {});
  useEffect(() => {
    refreshEmotesRef.current?.();
  }, [sharedClipsUrl, configKey, useOwnClips]);
  const lastBadgeRef = useRef<BadgeMode>('none');

  const syncBadges = (badgeMode: BadgeMode) => {
    if (lastBadgeRef.current === badgeMode) return;
    lastBadgeRef.current = badgeMode;
    const map: Record<Exclude<BadgeMode, 'none'>, React.RefObject<HTMLDivElement | null>> = {
      sparks: badgeSparksRef,
      question: badgeQuestionRef,
      music: badgeMusicRef,
      star: badgeStarRef,
      alert: badgeAlertRef,
      heart: badgeHeartRef,
      zzz: badgeZzzRef,
      angry: badgeAngryRef,
      tear: badgeTearRef,
      blush: badgeBlushRef,
    };
    (Object.keys(map) as Array<Exclude<BadgeMode, 'none'>>).forEach((k) => {
      const el = map[k].current;
      if (el) el.style.opacity = badgeMode === k ? '1' : '0';
    });
  };

  useImperativeHandle(
    ref,
    () => ({
      applyPose(pose: BuddyPose, badgeMode: BadgeMode = 'none', behavior?: string) {
        poseRef.current = pose;
        if (behavior) behaviorRef.current = behavior;
        badgeRef.current = badgeMode;
        syncBadges(badgeMode);
      },
    }),
    []
  );

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let disposed = false;
    let contextLost = false;
    let loadedReady = false;
    let contextLostTimer = 0;
    let frameId = 0;
    let renderer: THREE.WebGLRenderer | null = null;
    const liteGl = isPerfLite();
    const androidWebView = isAndroidWebViewEnv();
    // Weak phones and Android WebView: no antialiasing, 1x pixels, 30 fps. On a small buddy this
    // looks the same while cutting GPU memory and preventing context loss on heavier GLB models.
    const weakGl = liteGl || isWeakDevice() || androidWebView;

    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        premultipliedAlpha: false,
        preserveDrawingBuffer: true,
        antialias: !weakGl,
        powerPreference: 'high-performance',
      });
    } catch {
      try {
        renderer = new THREE.WebGLRenderer({
          alpha: true,
          premultipliedAlpha: false,
          preserveDrawingBuffer: true,
          antialias: false,
          powerPreference: 'default',
        });
      } catch (err) {
        console.warn('[buddy-3d] WebGL init failed:', err instanceof Error ? err.message : err);
        onFallbackRef.current?.('webgl_init_failed');
        return;
      }
    }
    const isSoftwareGl = isSoftwareWebGLContext(renderer.getContext());
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    const maxDpr = window.innerWidth < 640 ? 1.25 : 1.5;
    renderer.setPixelRatio(isSoftwareGl || weakGl ? 1 : Math.min(window.devicePixelRatio || 1, maxDpr));
    renderer.domElement.style.cssText = 'width:100%;height:100%;display:block;pointer-events:none';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scheduleLostFallback = () => {
      if (contextLostTimer) window.clearTimeout(contextLostTimer);
      if (document.visibilityState !== 'visible' || pausedRef.current) return;
      contextLostTimer = window.setTimeout(() => {
        contextLostTimer = 0;
        if (!disposed && contextLost && document.visibilityState === 'visible' && !pausedRef.current) {
          disposed = true;
          onFallbackRef.current?.('webgl_context_lost');
        }
      }, 3500);
    };
    const handleContextLost = (ev: Event) => {
      ev.preventDefault();
      contextLost = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      frameId = 0;
      scheduleLostFallback();
    };
    const safeRender = (): boolean => {
      if (disposed || contextLost || !renderer) return false;
      try {
        const gl = renderer.getContext();
        if (gl && gl.isContextLost()) {
          contextLost = true;
          scheduleLostFallback();
          return false;
        }
        renderer.render(scene, camera);
        return true;
      } catch (err) {
        console.warn('[buddy-3d] Render error:', err instanceof Error ? err.message : err);
        contextLost = true;
        scheduleLostFallback();
        return false;
      }
    };
    const handleContextRestored = () => {
      contextLost = false;
      if (contextLostTimer) {
        window.clearTimeout(contextLostTimer);
        contextLostTimer = 0;
      }
      if (!disposed && renderer) {
        updateSize();
        if (loadedReady && safeRender()) {
          tick();
        }
      }
    };
    const handleContextVis = () => {
      if (contextLost && document.visibilityState === 'visible') {
        scheduleLostFallback();
      }
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored, false);
    document.addEventListener('visibilitychange', handleContextVis);

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0xc7d2e8, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.55);
    key.position.set(1.2, 2.6, 3.4);
    scene.add(key);

    const camera = new THREE.PerspectiveCamera(CAM_FOV, 120 / 156, 0.1, 30);
    camera.position.set(0, CAM_Y, CAM_DIST);
    camera.lookAt(0, CAM_Y, 0);

    const updateSize = () => {
      if (!renderer) return;
      const rect = container.getBoundingClientRect();
      const w = Math.max(64, Math.round(rect.width || 120));
      const h = Math.max(80, Math.round(rect.height || 156));
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    updateSize();
    let lastW = Math.round(container.clientWidth || 120);
    let lastH = Math.round(container.clientHeight || 156);
    let resizeRaf = 0;
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const cr = entries[0]?.contentRect;
            if (cr) {
              const nw = Math.round(cr.width);
              const nh = Math.round(cr.height);
              if (nw === lastW && nh === lastH) return;
              lastW = nw;
              lastH = nh;
            }
            if (resizeRaf) cancelAnimationFrame(resizeRaf);
            resizeRaf = requestAnimationFrame(() => {
              resizeRaf = 0;
              if (!disposed) updateSize();
            });
          })
        : null;
    ro?.observe(container);

    const shadowTex = createContactShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(1.05, 0.72);
    const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.34 });
    const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
    shadowMesh.rotation.x = -Math.PI / 2;
    shadowMesh.position.set(0, 0.006, 0);
    scene.add(shadowMesh);

    const actor = new THREE.Group();
    scene.add(actor);

    // Look target (cursor / finger) for head + eyes.
    const lookTarget = new THREE.Object3D();
    lookTarget.position.set(0, 1.35, CAM_DIST);
    scene.add(lookTarget);
    const pointer = { x: 0, y: 0, active: false, lastMove: 0 };
    const onPointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (!rect.width) return;
      // Normalised offset of the pointer from the buddy's face, in "sprite sizes".
      const fx = rect.left + rect.width / 2;
      const fy = rect.top + rect.height * 0.28;
      pointer.x = THREE.MathUtils.clamp((e.clientX - fx) / (rect.width * 2.2), -1, 1);
      pointer.y = THREE.MathUtils.clamp((e.clientY - fy) / (rect.height * 2.2), -1, 1);
      pointer.active = true;
      pointer.lastMove = performance.now();
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerMove, { passive: true });

    let avatar: MateAvatar | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let clipData: Map<string, MateClipData> | null = null;
    const emoteMeta = new Map<string, MateEmoteMeta>();
    const actions = new Map<string, THREE.AnimationAction>();
    let current: { choice: ClipChoice; action: THREE.AnimationAction } | null = null;

    const getAction = (id: string): THREE.AnimationAction | null => {
      if (!avatar || !mixer || !clipData) return null;
      let a = actions.get(id);
      if (a) return a;
      const data = clipData.get(id);
      if (!data) return null;
      a = mixer.clipAction(bindMateClip(data, avatar.humanoid, avatar.metaVersion));
      actions.set(id, a);
      return a;
    };

    const play = (choice: ClipChoice) => {
      const action = getAction(choice.id) || getAction('idle');
      if (!action) return;
      if (current && current.action === action) {
        current.choice = choice;
        action.timeScale = choice.speed;
        return;
      }
      action.reset();
      action.setLoop(choice.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      action.clampWhenFinished = !choice.loop;
      action.timeScale = choice.speed;
      if (choice.from) action.time = choice.from;
      action.enabled = true;
      action.setEffectiveWeight(1);
      action.play();
      if (current) current.action.crossFadeTo(action, choice.fade, false);
      else action.fadeIn(0.01);
      current = { choice, action };
    };

    // ---- behaviour brain: map the buddy state machine onto the shared clip library ----
    let lastBehavior = '';
    let lastExpr = '';
    let idleClip = 'idle';
    let idleSwitchAt = 0;
    let excitedClip = 'danceHipHop';
    let perched = false;
    // Clips the admin chose for walking / hurrying / sitting on this model ('' = default library).
    const roles = { walk: '', run: '', sit: '', walkMove: 0, runMove: 0 };
    const PERCH_KEEP = new Set(['wave', 'curious', 'emotion', 'pet', 'excited', 'secret', 'yawn']);

    const choose = (behavior: string, pose: BuddyPose, badge: BadgeMode, now: number, sitEmote = ''): ClipChoice => {
      if (behavior.startsWith('emote:')) {
        const id = behavior.slice(6);
        // The sim decides how long an emote lasts; looping covers short clips.
        return { id: clipData?.has(id) ? id : 'happy', loop: true, speed: 1, fade: 0.3 };
      }
      if (sitEmote && (behavior === 'ledgeSit' || behavior === 'sit') && clipData?.has(sitEmote)) {
        return { id: sitEmote, loop: true, speed: 1, fade: 0.45 };
      }
      const has = (id: string) => Boolean(id && clipData?.has(id));
      switch (behavior) {
        case 'walk':
        case 'edgePeek':
          return { id: has(roles.walk) ? roles.walk : 'walk', loop: true, speed: 1, fade: 0.25 };
        case 'approachComposer':
        case 'run':
          // The admin's run clip if set; else a brisk walk (the default library has no run on purpose).
          if (has(roles.run)) return { id: roles.run, loop: true, speed: 1, fade: 0.2 };
          if (has(roles.walk)) return { id: roles.walk, loop: true, speed: 1.3, fade: 0.2 };
          return { id: 'walk', loop: true, speed: behavior === 'run' ? 1.6 : 1.45, fade: 0.2 };
        case 'climb':
        case 'jump':
        case 'hopDown':
          return { id: 'jump', loop: false, speed: behavior === 'climb' ? 1.35 : 1, fade: 0.12 };
        case 'sit':
        case 'ledgeSit':
          if (has(roles.sit)) return { id: roles.sit, loop: true, speed: 1, fade: 0.4 };
          return { id: 'sitIdle', loop: true, speed: badge === 'music' ? 1.6 : 1, fade: 0.35 };
        case 'sleep':
          return { id: has(roles.sit) ? roles.sit : 'sitIdle', loop: true, speed: 0.3, fade: 0.6 };
        case 'yawn':
          return { id: 'stretch', loop: false, speed: 1, fade: 0.3 };
        case 'wave':
          return { id: 'wave', loop: false, speed: 1.25, fade: 0.25, from: 0.2 };
        case 'curious':
          return { id: 'thinking', loop: true, speed: 1, fade: 0.35 };
        case 'pet':
          return { id: 'bashful', loop: false, speed: 1.3, fade: 0.3, from: 0.4 };
        case 'drag':
          return { id: 'drag', loop: true, speed: 1.2, fade: 0.15 };
        case 'excited':
          return { id: excitedClip, loop: true, speed: 1, fade: 0.3 };
        case 'secret':
          return { id: 'nod', loop: false, speed: 1, fade: 0.3 };
        case 'emotion':
          return { id: emotionClip(pose.expression), loop: false, speed: 1, fade: 0.3 };
        default: {
          if (now > idleSwitchAt) {
            idleClip = weightedPick(IDLE_POOL, idleClip);
            idleSwitchAt = now + 9000 + Math.random() * 7000;
          }
          return { id: idleClip, loop: true, speed: 1, fade: 0.6 };
        }
      }
    };

    // Smoothed face values
    const face: Record<string, number> = { happy: 0, angry: 0, sad: 0, surprised: 0, relaxed: 0, aa: 0, blink: 0 };
    let headYaw = 0;
    let headPitch = 0;
    let smoothYaw = 0;
    let sitOffset = 0;
    let lastTs = performance.now();
    let lastFrameTs = 0;
    let t = 0;
    const qTmp = new THREE.Quaternion();
    const eTmp = new THREE.Euler();
    const hipsWorld = new THREE.Vector3();
    const kneeWorld = new THREE.Vector3();
    const kneeWorld2 = new THREE.Vector3();

    const touched = new Map<THREE.Object3D, THREE.Quaternion>();
    const addRot = (bone: THREE.Object3D | null | undefined, x: number, y: number, z: number) => {
      if (!bone) return;
      if (!touched.has(bone)) touched.set(bone, bone.quaternion.clone());
      qTmp.setFromEuler(eTmp.set(x, y, z, 'XYZ'));
      bone.quaternion.multiply(qTmp);
    };

    const frame = (dt: number) => {
      if (!avatar || !mixer) return;
      t += dt;
      const now = performance.now();
      const pose = poseRef.current;
      // "ledgeSit@<clip>" = sit on a perch with a seated animation of the model.
      const fullBehavior = behaviorRef.current;
      const atIdx = fullBehavior.indexOf('@');
      const rawBehavior = atIdx >= 0 ? fullBehavior.slice(0, atIdx) : fullBehavior;
      const sitEmoteRaw = atIdx >= 0 ? fullBehavior.slice(atIdx + 1) : '';
      const badge = badgeRef.current;
      // Perched on the chat box: reactions (wave, curious, emotions…) happen while staying seated.
      if (rawBehavior === 'ledgeSit') perched = true;
      else if (!PERCH_KEEP.has(rawBehavior)) perched = false;
      const behavior = perched ? 'ledgeSit' : rawBehavior;
      const sitEmote = behavior === 'ledgeSit' && rawBehavior === 'ledgeSit' ? sitEmoteRaw : '';
      const behaviorKey = sitEmote ? `${behavior}@${sitEmote}` : behavior;
      const seatedWave = perched && rawBehavior === 'wave';

      if (behaviorKey !== lastBehavior || (behavior === 'emotion' && pose.expression !== lastExpr)) {
        if (behavior === 'excited' && lastBehavior !== 'excited') {
          excitedClip = EXCITED_POOL[Math.floor(Math.random() * EXCITED_POOL.length)];
        }
        if (lastBehavior === 'drag') avatar.resetPhysics();
        lastBehavior = behaviorKey;
        lastExpr = pose.expression;
        play(choose(behavior, pose, badge, now, sitEmote));
      } else if (!behavior || behavior === 'idle') {
        const c = choose('idle', pose, badge, now);
        if (!current || current.choice.id !== c.id) play(c);
      } else if ((behavior === 'ledgeSit' || behavior === 'sit') && !sitEmote) {
        const c = choose(behavior, pose, badge, now);
        if (current) current.action.timeScale = c.speed;
      }
      // Walk / run clips (admin roles, or a walking / running animation picked from the wheel):
      // match the steps to the real on-screen speed, within a natural range (no frantic legs).
      if (current && renderer) {
        const id = current.choice.id;
        const isEmote = behavior.startsWith('emote:');
        const mv =
          id === roles.run && !isEmote
            ? roles.runMove
            : id === roles.walk && !isEmote
              ? roles.walkMove
              : isEmote
                ? emoteMeta.get(id)?.move || 0
                : 0;
        const px = Math.hypot(pose.velX || 0, pose.velY || 0);
        const spriteH = renderer.domElement.clientHeight || 124;
        if (mv > 0.02 && px > 8) {
          const want = THREE.MathUtils.clamp(px / (mv * spriteH), 0.6, 1.35);
          current.action.timeScale += (want - current.action.timeScale) * Math.min(1, dt * 4);
        }
      }

      // Undo last frame's procedural layers, then let the mixer write the clip pose.
      // (The mixer skips writing values that did not change, so we must restore, not reset.)
      touched.forEach((q, n) => n.quaternion.copy(q));
      touched.clear();
      mixer.update(dt);

      const h = avatar.humanoid;
      const N = (b: Parameters<typeof h.getNormalizedBoneNode>[0]) => h.getNormalizedBoneNode(b);

      // ---- procedural layers (same for every model) ----
      const sleeping = behavior === 'sleep' || pose.sleepingPose;
      const ledge = behavior === 'ledgeSit';
      if (ledge && !sitEmote) {
        const sw = Math.sin(t * 4.2) * 0.12;
        addRot(N('leftUpperLeg'), sw * 0.5, 0, 0);
        addRot(N('rightUpperLeg'), -sw * 0.5, 0, 0);
        addRot(N('leftLowerLeg'), -sw, 0, 0);
        addRot(N('rightLowerLeg'), sw, 0, 0);
      }
      if (seatedWave) {
        const rU = N('rightUpperArm');
        const rL = N('rightLowerArm');
        if (rU) {
          if (!touched.has(rU)) touched.set(rU, rU.quaternion.clone());
          rU.quaternion.setFromEuler(eTmp.set(0, 0.25, -1.05, 'XYZ'));
        }
        if (rL) {
          if (!touched.has(rL)) touched.set(rL, rL.quaternion.clone());
          rL.quaternion.setFromEuler(eTmp.set(0, 0.35, -0.55 + Math.sin(t * 11) * 0.38, 'XYZ'));
        }
      }
      if (sleeping) {
        const doze = Math.sin(t * 1.4) * 0.03;
        addRot(N('neck'), 0.2 + doze, 0, 0.04);
        addRot(N('head'), 0.24 + doze, 0, 0.09);
        addRot(N('spine'), 0.12, 0, 0);
      }

      // Head + eyes follow the cursor / finger (desktop-mate style), else the sim gaze.
      const followPointer = pointer.active && now - pointer.lastMove < 6000;
      const lookable = !sleeping && behavior !== 'drag' && behavior !== 'jump' && behavior !== 'hopDown' && behavior !== 'climb';
      const facing = Math.cos(smoothYaw);
      const tgtYaw = lookable ? (followPointer ? pointer.x * 0.9 : pose.pupilX * 0.35) * Math.max(0.2, facing) : 0;
      const tgtPitch = lookable ? (followPointer ? pointer.y * 0.55 : pose.pupilY * 0.2) : 0;
      const k = Math.min(1, dt * 6);
      headYaw += (THREE.MathUtils.clamp(tgtYaw, -0.75, 0.75) - headYaw) * k;
      headPitch += (THREE.MathUtils.clamp(tgtPitch, -0.35, 0.4) - headPitch) * k;
      addRot(N('neck'), headPitch * 0.4, headYaw * 0.4, 0);
      addRot(N('head'), headPitch * 0.6 + pose.headNod * 0.004, headYaw * 0.6, pose.headTilt * 0.6);
      if (avatar.vrm?.lookAt) {
        lookTarget.position.set(
          actor.position.x + (followPointer ? pointer.x * 3.2 : pose.pupilX * 1.2),
          CAM_Y + 0.55 - (followPointer ? pointer.y * 2.6 : pose.pupilY),
          CAM_DIST
        );
      }

      // ---- face ----
      const ex = avatar.expressions;
      if (ex) {
        const ft = faceFor(sleeping ? 'sleeping' : pose.expression);
        const fk = Math.min(1, dt * 8);
        (Object.keys(ft) as Array<keyof ExprTargets>).forEach((name) => {
          face[name] += (ft[name] - face[name]) * fk;
        });
        const blinkTarget = sleeping ? 1 : face.happy > 0.5 ? 0 : Math.max(pose.blinkL, pose.blinkR) > 0.55 ? 1 : 0;
        face.blink += (blinkTarget - face.blink) * Math.min(1, dt * (blinkTarget > face.blink ? 30 : 18));
        const set = (name: string, v: number) => {
          if (ex.getExpression(name)) ex.setValue(name, v);
        };
        set('happy', face.happy);
        set('angry', face.angry);
        set('sad', face.sad);
        set('surprised', face.surprised);
        set('relaxed', face.relaxed);
        set('aa', face.aa);
        if (ex.getExpression('blink')) {
          set('blink', face.blink);
        } else {
          set('blinkLeft', face.blink);
          set('blinkRight', face.blink);
        }
      }

      // ---- placement inside the sprite ----
      const targetYaw = pose.turnRatio * 1.35;
      smoothYaw += (targetYaw - smoothYaw) * Math.min(1, dt * 10);

      // While sitting, slide the actor so the seat lands exactly on MATE_SEAT_RATIO of the sprite.
      let desiredSit = 0;
      const sittingNow = behavior === 'sit' || behavior === 'ledgeSit' || behavior === 'sleep';
      const hipsNode = N('hips');
      if (sittingNow && hipsNode) {
        avatar.root.updateMatrixWorld(true);
        hipsNode.getWorldPosition(hipsWorld);
        // Seat = underside of the thighs at the knees (thighs are level while sitting and point at
        // the viewer). Measured in SCREEN space so perspective is handled, then placed exactly on
        // MATE_SEAT_RATIO of the sprite = the top line of the box the buddy sits on.
        const want = CAM_Y + (0.5 - MATE_SEAT_RATIO) * VIS_H;
        desiredSit = want - (hipsWorld.y - actor.position.y + sitOffset - 0.05 * MATE_TARGET_HEIGHT);
        const kneeL = N('leftLowerLeg');
        const kneeR = N('rightLowerLeg');
        if (kneeL && kneeR) {
          kneeL.getWorldPosition(kneeWorld);
          kneeR.getWorldPosition(kneeWorld2);
          const knee = kneeWorld.y < kneeWorld2.y ? kneeWorld : kneeWorld2;
          // Only trust the knees when they really are near seat height (a proper sitting pose).
          if (Math.abs(hipsWorld.y - knee.y) < 0.16 * MATE_TARGET_HEIGHT) {
            const depth = Math.max(0.5, CAM_DIST - knee.z);
            knee.y -= 0.035 * MATE_TARGET_HEIGHT;
            knee.project(camera);
            const wantNdc = 1 - 2 * MATE_SEAT_RATIO;
            const visHAtDepth = 2 * depth * Math.tan(THREE.MathUtils.degToRad(CAM_FOV / 2));
            desiredSit = sitOffset + ((wantNdc - knee.y) / 2) * visHAtDepth;
          }
        }
      }
      if (Number.isFinite(desiredSit)) {
        desiredSit = THREE.MathUtils.clamp(desiredSit, -0.85, 0.85);
      } else {
        desiredSit = 0;
      }
      sitOffset += (desiredSit - sitOffset) * Math.min(1, dt * 7);
      if (!Number.isFinite(sitOffset)) sitOffset = 0;

      const safeOffX = Number.isFinite(pose.offsetX) ? pose.offsetX : 0;
      const safeOffY = Number.isFinite(pose.offsetY) ? pose.offsetY : 0;
      const safeYaw = Number.isFinite(smoothYaw) ? smoothYaw : 0;
      const safeHeadNod = Number.isFinite(pose.headNod) ? pose.headNod : 0;
      const safeTilt = Number.isFinite(pose.dragTilt) ? pose.dragTilt : 0;
      const safeLean = Number.isFinite(pose.bodyLean) ? pose.bodyLean : 0;
      const safeSqX = Number.isFinite(pose.squashX) && pose.squashX > 0.2 ? pose.squashX : 1;
      const safeSqY = Number.isFinite(pose.squashY) && pose.squashY > 0.2 ? pose.squashY : 1;

      actor.position.set(safeOffX * 0.005, -safeOffY * 0.0052 + sitOffset, 0);
      actor.rotation.set(safeHeadNod * 0.004, safeYaw, -(safeTilt + safeLean * 0.24), 'YXZ');
      actor.scale.set(safeSqX, safeSqY, safeSqX);
      shadowMat.opacity = sittingNow ? 0 : pose.shadowOpacity;
      shadowMesh.scale.set(pose.shadowScale, pose.shadowScale, 1);
      shadowMesh.position.x = actor.position.x;

      avatar.update(dt);
    };

    let wasPaused = pausedRef.current;
    let emoteInitTimer = 0;

    const tick = (ts?: number) => {
      if (disposed || contextLost || !renderer) return;
      if (pausedRef.current || document.hidden || isMediaFocusActive()) {
        wasPaused = true;
        lastTs = performance.now();
        frameId = window.setTimeout(() => tick(), 300);
        return;
      }
      if (wasPaused) {
        wasPaused = false;
        updateSize();
        if (loadedReady) safeRender();
      }
      if (shouldYieldToScroll()) {
        if (isSoftwareGl) frameId = window.setTimeout(() => tick(), 60);
        else frameId = requestAnimationFrame(tick);
        return;
      }
      if (!isSoftwareGl && typeof ts === 'number') {
        // 30 fps on weak phones; at most ~70 fps elsewhere (no extra battery use on 120 Hz screens).
        if (ts - lastFrameTs < (weakGl || isPerfLite() ? 30 : 14)) {
          frameId = requestAnimationFrame(tick);
          return;
        }
        lastFrameTs = ts;
      }
      const now = typeof ts === 'number' ? ts : performance.now();
      const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
      lastTs = now;
      frame(dt);
      if (!safeRender()) return;
      if (isSoftwareGl) frameId = window.setTimeout(() => tick(), 66);
      else frameId = requestAnimationFrame(tick);
    };

    Promise.all([loadMateAvatar(modelUrl), loadMateClips()])
      .then(([av, clips]) => {
        if (disposed || !renderer) {
          av.dispose();
          return;
        }
        loadedReady = true;
        avatar = av;
        // Per-instance copy: the model's own + shared animations are added next to the library.
        clipData = new Map(clips);
        actor.add(av.root);
        renderer.toneMapping = av.isVrm ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.06;
        if (av.vrm?.lookAt) {
          av.vrm.lookAt.target = lookTarget;
          av.vrm.lookAt.autoUpdate = true;
        }
        mixer = new THREE.AnimationMixer(av.scene);
        play({ id: 'idle', loop: true, speed: 1, fade: 0.01 });
        frame(0.016);
        av.resetPhysics();
        updateSize();
        if (!contextLost && safeRender()) {
          tick();
        }
        // Headroom while sitting: how far below the sprite top the head is when seated
        // (lets the buddy skip perches too close to the screen top for this model's proportions).
        let sitTopRatio = 0.1;
        try {
          av.root.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(av.root);
          const hipsN = av.humanoid.getNormalizedBoneNode('hips');
          if (hipsN && Number.isFinite(box.max.y)) {
            const hipsY = hipsN.getWorldPosition(new THREE.Vector3()).y;
            const above = Math.max(0.2, box.max.y - hipsY + 0.06 * MATE_TARGET_HEIGHT);
            sitTopRatio = Math.max(0, Math.min(MATE_SEAT_RATIO, MATE_SEAT_RATIO - above / VIS_H));
          }
        } catch {
          // keep the default
        }
        onReadyRef.current?.({
          url: modelUrl,
          meshCount: av.report.meshCount,
          boneCount: av.report.boneCount,
          totalClips: clips.size,
          animatedClips: Array.from(clips.keys()),
          staticPoseClips: [],
          usableMorphTargets: av.report.morphs,
          ignoredDummyMorphTargets: 0,
          sitClip: true,
          seatRatio: MATE_SEAT_RATIO,
          sitTopRatio,
          engine: av.report.kind === 'vrm' ? 'mate-vrm' : 'mate-glb',
        });

        // ---- emotes: the model's OWN animations + admin-shared ones + base library emotes ----
        // Forward speed: hips heights/s → sprite heights/s (the sprite shows VIS_H world units).
        const hipsWorld = Math.max(0.2, av.restHipsY * av.fitScale);
        // Walk-style clips (catwalk, walks, jogs) move the buddy across the screen while playing;
        // everything else plays in place. In-place walk clips get a natural default speed.
        const moveFor = (name: string, moveH: number) => {
          if (!WALK_CLIP_RE.test(name) || /turn/i.test(name)) return 0;
          const mv = (moveH * hipsWorld) / VIS_H;
          return mv < 0.1 ? 0.3 : Math.min(0.6, Math.max(0.22, mv));
        };
        let emoteJob = 0;
        const refreshEmotes = () => {
          const job = ++emoteJob;
          const opts = emoteOptsRef.current;
          void Promise.all([
            opts.useOwnClips ? av.extractOwnClips() : Promise.resolve([]),
            loadSharedEmoteClips(opts.sharedClipsUrl),
          ]).then(([own, shared]) => {
            if (disposed || job !== emoteJob || !clipData) return;
            const cfg = emoteOptsRef.current.animConfig;
            const all: MateEmoteMeta[] = [];
            const add = (m: Omit<MateEmoteMeta, 'key' | 'mode' | 'random'>) => {
              const key = emoteKey(m.source, m.id, m.label);
              const mode = cfg.modes?.[key] || defaultEmoteMode(m.source, m.label);
              all.push({ ...m, key, mode: mode === 'off' ? 'off' : mode, random: mode === 'random' });
            };
            const fixWalk = (name: string, d: MateClipData) => (WALK_CLIP_RE.test(name) ? trimTurnaround(d) : d);
            own.forEach((c) => {
              const d = fixWalk(c.name, c.data);
              clipData!.set(d.id, d);
              add({
                id: d.id,
                label: c.name,
                duration: Math.max(d.duration, d.walkFor || 0),
                seated: c.seated,
                move: moveFor(c.name, c.moveH),
                source: 'own',
              });
            });
            shared.forEach(({ data, meta }) => {
              // The model that shared it already has this exact animation as its own.
              if (own.some((c) => c.name === meta.label && Math.abs(c.data.duration - meta.duration) < 0.06)) return;
              const d = fixWalk(meta.label, data);
              clipData!.set(d.id, d);
              const { moveH, ...rest } = meta;
              add({ ...rest, duration: Math.max(d.duration, d.walkFor || 0), move: moveFor(rest.label, moveH) });
            });
            BASE_EMOTES.forEach(([id, label]) => {
              const d = clipData!.get(id);
              if (d) add({ id, label, duration: d.duration, seated: false, move: 0, source: 'base' });
            });
            // Walk / run / sit clips (config stores keys; '' = default, sit '' = Auto).
            const byKey = (key: string | undefined) => (key ? all.find((m) => m.key === key) : undefined);
            const walk = byKey(cfg.walk);
            const run = byKey(cfg.run);
            const sitAuto = !cfg.sit ? all.find((m) => m.source === 'own' && m.seated && m.mode !== 'off') : undefined;
            const sit = cfg.sit === 'lib' ? undefined : byKey(cfg.sit) || sitAuto;
            roles.walk = walk?.id || '';
            roles.run = run?.id || '';
            roles.sit = sit?.id || '';
            // Speed of a walk clip that walks on the spot: a calm default stroll.
            roles.walkMove = walk ? walk.move || 0.3 : 0;
            roles.runMove = run ? Math.max(run.move, 0.45) : 0;
            lastBehavior = ''; // re-pick the current clip with the new settings
            const list = all.filter((m) => m.mode !== 'off');
            emoteMeta.clear();
            list.forEach((m) => emoteMeta.set(m.id, m));
            onEmotesRef.current?.(list, { walkMove: roles.walkMove, runMove: roles.runMove });
          });
        };
        refreshEmotesRef.current = refreshEmotes;
        // Let the first frames & shaders settle before sampling the model's own animations.
        emoteInitTimer = window.setTimeout(() => {
          emoteInitTimer = 0;
          if (!disposed) refreshEmotes();
        }, androidWebView || weakGl ? 2200 : 1200);
      })
      .catch((err) => {
        if (disposed) return;
        const msg = err instanceof Error ? err.message : 'mate_load_failed';
        console.warn('[buddy-3d] Mate avatar load failed:', modelUrl, msg);
        onFallbackRef.current?.(msg);
      });

    return () => {
      disposed = true;
      refreshEmotesRef.current = null;
      if (contextLostTimer) window.clearTimeout(contextLostTimer);
      if (emoteInitTimer) window.clearTimeout(emoteInitTimer);
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      ro?.disconnect();
      document.removeEventListener('visibilitychange', handleContextVis);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerMove);
      mixer?.stopAllAction();
      avatar?.dispose();
      shadowGeo.dispose();
      shadowMat.dispose();
      shadowTex.dispose();
      if (renderer) {
        renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
        renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
        renderer.dispose();
        renderer.domElement.width = 1;
        renderer.domElement.height = 1;
        renderer.domElement.remove();
      }
      renderer = null;
    };
  }, [modelUrl]);

  return (
    <div className={`relative w-full h-full pointer-events-none select-none overflow-visible ${className}`}>
      <div ref={mountRef} className="w-full h-full pointer-events-none" />
      {/* Anime expression & emotional overlays */}
      <div
        ref={badgeSparksRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[6%] right-[6%] w-[24%] h-[20%]"
      >
        <svg viewBox="0 0 60 55" className="w-full h-full overflow-visible">
          <g stroke="#241c1f" strokeWidth="2.2" fill="#ffe766" strokeLinejoin="round">
            <polygon points="10,20 26,4 31,9 14,24" />
            <polygon points="21,29 44,18 47,25 23,34" />
            <polygon points="24,41 48,40 48,47 23,46" />
          </g>
        </svg>
      </div>

      <div
        ref={badgeQuestionRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[5%] right-[10%] w-[16%] h-[18%]"
      >
        <svg viewBox="0 0 40 50" className="w-full h-full overflow-visible">
          <text
            x="20"
            y="38"
            textAnchor="middle"
            fontSize="36"
            fontWeight="900"
            fill="#6a60d6"
            stroke="#ffffff"
            strokeWidth="4"
            paintOrder="stroke"
          >
            ?
          </text>
        </svg>
      </div>

      <div
        ref={badgeMusicRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[7%] right-[10%] w-[16%] h-[18%]"
      >
        <svg viewBox="0 0 40 50" className="w-full h-full overflow-visible">
          <text
            x="20"
            y="36"
            textAnchor="middle"
            fontSize="32"
            fontWeight="900"
            fill="#b04be6"
            stroke="#ffffff"
            strokeWidth="4"
            paintOrder="stroke"
          >
            ♪
          </text>
        </svg>
      </div>

      <div
        ref={badgeStarRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[5%] right-[8%] w-[18%] h-[18%]"
      >
        <svg viewBox="0 0 44 44" className="w-full h-full overflow-visible">
          <polygon
            points="22,4 27,16 40,17 30,25 33,38 22,31 11,38 14,25 4,17 17,16"
            fill="#ffe055"
            stroke="#4a3110"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
        </svg>
      </div>

      <div
        ref={badgeAlertRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[4%] right-[8%] w-[18%] h-[18%]"
      >
        <svg viewBox="0 0 44 44" className="w-full h-full overflow-visible">
          <text
            x="22"
            y="34"
            textAnchor="middle"
            fontSize="30"
            fontWeight="900"
            fill="#e63b4b"
            stroke="#ffffff"
            strokeWidth="4"
            paintOrder="stroke"
          >
            !?
          </text>
        </svg>
      </div>

      <div
        ref={badgeHeartRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[6%] left-[8%] w-[24%] h-[22%]"
      >
        <svg viewBox="0 0 54 54" className="w-full h-full overflow-visible">
          <path
            d="M27 42 C13 32 7 23 7 15.5 C7 9.2 12 5 17.8 5 C22 5 25.2 7.6 27 10.8 C28.8 7.6 32 5 36.2 5 C42 5 47 9.2 47 15.5 C47 23 41 32 27 42 Z"
            fill="#ff5c93"
            stroke="#6b1f3b"
            strokeWidth="2.4"
          />
        </svg>
      </div>

      <div
        ref={badgeBlushRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[8%] left-[10%] w-[24%] h-[20%]"
      >
        <svg viewBox="0 0 60 50" className="w-full h-full overflow-visible">
          <ellipse cx="18" cy="26" rx="11" ry="6" fill="rgba(255,105,155,0.75)" />
          <path d="M40 16 L43 10 L46 16 L52 19 L46 22 L43 28 L40 22 L34 19 Z" fill="#ff94b8" />
        </svg>
      </div>

      <div
        ref={badgeAngryRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[6%] right-[10%] w-[20%] h-[20%]"
      >
        <svg viewBox="0 0 50 50" className="w-full h-full overflow-visible">
          <g stroke="#e63547" strokeWidth="4" strokeLinecap="round" fill="none">
            <path d="M12 19 Q21 21 19 10" />
            <path d="M38 19 Q29 21 31 10" />
            <path d="M12 31 Q21 29 19 40" />
            <path d="M38 31 Q29 29 31 40" />
          </g>
        </svg>
      </div>

      <div
        ref={badgeTearRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[26%] left-[12%] w-[18%] h-[18%]"
      >
        <svg viewBox="0 0 40 44" className="w-full h-full overflow-visible">
          <path
            d="M20 4 C20 4 32 19 32 27 C32 34 26.6 39 20 39 C13.4 39 8 34 8 27 C8 19 20 4 20 4 Z"
            fill="#60c5ff"
            stroke="#1d5f8a"
            strokeWidth="2.4"
          />
          <ellipse cx="16" cy="25" rx="2.5" ry="4" fill="#ffffff" opacity="0.7" />
        </svg>
      </div>

      <div
        ref={badgeZzzRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[18%] right-[8%] w-[24%] h-[22%]"
      >
        <svg viewBox="0 0 60 55" className="w-full h-full overflow-visible">
          <text
            x="16"
            y="40"
            fontSize="18"
            fontWeight="900"
            fill="#7c87e6"
            stroke="#ffffff"
            strokeWidth="3.5"
            paintOrder="stroke"
          >
            Z
          </text>
          <text
            x="31"
            y="26"
            fontSize="22"
            fontWeight="900"
            fill="#6a75d6"
            stroke="#ffffff"
            strokeWidth="3.5"
            paintOrder="stroke"
          >
            Z
          </text>
        </svg>
      </div>
    </div>
  );
});

export default MateBuddy3D;
