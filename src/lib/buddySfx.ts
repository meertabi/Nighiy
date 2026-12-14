import { setBuddyVoiceBlocked } from './buddyVoice.ts';
// Buddy audio guard for calls. (The little "Buddy Sound" effects were removed for good; Buddy Voice stays.)

let sharedAudioCtx: AudioContext | null = null;
let buddyBlockedForCall = false;

export function suspendBuddyAudio(): void {
  if (!sharedAudioCtx) return;
  try {
    if (sharedAudioCtx.state === 'running') {
      void sharedAudioCtx.suspend().catch(() => {});
    }
  } catch {
    // Ignore
  }
}

export function closeBuddyAudio(): void {
  const ctx = sharedAudioCtx;
  sharedAudioCtx = null;
  if (!ctx) return;
  try {
    if (ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
  } catch {
    // Ignore
  }
}

export function setBuddyAudioBlockedForCall(blocked: boolean): void {
  buddyBlockedForCall = blocked;
  setBuddyVoiceBlocked('call', blocked);
  if (blocked) {
    closeBuddyAudio();
  }
}
