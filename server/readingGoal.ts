import express from 'express';
import { db } from './db.ts';
import { type AuthedRequest, rateLimit, requireAuth, verifyCookieCsrf } from './auth.ts';

function isoWeekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function todayKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

function daysBetween(a: string, b: string): number {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return 999;
  return Math.round((tb - ta) / 86400000);
}

function getOrInitGoal(userId: string) {
  const now = new Date();
  const today = todayKey(now);
  const week = isoWeekKey(now);
  let row = db.prepare('SELECT * FROM book_reading_goals WHERE user_id = ?').get(userId) as
    | Record<string, any>
    | undefined;
  if (!row) {
    db.prepare(
      `INSERT INTO book_reading_goals (
        user_id, daily_minutes, streak_days, freezes_used_week, week_key,
        last_read_date, today_date, today_minutes, missed_date, repaired_date, updated_at
      ) VALUES (?, 15, 0, 0, ?, NULL, ?, 0, NULL, NULL, ?)`
    ).run(userId, week, today, now.toISOString());
    row = db.prepare('SELECT * FROM book_reading_goals WHERE user_id = ?').get(userId) as Record<string, any>;
  }

  let freezesUsed = Number(row.freezes_used_week || 0);
  let weekKey = String(row.week_key || week);
  if (weekKey !== week) {
    weekKey = week;
    freezesUsed = 0;
  }

  let todayMinutes = row.today_date === today ? Number(row.today_minutes || 0) : 0;
  let streakDays = Number(row.streak_days || 0);
  let missedDate: string | null = row.missed_date ? String(row.missed_date) : null;
  const lastRead: string | null = row.last_read_date ? String(row.last_read_date) : null;

  if (lastRead) {
    const gap = daysBetween(lastRead, today);
    if (gap === 2 && freezesUsed < 1) {
      // Automatic 1 skip per week protects the streak silently.
      freezesUsed += 1;
      missedDate = null;
      db.prepare(
        `UPDATE book_reading_goals
         SET freezes_used_week = ?, week_key = ?, missed_date = NULL, updated_at = ?
         WHERE user_id = ?`
      ).run(freezesUsed, weekKey, now.toISOString(), userId);
    } else if (gap === 2 && freezesUsed >= 1 && row.repaired_date !== lastRead) {
      const yesterday = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
      missedDate = yesterday;
    } else if (gap > 2) {
      streakDays = 0;
      missedDate = null;
    }
  }

  return {
    dailyMinutes: Number(row.daily_minutes || 15),
    streakDays,
    freezesUsedThisWeek: freezesUsed,
    freezesRemainingThisWeek: Math.max(0, 1 - freezesUsed),
    todayMinutes: Math.round(todayMinutes * 10) / 10,
    todayDate: today,
    lastReadDate: lastRead,
    missedDate,
    canRepair: Boolean(missedDate && row.repaired_date !== missedDate),
  };
}

export function createReadingGoalRouter() {
  const router = express.Router();

  router.get('/books/goal', requireAuth, (req: AuthedRequest, res) => {
    res.json(getOrInitGoal(req.userId!));
  });

  router.put(
    '/books/goal',
    requireAuth,
    verifyCookieCsrf,
    rateLimit('book_goal_put', 60, 60_000),
    (req: AuthedRequest, res) => {
      const userId = req.userId!;
      const current = getOrInitGoal(userId);
      const body = (req.body || {}) as { dailyMinutes?: unknown; addMinutes?: unknown };
      const now = new Date();
      const today = todayKey(now);
      const week = isoWeekKey(now);

      let dailyMinutes = current.dailyMinutes;
      if (body.dailyMinutes !== undefined) {
        dailyMinutes = Math.max(1, Math.min(240, Math.round(Number(body.dailyMinutes) || 15)));
      }
      let todayMinutes = current.todayMinutes;
      let streakDays = current.streakDays;
      let lastReadDate = current.lastReadDate;
      if (body.addMinutes !== undefined) {
        const delta = Math.max(0, Math.min(180, Number(body.addMinutes) || 0));
        todayMinutes = Math.round((todayMinutes + delta) * 10) / 10;
        if (todayMinutes >= dailyMinutes && lastReadDate !== today) {
          streakDays =
            lastReadDate && daysBetween(lastReadDate, today) <= 2 ? streakDays + 1 : 1;
          lastReadDate = today;
        }
      }

      db.prepare(
        `UPDATE book_reading_goals
         SET daily_minutes = ?, today_date = ?, today_minutes = ?, streak_days = ?,
             last_read_date = ?, week_key = ?, updated_at = ?
         WHERE user_id = ?`
      ).run(
        dailyMinutes,
        today,
        todayMinutes,
        streakDays,
        lastReadDate,
        week,
        now.toISOString(),
        userId
      );

      res.json(getOrInitGoal(userId));
    }
  );

  router.post(
    '/books/goal/repair',
    requireAuth,
    verifyCookieCsrf,
    rateLimit('book_goal_repair', 10, 60_000),
    (req: AuthedRequest, res) => {
      const userId = req.userId!;
      const current = getOrInitGoal(userId);
      if (!current.canRepair || !current.missedDate) {
        res.status(409).json({ error: 'No missed day is available to repair right now.' });
        return;
      }
      const now = new Date();
      db.prepare(
        `UPDATE book_reading_goals
         SET last_read_date = ?, repaired_date = ?, missed_date = NULL, updated_at = ?
         WHERE user_id = ?`
      ).run(current.missedDate, current.missedDate, now.toISOString(), userId);
      res.json(getOrInitGoal(userId));
    }
  );

  return router;
}
