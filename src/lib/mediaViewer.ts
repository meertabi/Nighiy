/**
 * Tiny global store for the full-screen photo / video viewer (src/components/MediaViewer.tsx).
 *
 * Callers pass a list of items (all photos + videos of the chat, oldest first) and the index to
 * start at. Each item knows how to produce its decrypted Blob; the viewer owns the object URLs
 * and revokes them when it closes.
 */
import { useSyncExternalStore } from 'react';

export type ViewerMediaKind = 'image' | 'video';

export interface ViewerMediaItem {
  /** Stable key (attachment id). */
  key: string;
  kind: ViewerMediaKind;
  fileName: string;
  mimeType?: string;
  sizeBytes?: number;
  /** Caption under the media (message text), optional. */
  caption?: string;
  /** "You" / sender name. */
  senderLabel?: string;
  /** ISO time of the message. */
  createdAt?: string;
  /** Message id (for "Show in chat"). */
  messageId?: string;
  /** Download + decrypt. Progress 0..100 (null = unknown). */
  load: (onProgress?: (percent: number | null) => void) => Promise<Blob>;
}

export interface MediaViewerState {
  open: boolean;
  items: ViewerMediaItem[];
  index: number;
  /** Optional: jump to the message in the chat. */
  onShowInChat?: (messageId: string) => void;
}

let state: MediaViewerState = { open: false, items: [], index: 0 };
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of Array.from(listeners)) fn();
}

export function openMediaViewer(
  items: ViewerMediaItem[],
  index: number,
  opts?: { onShowInChat?: (messageId: string) => void }
): void {
  if (!items.length) return;
  state = {
    open: true,
    items,
    index: Math.max(0, Math.min(index, items.length - 1)),
    onShowInChat: opts?.onShowInChat,
  };
  emit();
}

export function isMediaViewerOpen(): boolean {
  return state.open;
}

export function closeMediaViewer(): void {
  if (!state.open) return;
  state = { ...state, open: false };
  emit();
}

export function useMediaViewerState(): MediaViewerState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => state,
    () => state
  );
}

/** Save a Blob as a file (same technique as the chat download buttons; works in the Android app). */
export function saveBlobAsFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => a.remove(), 500);
  // keep the URL alive long enough for the download manager hand-off on mobile
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
