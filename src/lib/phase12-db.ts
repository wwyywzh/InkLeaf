import crypto from "node:crypto";
import { getBookById, getDb } from "./db";
import {
  buildContiguousDailySeries,
  computeReadingStreaks,
  formatLocalDateKey,
  sanitizeDateKey,
  shiftDateKey,
} from "./reading-stats";
import type {
  BilingualTargetLang,
  BookFormat,
  ReadingDailyStat,
  ReadingStatsSummary,
  ReadingTopBookStat,
} from "./types";

export function recordReadingHeartbeat(input: {
  bookId: string;
  durationSec: number;
  pagesDelta?: number;
  charsDelta?: number;
  dateKey?: string;
}): {
  ok: boolean;
  dateKey: string;
  totalDurationSec: number;
  totalPagesDelta: number;
} {
  const book = getBookById(input.bookId);
  if (!book) {
    return { ok: false, dateKey: "", totalDurationSec: 0, totalPagesDelta: 0 };
  }

  const durationSec = Math.max(
    1,
    Math.min(180, Math.round(Number(input.durationSec) || 0))
  );
  const pagesDelta = Math.max(
    0,
    Math.min(500, Math.round(Number(input.pagesDelta) || 0))
  );
  const charsDelta = Math.max(
    0,
    Math.min(200_000, Math.round(Number(input.charsDelta) || 0))
  );
  const dateKey =
    sanitizeDateKey(input.dateKey) ?? formatLocalDateKey(new Date());
  const now = Date.now();

  const db = getDb();
  const id = crypto.randomUUID();
  db.prepare(
    `
    INSERT INTO reading_sessions (
      id, book_id, date_key, duration_sec, pages_delta, chars_delta, started_at, ended_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(book_id, date_key) DO UPDATE SET
      duration_sec = duration_sec + excluded.duration_sec,
      pages_delta = pages_delta + excluded.pages_delta,
      chars_delta = chars_delta + excluded.chars_delta,
      ended_at = MAX(ended_at, excluded.ended_at),
      updated_at = excluded.updated_at
  `
  ).run(
    id,
    input.bookId,
    dateKey,
    durationSec,
    pagesDelta,
    charsDelta,
    now,
    now,
    now
  );

  const row = db
    .prepare(
      `SELECT duration_sec, pages_delta FROM reading_sessions WHERE book_id = ? AND date_key = ?`
    )
    .get(input.bookId, dateKey) as
    | { duration_sec: number; pages_delta: number }
    | undefined;

  return {
    ok: true,
    dateKey,
    totalDurationSec: row?.duration_sec ?? durationSec,
    totalPagesDelta: row?.pages_delta ?? pagesDelta,
  };
}

