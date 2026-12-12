import React from 'react';
import { useLiquidGlassPref, type LiquidGlassPref } from '../lib/liquidGlass.ts';

const OPTIONS: { value: LiquidGlassPref; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
];

/** Settings row: Liquid Glass effects Auto / On / Off (saved on this device only). */
export function LiquidGlassSettingRow() {
  const [pref, setPref, active] = useLiquidGlassPref();
  return (
    <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div>
        <p className="text-[15px] font-medium text-slate-900 dark:text-white">Liquid Glass Effects</p>
        <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
          {pref === 'auto'
            ? `Auto: ${active ? 'on for this device' : 'off to keep this device fast'}.`
            : 'Saved on this device only.'}
        </p>
      </div>
      <div className="inline-flex items-center gap-1 p-1 rounded-full bg-black/[0.06] dark:bg-zinc-800 shrink-0 self-start sm:self-center">
        {OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => setPref(o.value)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 min-h-[34px] transition-all ${
              pref === o.value ? 'bg-[#21C063] text-white shadow-xs' : 'text-slate-600 dark:text-zinc-300'
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
