import type { ReadingDailyStat } from "./types";

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Formats a Date into local YYYY-MM-DD key.
 */
export function formatLocalDateKey(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Validates a client-supplied YYYY-MM-DD date key (must be a real calendar date
 * and within ±3 days of server UTC today unless `allowHistorical` is set).
 */
export function sanitizeDateKey(
  raw: unknown,
  opts: { allowHistorical?: boolean; now?: Date } = {}
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!DATE_KEY_RE.test(trimmed)) return null;
  const [yStr, mStr, dStr] = trimmed.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (
    utc.getUTCFullYear() !== y ||
    utc.getUTCMonth() !== m - 1 ||
    utc.getUTCDate() !== d
  ) {
    return null;
  }
  if (!opts.allowHistorical) {
    const now = opts.now ?? new Date();
    const todayUtc = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate()
    );
    const diffDays = Math.abs(utc.getTime() - todayUtc) / 86_400_000;
    if (diffDays > 2) return null;
  }
  return trimmed;
}

/**
 * Shifts a YYYY-MM-DD date key by `deltaDays` in UTC calendar math.
 */
export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/**
 * Computes current streak (ending on `todayKey` or yesterday if today not yet active)
 * and all-time longest streak across active reading date keys.
 */
export function computeReadingStreaks(
  activeDateKeys: string[],
  todayKey: string
): { currentStreakDays: number; longestStreakDays: number } {
  const unique = Array.from(
    new Set(activeDateKeys.filter((k) => DATE_KEY_RE.test(k)))
  ).sort();
  if (unique.length === 0) {
    return { currentStreakDays: 0, longestStreakDays: 0 };
  }

  const activeSet = new Set(unique);

  // Compute longest streak across sorted unique dates
  let longest = 1;
  let run = 1;
  for (let i = 1; i < unique.length; i++) {
    const expectedNext = shiftDateKey(unique[i - 1], 1);
    if (unique[i] === expectedNext) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 1;
    }
  }

  // Current streak: counts back from todayKey, or from yesterday if today has no activity yet
  let cursor = activeSet.has(todayKey)
    ? todayKey
    : activeSet.has(shiftDateKey(todayKey, -1))
    ? shiftDateKey(todayKey, -1)
    : null;

  let current = 0;
  while (cursor && activeSet.has(cursor)) {
    current += 1;
    cursor = shiftDateKey(cursor, -1);
  }

  return { currentStreakDays: current, longestStreakDays: longest };
}

/**
 * Builds a contiguous daily series of `days` length ending on `todayKey`,
 * filling missing days with zero activity.
 */
export function buildContiguousDailySeries(
  rows: ReadingDailyStat[],
  todayKey: string,
  days: number
): ReadingDailyStat[] {
  const count = Math.max(7, Math.min(366, Math.floor(days)));
  const byDate = new Map<string, ReadingDailyStat>();
  for (const r of rows) {
    byDate.set(r.date, r);
  }
  const out: ReadingDailyStat[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const date = shiftDateKey(todayKey, -i);
    const hit = byDate.get(date);
    out.push(
      hit ?? {
        date,
        seconds: 0,
        pages: 0,
        booksCount: 0,
      }
    );
  }
  return out;
}

/**
 * Maps daily reading seconds into a 0..4 intensity bucket for the heatmap.
 */
export function getHeatmapLevel(seconds: number): 0 | 1 | 2 | 3 | 4 {
  if (seconds <= 0) return 0;
  if (seconds < 10 * 60) return 1; // < 10 min
  if (seconds < 30 * 60) return 2; // 10 - 30 min
  if (seconds < 60 * 60) return 3; // 30 - 60 min
  return 4; // >= 60 min
}

export function formatReadingDuration(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  if (secs === 0) return "0 分钟";
  if (secs < 60) return "< 1 分钟";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs} 小时 ${remMins} 分` : `${hrs} 小时`;
}