export function getReadingStatsSummary(opts: {
  days?: number;
  todayKey?: string;
  bookId?: string;
} = {}): ReadingStatsSummary {
  const db = getDb();
  const days = Math.max(7, Math.min(365, Math.floor(opts.days ?? 365)));
  const todayKey =
    sanitizeDateKey(opts.todayKey, { allowHistorical: false }) ??
    formatLocalDateKey(new Date());
  const startKey = shiftDateKey(todayKey, -(days - 1));
  const weekStartKey = shiftDateKey(todayKey, -6);
  const monthStartKey = shiftDateKey(todayKey, -29);
  const queryStartKey = startKey < monthStartKey ? startKey : monthStartKey;
  const bookFilter = opts.bookId?.trim() || "";

  const dailyRows = (
    bookFilter
      ? db
          .prepare(
            `
            SELECT
              date_key AS date,
              SUM(duration_sec) AS seconds,
              SUM(pages_delta) AS pages,
              COUNT(DISTINCT book_id) AS booksCount
            FROM reading_sessions
            WHERE book_id = ? AND date_key >= ? AND date_key <= ?
            GROUP BY date_key
            ORDER BY date_key ASC
          `
          )
          .all(bookFilter, queryStartKey, todayKey)
      : db
          .prepare(
            `
            SELECT
              date_key AS date,
              SUM(duration_sec) AS seconds,
              SUM(pages_delta) AS pages,
              COUNT(DISTINCT book_id) AS booksCount
            FROM reading_sessions
            WHERE date_key >= ? AND date_key <= ?
            GROUP BY date_key
            ORDER BY date_key ASC
          `
          )
          .all(queryStartKey, todayKey)
  ) as ReadingDailyStat[];

  const allActiveDatesRows = (
    bookFilter
      ? db
          .prepare(
            `SELECT DISTINCT date_key FROM reading_sessions WHERE book_id = ? AND duration_sec > 0 AND date_key <= ?`
          )
          .all(bookFilter, todayKey)
      : db
          .prepare(
            `SELECT DISTINCT date_key FROM reading_sessions WHERE duration_sec > 0 AND date_key <= ?`
          )
          .all(todayKey)
  ) as Array<{ date_key: string }>;

  const allTimeRow = (
    bookFilter
      ? db
          .prepare(
            `SELECT COALESCE(SUM(duration_sec), 0) AS totalSeconds FROM reading_sessions WHERE book_id = ? AND date_key <= ?`
          )
          .get(bookFilter, todayKey)
      : db
          .prepare(
            `SELECT COALESCE(SUM(duration_sec), 0) AS totalSeconds FROM reading_sessions WHERE date_key <= ?`
          )
          .get(todayKey)
  ) as { totalSeconds: number };

  const activeDateKeys = allActiveDatesRows.map((r) => r.date_key);
  const { currentStreakDays, longestStreakDays } = computeReadingStreaks(
    activeDateKeys,
    todayKey
  );

  const rangeDailyRows = dailyRows.filter((d) => d.date >= startKey);
  const daily = buildContiguousDailySeries(rangeDailyRows, todayKey, days);

  let todaySeconds = 0;
  let weekSeconds = 0;
  let monthSeconds = 0;
  for (const d of dailyRows) {
    if (d.date === todayKey) todaySeconds += d.seconds;
    if (d.date >= weekStartKey && d.date <= todayKey) weekSeconds += d.seconds;
    if (d.date >= monthStartKey && d.date <= todayKey) monthSeconds += d.seconds;
  }

  // Book status counts (aligned with Bookshelf deriveReadingStatus semantics)
  const statusRows = (
    bookFilter
      ? db
          .prepare(
            `
            SELECT
              b.reading_status AS manual_status,
              b.last_opened_at AS last_opened_at,
              rp.updated_at AS progress_updated_at,
              COALESCE(rp.percentage, 0) AS percentage
            FROM books b
            LEFT JOIN reading_progress rp ON rp.book_id = b.id
            WHERE b.id = ?
          `
          )
          .all(bookFilter)
      : db
          .prepare(
            `
            SELECT
              b.reading_status AS manual_status,
              b.last_opened_at AS last_opened_at,
              rp.updated_at AS progress_updated_at,
              COALESCE(rp.percentage, 0) AS percentage
            FROM books b
            LEFT JOIN reading_progress rp ON rp.book_id = b.id
          `
          )
          .all()
  ) as Array<{
    manual_status: string | null;
    last_opened_at: number | null;
    progress_updated_at: number | null;
    percentage: number;
  }>;

  let booksFinished = 0;
  let booksReading = 0;
  for (const r of statusRows) {
    const status =
      r.manual_status === "finished" ||
      r.manual_status === "reading" ||
      r.manual_status === "unread"
        ? r.manual_status
        : r.percentage >= 98
        ? "finished"
        : r.percentage > 0 ||
          r.last_opened_at != null ||
          r.progress_updated_at != null
        ? "reading"
        : "unread";
    if (status === "finished") booksFinished++;
    else if (status === "reading") booksReading++;
  }

  const topBookRows = (
    bookFilter
      ? db
          .prepare(
            `
            SELECT
              b.id AS bookId,
              b.title AS title,
              b.author AS author,
              b.format AS format,
              CASE WHEN b.cover_path IS NOT NULL AND b.cover_path != '' THEN 1 ELSE 0 END AS hasCover,
              SUM(rs.duration_sec) AS totalSeconds,
              SUM(rs.pages_delta) AS totalPages,
              COALESCE(rp.percentage, 0) AS percentage,
              MAX(rs.ended_at) AS lastReadAt
            FROM reading_sessions rs
            INNER JOIN books b ON b.id = rs.book_id
            LEFT JOIN reading_progress rp ON rp.book_id = b.id
            WHERE b.id = ? AND rs.date_key <= ?
            GROUP BY b.id
            ORDER BY totalSeconds DESC, lastReadAt DESC
            LIMIT 12
          `
          )
          .all(bookFilter, todayKey)
      : db
          .prepare(
            `
            SELECT
              b.id AS bookId,
              b.title AS title,
              b.author AS author,
              b.format AS format,
              CASE WHEN b.cover_path IS NOT NULL AND b.cover_path != '' THEN 1 ELSE 0 END AS hasCover,
              SUM(rs.duration_sec) AS totalSeconds,
              SUM(rs.pages_delta) AS totalPages,
              COALESCE(rp.percentage, 0) AS percentage,
              MAX(rs.ended_at) AS lastReadAt
            FROM reading_sessions rs
            INNER JOIN books b ON b.id = rs.book_id
            LEFT JOIN reading_progress rp ON rp.book_id = b.id
            WHERE rs.date_key <= ?
            GROUP BY b.id
            ORDER BY totalSeconds DESC, lastReadAt DESC
            LIMIT 12
          `
          )
          .all(todayKey)
  ) as Array<{
    bookId: string;
    title: string;
    author: string;
    format: BookFormat;
    hasCover: number;
    totalSeconds: number;
    totalPages: number;
    percentage: number;
    lastReadAt: number;
  }>;

  const topBooks: ReadingTopBookStat[] = topBookRows.map((r) => ({
    bookId: r.bookId,
    title: r.title,
    author: r.author,
    format: r.format || "epub",
    hasCover: Boolean(r.hasCover),
    totalSeconds: Number(r.totalSeconds) || 0,
    totalPages: Number(r.totalPages) || 0,
    percentage: Number(r.percentage) || 0,
    lastReadAt: Number(r.lastReadAt) || 0,
  }));

  return {
    totalSeconds: Number(allTimeRow?.totalSeconds) || 0,
    todaySeconds,
    weekSeconds,
    monthSeconds,
    currentStreakDays,
    longestStreakDays,
    activeDays: activeDateKeys.length,
    totalBooks: statusRows.length,
    booksFinished,
    booksReading,
    daily,
    topBooks,
  };
}

