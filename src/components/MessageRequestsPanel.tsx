import React, { useCallback, useEffect, useState } from 'react';
import { ChevronRight, ShieldAlert, UserCheck, UserX } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { Avatar } from './Avatar.tsx';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import { useToast } from '../context/ToastContext.tsx';

export interface MessageRequestItem {
  conversationId: string;
  updatedAt: string;
  peer: {
    id: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
  };
  firstMessage: {
    id: string;
    ciphertext: string;
    iv: string;
    senderPublicKey: JsonWebKey;
    createdAt: string;
  } | null;
}

export function MessageRequestsFolder({
  onAccepted,
}: {
  onAccepted: (conversationId: string) => void;
}) {
  const { showToast } = useToast();
  const [requests, setRequests] = useState<MessageRequestItem[]>([]);
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  useBackHandler('msg-requests-sheet', open, () => setOpen(false));

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<{ requests: MessageRequestItem[] }>('/requests');
      setRequests(Array.isArray(res.requests) ? res.requests : []);
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  if (requests.length === 0 && !open) return null;

  const accept = async (convId: string) => {
    setBusyId(convId);
    try {
      await apiRequest(`/conversations/${encodeURIComponent(convId)}/request/accept`, { method: 'POST' });
      setRequests((prev) => prev.filter((r) => r.conversationId !== convId));
      setOpen(false);
      showToast('Request accepted', 'success');
      onAccepted(convId);
    } catch {
      showToast('Could not accept request', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const decline = async (convId: string) => {
    setBusyId(convId);
    try {
      await apiRequest(`/conversations/${encodeURIComponent(convId)}/request/decline`, { method: 'POST' });
      setRequests((prev) => prev.filter((r) => r.conversationId !== convId));
      showToast('Blocked and removed', 'info');
    } catch {
      showToast('Could not block user', 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      {requests.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-black/[0.025] dark:hover:bg-white/[0.04] border-b border-black/[0.05] dark:border-white/[0.06] text-left"
        >
          <div className="w-10 h-10 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-[14px] font-semibold text-slate-900 dark:text-white">
              Message Requests
            </p>
            <p className="text-[12px] text-slate-500 dark:text-zinc-400 truncate">
              {requests.length === 1 ? '1 unknown sender waiting' : `${requests.length} unknown senders waiting`}
            </p>
          </div>
          <span className="px-1.5 min-w-[20px] h-5 rounded-full bg-amber-500 text-white text-[11px] font-mono font-bold flex items-center justify-center">
            {requests.length}
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
        </button>
      )}

      {open && (
        <div
          className="fixed inset-0 z-[120] bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setOpen(false)}
        >
          <div
            className="w-full sm:max-w-md max-h-[82dvh] rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">Message Requests</h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  No media, calls, or read receipts until you accept.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-xs font-semibold text-[#00A884] px-2 py-1"
              >
                Done
              </button>
            </div>
            <div className="overflow-y-auto divide-y divide-black/[0.05] dark:divide-white/[0.06]">
              {requests.length === 0 ? (
                <p className="p-8 text-center text-sm text-slate-500 dark:text-zinc-400">
                  No pending requests.
                </p>
              ) : (
                requests.map((r) => (
                  <div key={r.conversationId} className="p-4 space-y-3">
                    <div className="flex items-center gap-3">
                      <Avatar src={r.peer.avatarUrl} name={r.peer.displayName} size="md" />
                      <div className="min-w-0 flex-1">
                        <p className="text-[14.5px] font-semibold text-slate-900 dark:text-white truncate">
                          {r.peer.displayName}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                          @{r.peer.username}
                        </p>
                      </div>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-zinc-300 bg-black/[0.03] dark:bg-white/[0.05] rounded-xl px-3 py-2">
                      Encrypted message waiting — accept to read and reply.
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyId === r.conversationId}
                        onClick={() => void accept(r.conversationId)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#00A884] text-white text-xs font-semibold py-2.5 disabled:opacity-60"
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        Accept
                      </button>
                      <button
                        type="button"
                        disabled={busyId === r.conversationId}
                        onClick={() => void decline(r.conversationId)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-red-500/10 text-red-600 dark:text-red-400 text-xs font-semibold py-2.5 disabled:opacity-60"
                      >
                        <UserX className="w-3.5 h-3.5" />
                        Delete and block
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
