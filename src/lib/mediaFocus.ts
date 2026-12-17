/**
 * Round 41: "focus mode" while a video plays in the full-screen viewer.
 *
 * Fully downloaded videos still stuttered / showed the buffering spinner on phones: the chat UNDER the
 * opaque viewer kept the device busy (frosted-glass layers re-composited every frame, animated Lottie
 * stickers, the 3D buddy's WebGL loop). When the video decoder can't get CPU/GPU time Chrome reports
 * an underflow ("waiting") even though every byte is in memory. While a viewer video plays we:
 *   - hide the chat below the viewer (`visibility: hidden` -> nothing under it is painted / composited),
 *   - freeze all Lottie animations (lottie-web's global freeze),
 *   - pause the 3D buddy render loop (it checks isMediaFocusActive()).
 * Everything is restored the moment the video pauses / ends or the viewer closes.
 */
import { lottieIfLoaded } from './stickers.ts';

const CLASS = 'p2p-media-focus';
let active = false;

export function isMediaFocusActive(): boolean {
  return active;
}

export function setMediaFocus(on: boolean): void {
  if (on === active || typeof document === 'undefined') return;
  active = on;
  document.documentElement.classList.toggle(CLASS, on);
  // Only touch lottie if a sticker already loaded it (never download it just for this).
  void loadLottieIfLoaded().then((lottie) => {
    // freeze / unfreeze exist in lottie-web (animationManager) but are missing from its typings
    const l = lottie as unknown as { freeze?: () => void; unfreeze?: () => void } | null;
    if (!l) return;
    try {
      if (active) l.freeze?.();
      else l.unfreeze?.();
    } catch {
      // ignore
    }
  });
}

async function loadLottieIfLoaded() {
  try {
    return (await lottieIfLoaded()) || null;
  } catch {
    return null;
  }
}
