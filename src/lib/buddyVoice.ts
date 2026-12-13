import type { BuddyVoice } from './buddyModels.ts';

/**
 * Plays the buddy's character voice lines (admin uploads: per animation, and 'tap' lines).
 * One line at a time; a new line stops the previous one. Browsers only allow audio after the
 * user touched the page, which is always the case here (voices follow a tap / an animation pick).
 */
export const VOICE_TAP_KEY = 'tap';

let audio: HTMLAudioElement | null = null;
let lastUrl = '';
let startedAt = 0;

/**
 * Reasons the buddy must stay silent right now: 'call' (a P2P voice call is ringing / running) and
 * 'miko' (a voice call with Miko). While any is set, no voice line starts and a playing one stops,
 * so the buddy never talks over a call (or into the microphone during a Miko call).
 */
const blockers = new Set<string>();

export function setBuddyVoiceBlocked(reason: string, blocked: boolean): void {
  if (blocked) {
    blockers.add(reason);
    stopBuddyVoice();
  } else {
    blockers.delete(reason);
  }
}

export function isBuddyVoiceBlocked(): boolean {
  return blockers.size > 0;
}

/** Another sound in the page (voice note, video, call audio) is playing — the buddy waits. */
function otherMediaPlaying(): boolean {
  if (typeof document === 'undefined') return false;
  const els = document.querySelectorAll('audio, video');
  for (let i = 0; i < els.length; i++) {
    const m = els[i] as HTMLMediaElement;
    if (m !== audio && !m.paused && !m.ended && !m.muted && m.volume > 0 && m.readyState > 2) return true;
  }
  return false;
}

export function stopBuddyVoice(): void {
  if (!audio) return;
  try {
    audio.pause();
  } catch {
    // ignore
  }
}

/** True while a line is still playing. */
export function isBuddyVoicePlaying(): boolean {
  return !!audio && !audio.paused && !audio.ended;
}

/**
 * Plays a random voice line for `key` (an animation key, or 'tap'). Returns false when the model
 * has none for it. `interrupt=false` keeps a line that is still playing (used for taps).
 */
export function playBuddyVoice(voices: BuddyVoice[], key: string, opts: { interrupt?: boolean } = {}): boolean {
  if (typeof window === 'undefined' || !key) return false;
  if (blockers.size > 0 || otherMediaPlaying()) return false;
  const list = voices.filter((v) => v.key === key);
  if (!list.length) return false;
  if (opts.interrupt === false && isBuddyVoicePlaying() && Date.now() - startedAt < 60_000) return true;
  const pool = list.length > 1 ? list.filter((v) => v.url !== lastUrl) : list;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  try {
    stopBuddyVoice();
    if (!audio) {
      audio = new Audio();
      audio.preload = 'auto';
    }
    audio.src = pick.url;
    audio.volume = 0.95;
    lastUrl = pick.url;
    startedAt = Date.now();
    void audio.play().catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}
