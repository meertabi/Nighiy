/**
 * Round 41: /join/<token> - group invite link (Telegram style).
 *
 * Groups are end-to-end encrypted, so the server can't add anyone on its own: "Join" records a request,
 * and the first group admin device that is online wraps the group key for the new member (automatically,
 * unless the admins turned on "Approve new members"). This page waits and opens the group as soon as
 * that happens.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, Loader2, Lock, Users } from 'lucide-react';
import { Navbar } from '../components/Navbar.tsx';
import { Footer } from '../components/Footer.tsx';
import { GroupAvatar } from '../components/GroupDialogs.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import {
  GROUP_MAX_MEMBERS,
  cancelJoinRequest,
  fetchInvitePreview,
  requestToJoin,
  type InvitePreview,
} from '../lib/groupApi.ts';

interface JoinGroupPageProps {
  token: string;
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onPopToRoot?: (root?: string) => void;
}

const POLL_MS = 4000;

export function JoinGroupPage({ token, onNavigate, onPopToRoot }: JoinGroupPageProps) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [declined, setDeclined] = useState(false);
  const wasPendingRef = useRef(false);

  const openGroup = useCallback(
    (convId: string) => onNavigate(`/chats/${convId}`, { replace: true }),
    [onNavigate]
  );

  const load = useCallback(
    async (quiet = false) => {
      if (!user) return;
      if (!quiet) setLoading(true);
      try {
        const res = await fetchInvitePreview(token);
        setPreview(res);
        setError(null);
        if (res.status === 'member' && res.conversationId) {
          if (wasPendingRef.current) showToast(`You joined “${res.group.name}”.`, 'success');
          openGroup(res.conversationId);
          return;
        }
        if (res.status === 'pending') wasPendingRef.current = true;
        else if (wasPendingRef.current) {
          // Was waiting, now neither member nor pending -> an admin declined.
          wasPendingRef.current = false;
          setDeclined(true);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'This invite link is not valid.');
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [token, user, openGroup, showToast]
  );

  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }
    void load();
  }, [user, load]);

  // While waiting for an admin device: poll (cheap GET) and re-check when the tab comes back.
  useEffect(() => {
    if (preview?.status !== 'pending') return;
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, POLL_MS);
    const onVis = () => document.visibilityState === 'visible' && void load(true);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [preview?.status, load]);

  const join = async () => {
    if (!user) {
      onNavigate(`/login?next=${encodeURIComponent(`/join/${token}`)}`);
      return;
    }
    setBusy(true);
    setDeclined(false);
    try {
      const res = await requestToJoin(token);
      if (res.status === 'member' && res.conversationId) {
        openGroup(res.conversationId);
        return;
      }
      wasPendingRef.current = true;
      setPreview((p) => (p ? { ...p, status: 'pending' } : p));
      // An admin device may already have let us in by the time this returns.
      window.setTimeout(() => void load(true), 1200);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to join the group.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    try {
      await cancelJoinRequest(token);
      wasPendingRef.current = false;
      setPreview((p) => (p ? { ...p, status: 'none' } : p));
    } catch {
      /* ignore */
    } finally {
      setBusy(false);
    }
  };

  const g = preview?.group;

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/join" />

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div
          data-join-group="true"
          className="w-full max-w-md rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 shadow-sm p-6 sm:p-8 text-center space-y-5"
        >
          {!user ? (
            <div className="space-y-4">
              <div className="mx-auto w-16 h-16 rounded-full bg-[#00A884]/12 text-[#00A884] flex items-center justify-center">
                <Users className="w-7 h-7" />
              </div>
              <h1 className="text-xl font-display font-bold">You're invited to a group</h1>
              <p className="text-sm text-slate-600 dark:text-slate-400">Sign in or create an account to join.</p>
              <button
                type="button"
                onClick={() => onNavigate(`/login?next=${encodeURIComponent(`/join/${token}`)}`)}
                className="w-full py-3 rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white text-sm font-semibold min-h-[44px]"
              >
                Sign in to join
              </button>
            </div>
          ) : loading ? (
            <div className="py-6 flex justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-[#00A884]" />
            </div>
          ) : error || !g ? (
            <div className="space-y-4">
              <h1 className="text-xl font-display font-bold">Invite link unavailable</h1>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {error || 'This invite link is no longer active.'}
              </p>
              <button
                type="button"
                onClick={() => onNavigate('/chats', { replace: true })}
                className="px-5 py-2.5 rounded-xl bg-[#00A884] text-white text-sm font-semibold"
              >
                Go to chats
              </button>
            </div>
          ) : (
            <>
              <div className="flex justify-center">
                <GroupAvatar src={g.avatarUrl} name={g.name} size="xl" />
              </div>
              <div className="space-y-1">
                <h1 className="text-xl font-display font-bold text-slate-900 dark:text-white break-words">{g.name}</h1>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Group · {g.memberCount} {g.memberCount === 1 ? 'member' : 'members'}
                </p>
              </div>

              {preview?.status === 'pending' ? (
                <div className="space-y-3" data-join-status="pending">
                  <div className="rounded-xl bg-[#00A884]/10 p-3 text-sm flex items-start gap-2.5 text-left">
                    <Clock className="w-4 h-4 mt-0.5 text-[#00A884] shrink-0" />
                    <span>
                      {g.approveJoins
                        ? 'Request sent. A group admin needs to approve it. This page opens the group as soon as they do.'
                        : 'Almost there. You’ll be in as soon as a group admin’s device is online to share the encryption key with you.'}
                    </span>
                  </div>
                  <div className="flex items-center justify-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Waiting for an admin…
                  </div>
                  <button
                    type="button"
                    onClick={() => void cancel()}
                    disabled={busy}
                    className="w-full py-2.5 rounded-xl ios-glass-btn text-sm font-semibold"
                  >
                    Cancel request
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {declined && (
                    <p className="text-sm text-red-500" data-join-status="declined">
                      Your request was not approved.
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => void join()}
                    disabled={busy || g.full}
                    className="w-full py-3 px-4 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 min-h-[44px]"
                  >
                    {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                    {g.full ? `Group is full (${GROUP_MAX_MEMBERS})` : g.approveJoins ? 'Request to join' : 'Join group'}
                  </button>
                </div>
              )}

              <p className="text-[11px] text-slate-400 flex items-center justify-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-[#00A884]" />
                Group messages are end-to-end encrypted
              </p>
            </>
          )}
        </div>
      </main>

      <Footer onNavigate={onNavigate} />
    </div>
  );
}
