/**
 * Round 41: Telegram-style optimistic media sending.
 *
 * A photo / video / file / sticker appears in the chat the moment the user taps Send (local preview,
 * small clock). The encrypted upload runs in the background; only that one bubble re-renders while
 * it progresses (centre ring on photos / videos, no "chunk 2/3" text anywhere). When the server
 * confirms, the bubble becomes the real message (tick). On failure it shows a retry button.
 *
 * This tiny store only holds the per-bubble view state + the cancel / retry handlers registered by
 * the chat screen (ChatWorkspace), so bubbles don't need extra props.
 */
import { useSyncExternalStore } from 'react';

export type OutgoingState = 'preparing' | 'uploading' | 'finishing' | 'failed';

export interface OutgoingView {
  state: OutgoingState;
  /** 0..100 (bytes uploaded); null while preparing. */
  percent: number | null;
  error?: string;
}

const views = new Map<string, OutgoingView>();
const listeners = new Map<string, Set<() => void>>();

function emit(clientId: string): void {
  const set = listeners.get(clientId);
  if (!set) return;
  for (const fn of Array.from(set)) fn();
}

export function setOutgoingView(clientId: string, view: OutgoingView): void {
  const prev = views.get(clientId);
  if (prev && prev.state === view.state && prev.percent === view.percent && prev.error === view.error) return;
  views.set(clientId, view);
  emit(clientId);
}

export function clearOutgoingView(clientId: string): void {
  if (!views.has(clientId)) return;
  views.delete(clientId);
  emit(clientId);
}

export function getOutgoingView(clientId: string | null | undefined): OutgoingView | null {
  return clientId ? views.get(clientId) || null : null;
}

/** View state for one bubble (null = not an upload in progress). Re-renders only that bubble. */
export function useOutgoingView(clientId: string | null | undefined): OutgoingView | null {
  return useSyncExternalStore(
    (fn) => {
      if (!clientId) return () => {};
      let set = listeners.get(clientId);
      if (!set) {
        set = new Set();
        listeners.set(clientId, set);
      }
      set.add(fn);
      return () => {
        set!.delete(fn);
        if (set!.size === 0) listeners.delete(clientId);
      };
    },
    () => (clientId ? views.get(clientId) || null : null),
    () => null
  );
}

interface OutgoingHandlers {
  cancel: (clientId: string) => void;
  retry: (clientId: string) => void;
}

let handlers: OutgoingHandlers | null = null;

export function registerOutgoingHandlers(h: OutgoingHandlers | null): void {
  handlers = h;
}

export function cancelOutgoing(clientId: string): void {
  handlers?.cancel(clientId);
}

export function retryOutgoing(clientId: string): void {
  handlers?.retry(clientId);
}
