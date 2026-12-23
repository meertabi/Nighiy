import React, { useCallback, useEffect, useState } from 'react';
import { Flame, RotateCcw, Snowflake } from 'lucide-react';
import { apiRequest, getAuthToken } from '../../lib/api.ts';

interface ReadingGoalState {
  dailyMinutes: number;
  streakDays: number;
  freezesUsedThisWeek: number;
  freezesRemainingThisWeek: number;
  todayMinutes: number;
  canRepair: boolean;
  missedDate: string | null;
}

const PRESETS = [5, 15, 30];

export function ReadingGoalCard() {
  const [goal, setGoal] = useState<ReadingGoalState | null>(null);
  const [editing, setEditing] = useState(false);
  const [customMin, setCustomMin] = useState('20');

  const load = useCallback(async () => {
    if (!getAuthToken()) return;
    try {
      const data = await apiRequest<ReadingGoalState>('/books/goal');
      setGoal(data);
      setCustomMin(String(data.dailyMinutes));
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!goal) return null;

  const pct = Math.min(100, Math.round((goal.todayMinutes / Math.max(1, goal.dailyMinutes)) * 100));
  const r = 24;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ - (pct / 100) * circ;

  const updateTarget = async (mins: number) => {
    const safe = Math.max(1, Math.min(240, Math.round(mins)));
    try {
      const next = await apiRequest<ReadingGoalState>('/books/goal', {
        method: 'PUT',
        body: JSON.stringify({ dailyMinutes: safe }),
      });
      setGoal(next);
      setEditing(false);
    } catch {
      // silent
    }
  };

  const repair = async () => {
    try {
      const next = await apiRequest<ReadingGoalState>('/books/goal/repair', { method: 'POST' });
      setGoal(next);
    } catch {
      // silent
    }
  };

  return (
    <div className="rounded-2xl bg-white/80 dark:bg-[#1C1C1E]/85 border border-black/[0.06] dark:border-white/[0.08] p-4 space-y-3">
      <div className="flex items-center gap-3.5">
        <div className="relative w-14 h-14 shrink-0">
          <svg className="w-14 h-14 -rotate-90" viewBox="0 0 60 60">
            <circle cx="30" cy="30" r={r} fill="none" stroke="currentColor" strokeWidth="5" className="text-black/[0.08] dark:text-white/[0.1]" />
            <circle
              cx="30"
              cy="30"
              r={r}
              fill="none"
              stroke="#00A884"
              strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray={circ}
              strokeDashoffset={dashOffset}
              className="transition-all duration-300"
            />
          </svg>
          <span className="absolute inset-0 flex items-center justify-center text-[11px] font-mono font-bold text-slate-800 dark:text-white">
            {pct}%
          </span>
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <p className="text-[14px] font-semibold text-slate-900 dark:text-white">
              {Math.round(goal.todayMinutes)} / {goal.dailyMinutes} min today
            </p>
            <button
              type="button"
              onClick={() => setEditing((v) => !v)}
              className="text-[11px] font-semibold text-[#00A884]"
            >
              Edit
            </button>
          </div>
          <p className="text-[12px] text-slate-500 dark:text-zinc-400 flex items-center gap-2 mt-0.5 flex-wrap">
            <span className="inline-flex items-center gap-1">
              <Flame className="w-3.5 h-3.5 text-orange-500" />
              {goal.streakDays} day streak
            </span>
            <span className="inline-flex items-center gap-1">
              <Snowflake className="w-3.5 h-3.5 text-sky-500" />
              {goal.freezesRemainingThisWeek} skip left this week
            </span>
          </p>
        </div>

        {goal.canRepair && (
          <button
            type="button"
            onClick={() => void repair()}
            className="px-2.5 py-1.5 rounded-xl bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-semibold inline-flex items-center gap-1 shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
            Repair
          </button>
        )}
      </div>

      {editing && (
        <div className="flex items-center gap-1.5 flex-wrap pt-1 border-t border-black/[0.06] dark:border-white/[0.08]">
          {PRESETS.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => void updateTarget(m)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                goal.dailyMinutes === m
                  ? 'bg-[#00A884] text-white'
                  : 'bg-black/[0.05] dark:bg-white/[0.08] text-slate-700 dark:text-slate-200'
              }`}
            >
              {m}m
            </button>
          ))}
          <input
            type="number"
            min={1}
            max={240}
            value={customMin}
            onChange={(e) => setCustomMin(e.target.value)}
            className="w-16 px-2 py-1.5 rounded-lg text-xs bg-black/[0.04] dark:bg-white/[0.08] text-slate-900 dark:text-white border border-black/10 dark:border-white/10"
            aria-label="Custom minutes"
          />
          <button
            type="button"
            onClick={() => void updateTarget(Number(customMin))}
            className="px-3 py-1.5 rounded-lg bg-[#00A884] text-white text-xs font-semibold"
          >
            Save
          </button>
        </div>
      )}
    </div>
  );
}
