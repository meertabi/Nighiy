import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, Check, Loader2, Lock, Search, UserRound } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';

/**
 * Admin → Buddy Models → "Revoke a buddy from one user".
 * Find a user, see which buddies they have, and revoke any of them (or give it back).
 * Nezuko is the built-in free buddy: always available, never revocable.
 */

interface FoundUser {
  id: string;
  username: string;
  displayName: string;
  userCode: string;
}

type Access = 'unlocked' | 'free' | 'revoked' | 'none';

interface UserBuddyModel {
  id: string;
  name: string;
  status: string;
  isFree: boolean;
  access: Access;
  selected: boolean;
}

interface UserBuddies {
  userId: string;
  builtin: { id: string; name: string; selected: boolean };
  models: UserBuddyModel[];
}

const card = 'rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 p-5 space-y-4';
const input =
  'w-full h-10 pl-9 pr-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] text-sm text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#00A884]/50';
const btnGhost =
  'px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50';

const ACCESS_TEXT: Record<Access, string> = {
  unlocked: 'Has it (code)',
  free: 'Has it (free for all)',
  revoked: 'Revoked',
  none: 'Not unlocked',
};

export function AdminBuddyUserAccess() {
  const { showToast } = useToast();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FoundUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<FoundUser | null>(null);
  const [buddies, setBuddies] = useState<UserBuddies | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const searchSeq = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2 || (picked && q === `@${picked.username}`)) {
      setResults([]);
      return;
    }
    const seq = ++searchSeq.current;
    const t = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await adminApiRequest<{ users: FoundUser[] }>(
          `/khuljasimsim/users?q=${encodeURIComponent(q.replace(/^@/, ''))}`
        );
        if (seq === searchSeq.current) setResults((res.users || []).slice(0, 8));
      } catch (err) {
        if (seq === searchSeq.current) showToast(err instanceof Error ? err.message : 'Search failed.', 'error');
      } finally {
        if (seq === searchSeq.current) setSearching(false);
      }
    }, 300);
    return () => window.clearTimeout(t);
  }, [query, picked, showToast]);

  const loadBuddies = useCallback(
    async (u: FoundUser) => {
      setLoading(true);
      try {
        setBuddies(await adminApiRequest<UserBuddies>(`/khuljasimsim/buddy-users/${encodeURIComponent(u.id)}`));
      } catch (err) {
        setBuddies(null);
        showToast(err instanceof Error ? err.message : 'Unable to load this user’s buddies.', 'error');
      } finally {
        setLoading(false);
      }
    },
    [showToast]
  );

  const pick = (u: FoundUser) => {
    setPicked(u);
    setQuery(`@${u.username}`);
    setResults([]);
    void loadBuddies(u);
  };

  const setAccess = async (m: UserBuddyModel, action: 'revoke' | 'restore') => {
    if (!picked) return;
    if (action === 'revoke' && !window.confirm(`Revoke “${m.name}” from @${picked.username}?`)) return;
    setBusyId(m.id);
    try {
      const res = await adminApiRequest<UserBuddies>(`/khuljasimsim/buddy-users/${encodeURIComponent(picked.id)}`, {
        method: 'POST',
        body: JSON.stringify({ modelId: m.id, action }),
      });
      setBuddies(res);
      showToast(
        action === 'revoke' ? `${m.name} revoked from @${picked.username}.` : `${m.name} given back to @${picked.username}.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className={card} data-testid="buddy-user-access">
      <div>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Revoke a buddy from one user</h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Search a user, then revoke any buddy they have. It disappears from their app right away (if it was selected, Nezuko
          takes over) and the same old code can’t bring it back. Nezuko is the free default buddy and can’t be revoked.
        </p>
      </div>

      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          className={input}
          placeholder="Search by @username, name or user code"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (picked) {
              setPicked(null);
              setBuddies(null);
            }
          }}
          aria-label="Search user for buddy access"
        />
        {searching && <Loader2 className="w-4 h-4 animate-spin text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />}
        {results.length > 0 && (
          <div className="absolute z-20 left-0 right-0 mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] shadow-lg overflow-hidden">
            {results.map((u) => (
              <button
                key={u.id}
                type="button"
                onClick={() => pick(u)}
                className="w-full px-3 py-2 text-left text-sm flex items-center gap-2 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <UserRound className="w-4 h-4 text-slate-400 shrink-0" />
                <span className="font-semibold text-slate-900 dark:text-white truncate">{u.displayName || u.username}</span>
                <span className="text-xs text-slate-500 truncate">@{u.username}</span>
                <span className="ml-auto text-[11px] font-mono text-slate-400">{u.userCode}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {picked && (
        <div className="rounded-xl border border-slate-100 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {loading && (
            <div className="px-3 py-3 text-xs text-slate-500 flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…
            </div>
          )}
          {!loading && buddies && (
            <>
              <div className="px-3 py-2.5 flex items-center gap-2 text-xs" data-buddy-row={buddies.builtin.id}>
                <span className="font-semibold text-slate-900 dark:text-white">{buddies.builtin.name}</span>
                {buddies.builtin.selected && <span className="text-[#00A884] font-semibold">· in use</span>}
                <span className="ml-auto inline-flex items-center gap-1 text-slate-500">
                  <Lock className="w-3.5 h-3.5" /> Free default · can’t be revoked
                </span>
              </div>
              {buddies.models.length === 0 && <div className="px-3 py-3 text-xs text-slate-500">No other buddy models yet.</div>}
              {buddies.models.map((m) => {
                const has = m.access === 'unlocked' || m.access === 'free';
                return (
                  <div key={m.id} className="px-3 py-2.5 flex items-center gap-2 text-xs" data-buddy-row={m.id}>
                    <span className="font-semibold text-slate-900 dark:text-white truncate">{m.name}</span>
                    {m.selected && <span className="text-[#00A884] font-semibold">· in use</span>}
                    {m.status !== 'live' && <span className="text-slate-400">· hidden</span>}
                    <span
                      className={`ml-auto whitespace-nowrap ${
                        m.access === 'revoked' ? 'text-red-600 dark:text-red-400 font-semibold' : 'text-slate-500'
                      }`}
                    >
                      {ACCESS_TEXT[m.access]}
                    </span>
                    {has ? (
                      <button
                        type="button"
                        className={`${btnGhost} text-red-600 dark:text-red-400`}
                        disabled={busyId === m.id}
                        onClick={() => void setAccess(m, 'revoke')}
                      >
                        {busyId === m.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Ban className="w-3.5 h-3.5" />}
                        Revoke
                      </button>
                    ) : m.access === 'revoked' ? (
                      <button
                        type="button"
                        className={btnGhost}
                        disabled={busyId === m.id}
                        onClick={() => void setAccess(m, 'restore')}
                      >
                        {busyId === m.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                        Give back
                      </button>
                    ) : (
                      <span className="w-[74px]" />
                    )}
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default AdminBuddyUserAccess;