// ─── Bilingual Chapter Translation Cache ─────────────────────────────

export function hashParagraphForTranslation(text: string): string {
  return crypto
    .createHash("sha256")
    .update(text.trim())
    .digest("hex")
    .slice(0, 24);
}

export function getCachedChapterTranslations(
  bookId: string,
  spineIndex: number,
  targetLang: BilingualTargetLang,
  hashes: string[]
): Map<string, string> {
  const result = new Map<string, string>();
  if (hashes.length === 0) return result;
  const db = getDb();
  const placeholders = hashes.map(() => "?").join(",");
  const rows = db
    .prepare(
      `
      SELECT para_hash, translated_text
      FROM chapter_translations
      WHERE book_id = ? AND spine_index = ? AND target_lang = ? AND para_hash IN (${placeholders})
    `
    )
    .all(bookId, spineIndex, targetLang, ...hashes) as Array<{
    para_hash: string;
    translated_text: string;
  }>;
  for (const row of rows) {
    result.set(row.para_hash, row.translated_text);
  }
  return result;
}

export function saveChapterTranslations(
  bookId: string,
  spineIndex: number,
  targetLang: BilingualTargetLang,
  entries: Array<{ hash: string; translatedText: string }>
): void {
  if (entries.length === 0) return;
  const db = getDb();
  const now = Date.now();
  const stmt = db.prepare(
    `
    INSERT INTO chapter_translations (
      book_id, spine_index, target_lang, para_hash, translated_text, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(book_id, spine_index, target_lang, para_hash) DO UPDATE SET
      translated_text = excluded.translated_text,
      updated_at = excluded.updated_at
  `
  );
  const tx = db.transaction(
    (items: Array<{ hash: string; translatedText: string }>) => {
      for (const item of items) {
        if (!item.hash || !item.translatedText) continue;
        stmt.run(
          bookId,
          spineIndex,
          targetLang,
          item.hash,
          item.translatedText,
          now
        );
      }
    }
  );
  tx(entries);
}
