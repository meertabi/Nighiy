import React from 'react';
import { LayoutGroup, motion } from 'motion/react';
import { useLiquidGlassPref, type LiquidGlassPref } from '../lib/liquidGlass.ts';
import { IOS_SPRING } from '../lib/motionPresets.ts';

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
      <LayoutGroup id="lg-pref-segment">
        <div
          role="radiogroup"
          aria-label="Liquid Glass mode"
          className="inline-flex items-center gap-0.5 p-1 rounded-full bg-black/[0.06] dark:bg-zinc-800/90 shadow-[inset_0_1px_2px_rgba(0,0,0,0.08)] dark:shadow-[inset_0_1px_3px_rgba(0,0,0,0.35)] shrink-0 self-start sm:self-center"
        >
          {OPTIONS.map((o) => {
            const isOn = pref === o.value;
            return (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={isOn}
                onClick={() => setPref(o.value)}
                className={`relative px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center justify-center gap-1.5 min-h-[34px] transition-colors active:scale-95 ${
                  isOn ? 'text-white' : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {isOn && (
                  <motion.span
                    layoutId="lg-pref-thumb"
                    transition={IOS_SPRING}
                    className="absolute inset-0 rounded-full bg-[#21C063] shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_4px_12px_-4px_rgba(33,192,99,0.55)]"
                  />
                )}
                <span className="relative z-10">{o.label}</span>
              </button>
            );
          })}
        </div>
      </LayoutGroup>
    </div>
  );
}
