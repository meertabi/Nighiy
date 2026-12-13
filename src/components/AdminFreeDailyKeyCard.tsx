import React, { useCallback, useEffect, useState } from 'react';
import { Gift, Loader2, Power, RefreshCw } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';

/**
 * Admin switch for the free daily translation key ("Ask Miko for Free Key").
 * OFF  -> the row disappears from every user's Translate section and Miko stops giving free keys.
 * ON   -> the row comes back, with the engine chosen here (Nova today, any new API tomorrow).
 */
interface FreeDailyPromo {
  enabled: boolean;
  tier: string;
  basicMinutes: number;
  premiumMinutes: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

interface FreeDailyEngine {
  id: string;
  label: string;
  publicLabel: string;
  status?: string;
}

interface FreeDailyResponse {
  promo: FreeDailyPromo;
  publicLabel: string;
  engines: FreeDailyEngine[];
}

export function AdminFreeDailyKeyCard({ onChanged }: { onChanged?: () => void }) {
  const { showToast } = useToast();
  const [data, setData] = useState<FreeDailyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [tier, setTier] = useState('nova');
  const [basicMinutes, setBasicMinutes] = useState(60);
  const [premiumMinutes, setPremiumMinutes] = useState(120);

  const apply = (res: FreeDailyResponse) => {
    setData(res);
    setTier(res.promo.tier);
    setBasicMinutes(res.promo.basicMinutes);
    setPremiumMinutes(res.promo.premiumMinutes);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      apply(await adminApiRequest<FreeDailyResponse>('/khuljasimsim/translate/free-daily'));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load the free daily key setting.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (patch: Partial<FreeDailyPromo>, okMsg: string) => {
    setSaving(true);
    try {
      const res = await adminApiRequest<FreeDailyResponse>('/khuljasimsim/translate/free-daily', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      apply(res);
      showToast(okMsg, 'success');
      onChanged?.();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save the free daily key setting.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const promo = data?.promo;
  const enabled = Boolean(promo?.enabled);
  const engines = data?.engines || [];
  const dirty =
    !!promo && (tier !== promo.tier || basicMinutes !== promo.basicMinutes || premiumMinutes !== promo.premiumMinutes);
  const selected = engines.find((e) => e.id === tier);

  return (
    <div
      data-testid="admin-free-daily-card"
      className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className={`p-2 rounded-xl ${enabled ? 'bg-cyan-500/15 text-cyan-600' : 'bg-slate-500/15 text-slate-500'}`}>
            <Gift className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-display font-bold text-slate-900 dark:text-white">
              Free Daily Key (Ask Miko)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {loading && !promo
                ? 'Loading…'
                : enabled
                  ? `ON — every user sees "Ask Miko for Free Key" and gets 1 free ${data?.publicLabel || ''} pass per 24h.`
                  : 'OFF — "Ask Miko for Free Key" is hidden for all users and Miko gives no free keys.'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void load()}
            className="w-9 h-9 rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300"
            title="Refresh"
            aria-label="Refresh free daily key setting"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            data-testid="free-daily-toggle"
            disabled={saving || !promo}
            onClick={() =>
              void save(
                enabled ? { enabled: false } : { enabled: true, tier, basicMinutes, premiumMinutes },
                enabled
                  ? 'Free daily key turned OFF for all users.'
                  : `Free daily key turned ON (${selected?.publicLabel || tier}) for all users.`
              )
            }
            className={`px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 min-h-[38px] disabled:opacity-50 ${
              enabled
                ? 'bg-rose-600 hover:bg-rose-700 text-white'
                : 'bg-[#00A884] hover:bg-[#019474] text-white'
            }`}
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Power className="w-3.5 h-3.5" />}
            {enabled ? 'Turn OFF' : 'Turn ON'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className="space-y-1.5 sm:col-span-1">
          <span className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Free engine</span>
          <select
            data-testid="free-daily-engine"
            value={tier}
            onChange={(e) => setTier(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white"
          >
            {engines.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
                {e.status && e.status !== 'live' ? ' — not live' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1.5">
          <span className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Basic users (minutes)</span>
          <input
            type="number"
            min={5}
            max={1440}
            value={basicMinutes}
            onChange={(e) => setBasicMinutes(Math.max(0, Number(e.target.value) || 0))}
            className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white"
          />
        </label>
        <label className="space-y-1.5">
          <span className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Premium users (minutes)</span>
          <input
            type="number"
            min={5}
            max={1440}
            value={premiumMinutes}
            onChange={(e) => setPremiumMinutes(Math.max(0, Number(e.target.value) || 0))}
            className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Users see only the public name ({selected?.publicLabel || '—'}). Turning OFF does not touch keys already
          activated; unused free keys stop working until you turn it ON again.
          {promo?.updatedAt ? ` Last change: ${new Date(promo.updatedAt).toLocaleString()}.` : ''}
        </p>
        <button
          type="button"
          data-testid="free-daily-save"
          disabled={saving || !dirty}
          onClick={() =>
            void save({ tier, basicMinutes, premiumMinutes }, `Saved: free engine is now ${selected?.publicLabel || tier}.`)
          }
          className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
        >
          Save engine & minutes
        </button>
      </div>
    </div>
  );
}
