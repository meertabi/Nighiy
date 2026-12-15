import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, RefreshCw, Search, Trash2 } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';

/** One API key a user entered in Translate Studio ("Use your own API key"). */
interface UserApiKeyItem {
  id: string;
  userId: string;
  userLabel: string;
  apiUrl: string;
  baseUrl: string;
  provider: string;
  apiKey: string;
  keyReadable: boolean;
  last4: string;
  model: string | null;
  modelsCount: number;
  status: 'pending' | 'active' | 'removed' | 'replaced' | 'error';
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  activatedAt: string | null;
  removedByUserAt: string | null;
  lastUsedAt: string | null;
  requests: number;
  jobsCompleted: number;
}

const STATUS_STYLE: Record<UserApiKeyItem['status'], { label: string; cls: string }> = {
  active: { label: 'Active', cls: 'bg-[#00A884]/15 text-[#00A884]' },
  pending: { label: 'Added · no model yet', cls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300' },
  error: { label: 'Key error', cls: 'bg-red-500/15 text-red-700 dark:text-red-300' },
  removed: { label: 'Removed by user', cls: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' },
  replaced: { label: 'Replaced by newer key', cls: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' },
};

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function masked(key: string, last4: string): string {
  if (!key) return `••••••••${last4}`;
  if (key.length <= 10) return '••••••••';
  return `${key.slice(0, 5)}••••••••${key.slice(-4)}`;
}

const card = 'rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800';
const btnGhost =
  'px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 disabled:opacity-50';

export function AdminUsersApiTab() {
  const { showToast } = useToast();
  const [items, setItems] = useState<UserApiKeyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApiRequest<{ keys: UserApiKeyItem[] }>('/khuljasimsim/translate/users-api');
      setItems(res.keys || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load user API keys.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      window.setTimeout(() => setCopied((c) => (c === id ? null : c)), 1500);
    } catch {
      showToast('Copy failed.', 'error');
    }
  };

  const remove = async (item: UserApiKeyItem) => {
    if (!window.confirm(`Delete this key record of ${item.userLabel} permanently from the dashboard?`)) return;
    try {
      const res = await adminApiRequest<{ keys: UserApiKeyItem[] }>(
        `/khuljasimsim/translate/users-api/${encodeURIComponent(item.id)}`,
        { method: 'DELETE' }
      );
      setItems(res.keys || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete.', 'error');
    }
  };

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (filter === 'active' && it.status !== 'active') return false;
      if (filter === 'inactive' && it.status === 'active') return false;
      if (!q) return true;
      return [it.userLabel, it.userId, it.apiUrl, it.model || '', it.provider].some((s) => s.toLowerCase().includes(q));
    });
  }, [items, query, filter]);

  const activeCount = items.filter((i) => i.status === 'active').length;
  const users = new Set(items.map((i) => i.userId)).size;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-display font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-[#00A884]" /> Users API
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Working API keys users entered in Translate Studio (“Use your own API key”), with their API URL. Keys that only
            gave an error are not listed. Keys stay here even after a user removes them in the app.
          </p>
        </div>
        <button type="button" onClick={() => void load()} className={btnGhost} disabled={loading}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {[
          { label: 'Keys recorded', value: items.length },
          { label: 'Active now', value: activeCount },
          { label: 'Users', value: users },
        ].map((s) => (
          <div key={s.label} className={`${card} p-4`}>
            <div className="text-xs text-slate-500 dark:text-slate-400">{s.label}</div>
            <div className="text-2xl font-display font-bold text-slate-900 dark:text-white">{s.value}</div>
          </div>
        ))}
      </div>

      <div className={`${card} p-4 space-y-4`}>
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search user, API URL, model…"
              className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] text-sm text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#00A884]/50"
            />
          </div>
          <div className="flex gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0B141A]">
            {(['all', 'active', 'inactive'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold capitalize ${
                  filter === f ? 'bg-white dark:bg-[#00A884] text-slate-900 dark:text-white shadow-2xs' : 'text-slate-500'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        {shown.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            {loading ? 'Loading…' : 'No user API keys yet.'}
          </div>
        ) : (
          <div className="overflow-x-auto -mx-4">
            <table className="w-full min-w-[980px] text-xs">
              <thead>
                <tr className="text-left text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                  <th className="px-4 py-2 font-semibold">User</th>
                  <th className="px-4 py-2 font-semibold">API URL</th>
                  <th className="px-4 py-2 font-semibold">API Key</th>
                  <th className="px-4 py-2 font-semibold">Model</th>
                  <th className="px-4 py-2 font-semibold">Status</th>
                  <th className="px-4 py-2 font-semibold">Usage</th>
                  <th className="px-4 py-2 font-semibold">Dates</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {shown.map((it) => {
                  const st = STATUS_STYLE[it.status] || STATUS_STYLE.pending;
                  const show = Boolean(visible[it.id]);
                  return (
                    <tr key={it.id} className="align-top text-slate-800 dark:text-slate-200">
                      <td className="px-4 py-3 max-w-[200px]">
                        <div className="font-semibold break-words">{it.userLabel}</div>
                        <div className="text-[10px] text-slate-400 font-mono break-all">{it.userId}</div>
                      </td>
                      <td className="px-4 py-3 max-w-[220px]">
                        <div className="font-mono break-all">{it.apiUrl}</div>
                        <div className="text-[10px] text-slate-400">{it.provider}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <code className="font-mono break-all max-w-[230px]">
                            {show && it.apiKey ? it.apiKey : masked(it.apiKey, it.last4)}
                          </code>
                          {it.keyReadable && (
                            <>
                              <button
                                type="button"
                                onClick={() => setVisible((v) => ({ ...v, [it.id]: !v[it.id] }))}
                                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                                title={show ? 'Hide key' : 'Show key'}
                              >
                                {show ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => void copy(it.id, it.apiKey)}
                                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                                title="Copy key"
                              >
                                {copied === it.id ? (
                                  <Check className="w-3.5 h-3.5 text-[#00A884]" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </>
                          )}
                        </div>
                        {!it.keyReadable && <div className="text-[10px] text-red-500">Stored key cannot be decrypted</div>}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-mono break-all">{it.model || '—'}</div>
                        <div className="text-[10px] text-slate-400">{it.modelsCount} models available</div>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${st.cls}`}>
                          {st.label}
                        </span>
                        {it.lastError && <div className="text-[10px] text-red-500 mt-1 max-w-[180px] break-words">{it.lastError}</div>}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div>{it.requests} requests</div>
                        <div className="text-slate-500">{it.jobsCompleted} books done</div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-[11px] text-slate-500">
                        <div>Added {fmtDate(it.createdAt)}</div>
                        {it.activatedAt && <div>Activated {fmtDate(it.activatedAt)}</div>}
                        {it.lastUsedAt && <div>Last used {fmtDate(it.lastUsedAt)}</div>}
                        {it.removedByUserAt && <div>Removed {fmtDate(it.removedByUserAt)}</div>}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => void remove(it)}
                          className="p-1.5 rounded-lg text-red-500 hover:bg-red-500/10"
                          title="Delete record"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
