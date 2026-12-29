import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  AiMessage,
  AiSettings,
  Book,
  BookFormat,
  Bookmark,
  DEFAULT_AI_SETTINGS,
  DEFAULT_READER_SETTINGS,
  DEFAULT_TTS_SETTINGS,
  Highlight,
  HighlightColor,
  OpdsSource,
  ReaderSettings,
  ReadingAnchor,
  ReadingProgress,
  TtsSettings,
} from "./types";
import { parseAnchorJson, sanitizeAnchor, serializeAnchor } from "./anchors";
import { evictPdfCache } from "./pdf-parser";

export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(process.cwd(), "data");

export const BOOKS_DIR = path.join(DATA_DIR, "books");
export const COVERS_DIR = path.join(DATA_DIR, "covers");
export const FONTS_DIR = path.join(DATA_DIR, "fonts");
const DB_PATH = path.join(DATA_DIR, "reader.db");

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(BOOKS_DIR, { recursive: true });
  fs.mkdirSync(COVERS_DIR, { recursive: true });
  fs.mkdirSync(FONTS_DIR, { recursive: true });
}

declare global {
  // eslint-disable-next-line no-var
  var __epubReaderDb: Database.Database | undefined;
}

export function getDb(): Database.Database {
  if (global.__epubReaderDb) {
    return global.__epubReaderDb;
  }

  ensureDirs();
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  db.exec(`
    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '未知作者',
      description TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT '',
      file_path TEXT NOT NULL,
      cover_path TEXT,
      file_size INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      last_opened_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS reading_progress (
      book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
      cfi TEXT NOT NULL,
      percentage REAL NOT NULL DEFAULT 0,
      chapter_title TEXT NOT NULL DEFAULT '',
      spine_index INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bookmarks (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      cfi TEXT NOT NULL,
      label TEXT NOT NULL,
      percentage REAL NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bookmarks_book ON bookmarks(book_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS highlights (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      cfi_range TEXT NOT NULL,
      text TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT 'yellow',
      chapter_title TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_highlights_book ON highlights(book_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS ai_messages (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      context_text TEXT,
      chapter_title TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_messages_book ON ai_messages(book_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS ai_summaries (
      cache_key TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS opds_sources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      username TEXT NOT NULL DEFAULT '',
      password TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
  `);

  const ensureColumn = (
    table: string,
    column: string,
    definition: string
  ) => {
    const cols = db
      .prepare(`PRAGMA table_info(${table})`)
      .all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };

  ensureColumn("books", "content_hash", "TEXT");
  ensureColumn("books", "format", "TEXT NOT NULL DEFAULT 'epub'");
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_books_content_hash ON books(content_hash);`
  );
  ensureColumn("reading_progress", "anchor_json", "TEXT");
  ensureColumn("bookmarks", "anchor_json", "TEXT");
  ensureColumn("highlights", "anchor_json", "TEXT");

  global.__epubReaderDb = db;
  return db;
}

// ─── Books ──────────────────────────────────────────────────────────

export function computeBufferSha256(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

let legacyHashesBackfilled = false;

function backfillMissingBookHashesOnce() {
  if (legacyHashesBackfilled) return;
  legacyHashesBackfilled = true;

  const db = getDb();
  const missing = db
    .prepare(`SELECT id, file_path FROM books WHERE content_hash IS NULL`)
    .all() as Array<{ id: string; file_path: string }>;
  if (missing.length === 0) return;

  const updateStmt = db.prepare(
    `UPDATE books SET content_hash = ? WHERE id = ?`
  );
  for (const row of missing) {
    try {
      const absPath = path.join(BOOKS_DIR, path.basename(row.file_path));
      if (!fs.existsSync(absPath)) continue;
      // Stream-like chunked hashing avoids holding huge EPUBs in memory simultaneously
      const hash = crypto.createHash("sha256");
      const fd = fs.openSync(absPath, "r");
      try {
        const chunk = Buffer.allocUnsafe(64 * 1024);
        let bytesRead = 0;
        while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
          hash.update(chunk.subarray(0, bytesRead));
        }
      } finally {
        fs.closeSync(fd);
      }
      updateStmt.run(hash.digest("hex"), row.id);
    } catch {
      // Ignore unreadable legacy files; won't re-scan this process
    }
  }
}

export function findBookByHash(hash: string): Book | null {
  if (!hash) return null;
  const db = getDb();
  const direct = db
    .prepare(`SELECT id FROM books WHERE content_hash = ? LIMIT 1`)
    .get(hash) as { id: string } | undefined;
  if (direct) return getBookById(direct.id);

  // Lazy-backfill legacy rows uploaded before content_hash existed (once per process)
  backfillMissingBookHashesOnce();
  const afterBackfill = db
    .prepare(`SELECT id FROM books WHERE content_hash = ? LIMIT 1`)
    .get(hash) as { id: string } | undefined;
  return afterBackfill ? getBookById(afterBackfill.id) : null;
}

export function listBooks(): Book[] {
  const db = getDb();
  const rows = db
    .prepare(
      `
      SELECT
        b.*,
        rp.cfi,
        COALESCE(rp.percentage, 0) AS percentage,
        rp.chapter_title,
        rp.updated_at AS progress_updated_at
      FROM books b
      LEFT JOIN reading_progress rp ON rp.book_id = b.id
      ORDER BY COALESCE(rp.updated_at, b.last_opened_at, b.created_at) DESC
    `
    )
    .all() as Book[];
  return rows;
}

export function getBookById(id: string): Book | null {
  const db = getDb();
  const row = db
    .prepare(
      `
      SELECT
        b.*,
        rp.cfi,
        COALESCE(rp.percentage, 0) AS percentage,
        rp.chapter_title,
        rp.updated_at AS progress_updated_at
      FROM books b
      LEFT JOIN reading_progress rp ON rp.book_id = b.id
      WHERE b.id = ?
    `
    )
    .get(id) as Book | undefined;
  return row ?? null;
}

export function insertBook(book: {
  id: string;
  title: string;
  author: string;
  description: string;
  language: string;
  format?: BookFormat;
  content_hash?: string | null;
  file_path: string;
  cover_path: string | null;
  file_size: number;
}): Book {
  const db = getDb();
  const now = Date.now();
  db.prepare(
    `
    INSERT INTO books (id, title, author, description, language, format, content_hash, file_path, cover_path, file_size, created_at, last_opened_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
  `
  ).run(
    book.id,
    book.title,
    book.author,
    book.description,
    book.language,
    book.format ?? "epub",
    book.content_hash ?? null,
    book.file_path,
    book.cover_path,
    book.file_size,
    now
  );
  return getBookById(book.id)!;
}

/**
 * Atomically checks content_hash and inserts a book inside an IMMEDIATE SQLite
 * transaction so concurrent uploads of the same EPUB cannot create duplicate rows.
 */
export function insertBookOrGetDuplicate(book: {
  id: string;
  title: string;
  author: string;
  description: string;
  language: string;
  format?: BookFormat;
  content_hash?: string | null;
  file_path: string;
  cover_path: string | null;
  file_size: number;
}): { book: Book; duplicate: boolean } {
  const db = getDb();
  const runTx = db.transaction(() => {
    if (book.content_hash) {
      const existingRow = db
        .prepare(`SELECT id FROM books WHERE content_hash = ? LIMIT 1`)
        .get(book.content_hash) as { id: string } | undefined;
      if (existingRow) {
        const existingBook = getBookById(existingRow.id);
        if (existingBook) {
          return { book: existingBook, duplicate: true };
        }
      }
    }
    const created = insertBook(book);
    return { book: created, duplicate: false };
  });
  return runTx.immediate();
}

export function updateBookMetadata(
  id: string,
  patch: {
    title?: string;
    author?: string;
    description?: string;
    language?: string;
  }
): Book | null {
  const db = getDb();
  const existing = getBookById(id);
  if (!existing) return null;

  const title =
    patch.title !== undefined && patch.title.trim()
      ? patch.title.trim().slice(0, 300)
      : existing.title;
  const author =
    patch.author !== undefined
      ? (patch.author.trim() || "未知作者").slice(0, 200)
      : existing.author;
  const description =
    patch.description !== undefined
      ? patch.description.trim().slice(0, 4000)
      : existing.description;
  const language =
    patch.language !== undefined
      ? patch.language.trim().slice(0, 32)
      : existing.language;

  db.prepare(
    `UPDATE books SET title = ?, author = ?, description = ?, language = ? WHERE id = ?`
  ).run(title, author, description, language, id);

  return getBookById(id);
}

export function updateBookCover(
  id: string,
  coverFilename: string | null
): Book | null {
  const db = getDb();
  const existing = getBookById(id);
  if (!existing) return null;

  if (existing.cover_path && existing.cover_path !== coverFilename) {
    try {
      const oldAbs = path.join(COVERS_DIR, path.basename(existing.cover_path));
      if (fs.existsSync(oldAbs)) fs.unlinkSync(oldAbs);
    } catch {
      // ignore cleanup failure
    }
  }

  db.prepare(`UPDATE books SET cover_path = ? WHERE id = ?`).run(
    coverFilename,
    id
  );
  return getBookById(id);
}

export function touchBookOpened(id: string) {
  const db = getDb();
  db.prepare(`UPDATE books SET last_opened_at = ? WHERE id = ?`).run(
    Date.now(),
    id
  );
}

export function deleteBook(id: string): boolean {
  const db = getDb();
  const book = getBookById(id);
  if (!book) return false;

  db.prepare(`DELETE FROM books WHERE id = ?`).run(id);

  // Clean up files on disk
  try {
    const epubAbs = path.join(BOOKS_DIR, path.basename(book.file_path));
    evictPdfCache(epubAbs);
    if (fs.existsSync(epubAbs)) fs.unlinkSync(epubAbs);
  } catch {
    // ignore cleanup failure
  }
  if (book.cover_path) {
    try {
      const coverAbs = path.join(COVERS_DIR, path.basename(book.cover_path));
      if (fs.existsSync(coverAbs)) fs.unlinkSync(coverAbs);
    } catch {
      // ignore cleanup failure
    }
  }
  return true;
}

// ─── Reading Progress ───────────────────────────────────────────────

type ProgressRow = Omit<ReadingProgress, "anchor"> & {
  anchor_json?: string | null;
};

function mapProgressRow(row: ProgressRow): ReadingProgress {
  const { anchor_json, ...rest } = row;
  return {
    ...rest,
    anchor: parseAnchorJson(anchor_json),
  };
}

export function getProgress(bookId: string): ReadingProgress | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM reading_progress WHERE book_id = ?`)
    .get(bookId) as ProgressRow | undefined;
  return row ? mapProgressRow(row) : null;
}

export function upsertProgress(input: {
  book_id: string;
  cfi: string;
  percentage: number;
  chapter_title?: string;
  spine_index?: number;
  updated_at?: number;
  anchor?: ReadingAnchor | null;
}): ReadingProgress {
  const db = getDb();
  const now = input.updated_at ?? Date.now();
  const anchorJson = serializeAnchor(input.anchor);
  db.prepare(
    `
    INSERT INTO reading_progress (book_id, cfi, percentage, chapter_title, spine_index, updated_at, anchor_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(book_id) DO UPDATE SET
      cfi = excluded.cfi,
      percentage = excluded.percentage,
      chapter_title = excluded.chapter_title,
      spine_index = excluded.spine_index,
      updated_at = excluded.updated_at,
      anchor_json = CASE
        WHEN excluded.anchor_json IS NOT NULL THEN excluded.anchor_json
        WHEN excluded.cfi = reading_progress.cfi THEN reading_progress.anchor_json
        ELSE NULL
      END
  `
  ).run(
    input.book_id,
    input.cfi,
    Math.max(0, Math.min(100, input.percentage)),
    input.chapter_title ?? "",
    input.spine_index ?? 0,
    now,
    anchorJson
  );
  db.prepare(`UPDATE books SET last_opened_at = ? WHERE id = ?`).run(
    now,
    input.book_id
  );
  return getProgress(input.book_id)!;
}

// ─── Bookmarks ──────────────────────────────────────────────────────

type BookmarkRow = Omit<Bookmark, "anchor"> & {
  anchor_json?: string | null;
};

function mapBookmarkRow(row: BookmarkRow): Bookmark {
  const { anchor_json, ...rest } = row;
  return {
    ...rest,
    anchor: parseAnchorJson(anchor_json),
  };
}

export function listBookmarks(bookId: string): Bookmark[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM bookmarks WHERE book_id = ? ORDER BY created_at DESC`
    )
    .all(bookId) as BookmarkRow[];
  return rows.map(mapBookmarkRow);
}

export function createBookmark(input: {
  book_id: string;
  cfi: string;
  label: string;
  percentage: number;
  anchor?: ReadingAnchor | null;
}): Bookmark {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = Date.now();
  const cleanAnchor = sanitizeAnchor(input.anchor);
  const anchorJson = cleanAnchor ? JSON.stringify(cleanAnchor) : null;
  db.prepare(
    `INSERT INTO bookmarks (id, book_id, cfi, label, percentage, created_at, anchor_json) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.book_id,
    input.cfi,
    input.label,
    input.percentage,
    now,
    anchorJson
  );
  return {
    id,
    book_id: input.book_id,
    cfi: input.cfi,
    label: input.label,
    percentage: input.percentage,
    created_at: now,
    anchor: cleanAnchor,
  };
}

export function deleteBookmark(id: string, bookId: string): boolean {
  const db = getDb();
  const res = db
    .prepare(`DELETE FROM bookmarks WHERE id = ? AND book_id = ?`)
    .run(id, bookId);
  return res.changes > 0;
}

// ─── Highlights ─────────────────────────────────────────────────────

type HighlightRow = Omit<Highlight, "anchor"> & {
  anchor_json?: string | null;
};

function mapHighlightRow(row: HighlightRow): Highlight {
  const { anchor_json, ...rest } = row;
  return {
    ...rest,
    anchor: parseAnchorJson(anchor_json),
  };
}

export function listHighlights(bookId: string): Highlight[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM highlights WHERE book_id = ? ORDER BY created_at DESC`
    )
    .all(bookId) as HighlightRow[];
  return rows.map(mapHighlightRow);
}

export function createHighlight(input: {
  book_id: string;
  cfi_range: string;
  text: string;
  note?: string;
  color?: HighlightColor;
  chapter_title?: string;
  anchor?: ReadingAnchor | null;
}): Highlight {
  const db = getDb();
  const now = Date.now();
  const color = input.color ?? "yellow";
  const note = input.note ?? "";
  const chapterTitle = input.chapter_title ?? "";
  const cleanAnchor = sanitizeAnchor(input.anchor);
  const anchorJson = cleanAnchor ? JSON.stringify(cleanAnchor) : null;

  const existing = db
    .prepare(`SELECT * FROM highlights WHERE book_id = ? AND cfi_range = ?`)
    .get(input.book_id, input.cfi_range) as HighlightRow | undefined;

  if (existing) {
    const nextNote = note.length > 0 ? note : existing.note;
    const nextAnchorJson = anchorJson ?? existing.anchor_json ?? null;
    db.prepare(
      `UPDATE highlights SET color = ?, note = ?, anchor_json = ?, updated_at = ? WHERE id = ? AND book_id = ?`
    ).run(color, nextNote, nextAnchorJson, now, existing.id, input.book_id);
    return mapHighlightRow({
      ...existing,
      color,
      note: nextNote,
      anchor_json: nextAnchorJson,
      updated_at: now,
    });
  }

  const id = crypto.randomUUID();
  db.prepare(
    `
    INSERT INTO highlights (id, book_id, cfi_range, text, note, color, chapter_title, created_at, updated_at, anchor_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `
  ).run(
    id,
    input.book_id,
    input.cfi_range,
    input.text,
    note,
    color,
    chapterTitle,
    now,
    now,
    anchorJson
  );
  return {
    id,
    book_id: input.book_id,
    cfi_range: input.cfi_range,
    text: input.text,
    note,
    color,
    chapter_title: chapterTitle,
    created_at: now,
    updated_at: now,
    anchor: cleanAnchor,
  };
}

export function updateHighlight(
  id: string,
  bookId: string,
  patch: { note?: string; color?: HighlightColor }
): Highlight | null {
  const db = getDb();
  const existing = db
    .prepare(`SELECT * FROM highlights WHERE id = ? AND book_id = ?`)
    .get(id, bookId) as HighlightRow | undefined;
  if (!existing) return null;

  const nextNote = patch.note !== undefined ? patch.note : existing.note;
  const nextColor = patch.color !== undefined ? patch.color : existing.color;
  const now = Date.now();

  db.prepare(
    `UPDATE highlights SET note = ?, color = ?, updated_at = ? WHERE id = ? AND book_id = ?`
  ).run(nextNote, nextColor, now, id, bookId);

  return mapHighlightRow({
    ...existing,
    note: nextNote,
    color: nextColor,
    updated_at: now,
  });
}

export function deleteHighlight(id: string, bookId: string): boolean {
  const db = getDb();
  const res = db
    .prepare(`DELETE FROM highlights WHERE id = ? AND book_id = ?`)
    .run(id, bookId);
  return res.changes > 0;
}

// ─── AI Messages & Summary Cache ────────────────────────────────────

export function listAiMessages(bookId: string, limit = 60): AiMessage[] {
  const db = getDb();
  return db
    .prepare(
      `
      SELECT * FROM (
        SELECT * FROM ai_messages WHERE book_id = ? ORDER BY created_at DESC LIMIT ?
      ) ORDER BY created_at ASC
    `
    )
    .all(bookId, limit) as AiMessage[];
}

export function insertAiMessage(input: {
  book_id: string;
  role: "user" | "assistant";
  content: string;
  context_text?: string | null;
  chapter_title?: string | null;
}): AiMessage {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `
    INSERT INTO ai_messages (id, book_id, role, content, context_text, chapter_title, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `
  ).run(
    id,
    input.book_id,
    input.role,
    input.content,
    input.context_text ?? null,
    input.chapter_title ?? null,
    now
  );
  return {
    id,
    book_id: input.book_id,
    role: input.role,
    content: input.content,
    context_text: input.context_text ?? null,
    chapter_title: input.chapter_title ?? null,
    created_at: now,
  };
}

export function clearAiMessages(bookId: string) {
  const db = getDb();
  db.prepare(`DELETE FROM ai_messages WHERE book_id = ?`).run(bookId);
}

export function getCachedAiSummary(cacheKey: string): string | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT content FROM ai_summaries WHERE cache_key = ?`)
    .get(cacheKey) as { content: string } | undefined;
  return row?.content ?? null;
}

export function saveCachedAiSummary(
  cacheKey: string,
  bookId: string,
  content: string
) {
  const db = getDb();
  db.prepare(
    `
    INSERT INTO ai_summaries (cache_key, book_id, content, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET
      content = excluded.content,
      updated_at = excluded.updated_at
  `
  ).run(cacheKey, bookId, content, Date.now());
}

// ─── Settings ───────────────────────────────────────────────────────

export function getSettingRaw(key: string): string | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT value FROM settings WHERE key = ?`)
    .get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSettingRaw(key: string, value: string) {
  const db = getDb();
  db.prepare(
    `
    INSERT INTO settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `
  ).run(key, value, Date.now());
}

export function getReaderSettings(): ReaderSettings {
  const raw = getSettingRaw("reader_settings");
  if (!raw) return DEFAULT_READER_SETTINGS;
  try {
    const parsed = JSON.parse(raw) as Partial<ReaderSettings>;
    const legacyLayout = {
      ...(typeof parsed.fontSize === "number" ? { fontSize: parsed.fontSize } : {}),
      ...(typeof parsed.lineHeight === "number"
        ? { lineHeight: parsed.lineHeight }
        : {}),
      ...(typeof parsed.marginHorizontal === "number"
        ? { marginHorizontal: parsed.marginHorizontal }
        : {}),
      ...(typeof parsed.marginVertical === "number"
        ? { marginVertical: parsed.marginVertical }
        : {}),
      ...(parsed.spread === "auto" || parsed.spread === "none"
        ? { spread: parsed.spread }
        : {}),
    };
    return {
      ...DEFAULT_READER_SETTINGS,
      ...parsed,
      mobileLayout: {
        ...DEFAULT_READER_SETTINGS.mobileLayout,
        ...(parsed.mobileLayout
          ? parsed.mobileLayout
          : {
              ...legacyLayout,
              spread: "none" as const,
            }),
      },
      desktopLayout: {
        ...DEFAULT_READER_SETTINGS.desktopLayout,
        ...(parsed.desktopLayout ? parsed.desktopLayout : legacyLayout),
      },
    };
  } catch {
    return DEFAULT_READER_SETTINGS;
  }
}

export function saveReaderSettings(
  patch: Partial<ReaderSettings>
): ReaderSettings {
  const current = getReaderSettings();
  const merged: ReaderSettings = {
    ...current,
    ...patch,
    mobileLayout: {
      ...current.mobileLayout,
      ...(patch.mobileLayout || {}),
    },
    desktopLayout: {
      ...current.desktopLayout,
      ...(patch.desktopLayout || {}),
    },
  };
  setSettingRaw("reader_settings", JSON.stringify(merged));
  return merged;
}

export function getAiSettings(): AiSettings {
  const raw = getSettingRaw("ai_settings");
  let saved: Partial<AiSettings> = {};
  if (raw) {
    try {
      saved = JSON.parse(raw);
    } catch {
      saved = {};
    }
  }
  return {
    baseUrl: saved.baseUrl || process.env.OPENAI_BASE_URL || DEFAULT_AI_SETTINGS.baseUrl,
    apiKey: saved.apiKey || process.env.OPENAI_API_KEY || DEFAULT_AI_SETTINGS.apiKey,
    model: saved.model || process.env.OPENAI_MODEL || DEFAULT_AI_SETTINGS.model,
    systemPrompt: saved.systemPrompt || DEFAULT_AI_SETTINGS.systemPrompt,
  };
}

export function saveAiSettings(patch: Partial<AiSettings>): AiSettings {
  const current = getAiSettings();
  const merged: AiSettings = {
    baseUrl: patch.baseUrl !== undefined ? patch.baseUrl.trim() : current.baseUrl,
    apiKey: patch.apiKey !== undefined ? patch.apiKey.trim() : current.apiKey,
    model: patch.model !== undefined ? patch.model.trim() : current.model,
    systemPrompt:
      patch.systemPrompt !== undefined
        ? patch.systemPrompt.trim()
        : current.systemPrompt,
  };
  setSettingRaw("ai_settings", JSON.stringify(merged));
  return merged;
}

function getSavedTtsSettingsRaw(): Partial<TtsSettings> {
  const raw = getSettingRaw("tts_settings");
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as Partial<TtsSettings>)
      : {};
  } catch {
    return {};
  }
}

export function getTtsSettings(): TtsSettings {
  const saved = getSavedTtsSettingsRaw();
  return {
    ...DEFAULT_TTS_SETTINGS,
    ...saved,
    deepgramBaseUrl:
      saved.deepgramBaseUrl ||
      process.env.DEEPGRAM_BASE_URL ||
      DEFAULT_TTS_SETTINGS.deepgramBaseUrl,
    deepgramApiKey:
      saved.deepgramApiKey ||
      process.env.DEEPGRAM_API_KEY ||
      DEFAULT_TTS_SETTINGS.deepgramApiKey,
    deepgramVoice:
      saved.deepgramVoice || DEFAULT_TTS_SETTINGS.deepgramVoice,
  };
}

export function saveTtsSettings(patch: Partial<TtsSettings>): TtsSettings {
  const saved = getSavedTtsSettingsRaw();
  const merged: TtsSettings = {
    provider: patch.provider ?? saved.provider ?? DEFAULT_TTS_SETTINGS.provider,
    edgeVoice:
      patch.edgeVoice !== undefined
        ? patch.edgeVoice.trim()
        : saved.edgeVoice ?? DEFAULT_TTS_SETTINGS.edgeVoice,
    openaiBaseUrl:
      patch.openaiBaseUrl !== undefined
        ? patch.openaiBaseUrl.trim()
        : saved.openaiBaseUrl ?? DEFAULT_TTS_SETTINGS.openaiBaseUrl,
    openaiApiKey:
      patch.openaiApiKey !== undefined
        ? patch.openaiApiKey.trim()
        : saved.openaiApiKey ?? DEFAULT_TTS_SETTINGS.openaiApiKey,
    openaiModel:
      patch.openaiModel !== undefined
        ? patch.openaiModel.trim()
        : saved.openaiModel ?? DEFAULT_TTS_SETTINGS.openaiModel,
    openaiVoice:
      patch.openaiVoice !== undefined
        ? patch.openaiVoice.trim()
        : saved.openaiVoice ?? DEFAULT_TTS_SETTINGS.openaiVoice,
    deepgramBaseUrl:
      patch.deepgramBaseUrl !== undefined
        ? patch.deepgramBaseUrl.trim()
        : saved.deepgramBaseUrl ?? "",
    deepgramApiKey:
      patch.deepgramApiKey !== undefined
        ? patch.deepgramApiKey.trim()
        : saved.deepgramApiKey ?? "",
    deepgramVoice:
      patch.deepgramVoice !== undefined
        ? patch.deepgramVoice.trim()
        : saved.deepgramVoice ?? DEFAULT_TTS_SETTINGS.deepgramVoice,
    rate:
      typeof patch.rate === "number" && Number.isFinite(patch.rate)
        ? Math.max(0.5, Math.min(2.5, patch.rate))
        : typeof saved.rate === "number" && Number.isFinite(saved.rate)
        ? saved.rate
        : DEFAULT_TTS_SETTINGS.rate,
  };
  setSettingRaw("tts_settings", JSON.stringify(merged));
  return getTtsSettings();
}

// ─── OPDS Sources ───────────────────────────────────────────────────

export function listOpdsSources(): OpdsSource[] {
  const db = getDb();
  return db
    .prepare(`SELECT * FROM opds_sources ORDER BY created_at ASC`)
    .all() as OpdsSource[];
}

export function getOpdsSourceById(id: string): OpdsSource | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM opds_sources WHERE id = ?`)
    .get(id) as OpdsSource | undefined;
  return row ?? null;
}

export function createOpdsSource(input: {
  name: string;
  url: string;
  username?: string;
  password?: string;
}): OpdsSource {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = Date.now();
  const username = input.username?.trim() || "";
  const password = input.password || "";
  db.prepare(
    `INSERT INTO opds_sources (id, name, url, username, password, created_at) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, input.name.trim(), input.url.trim(), username, password, now);
  return {
    id,
    name: input.name.trim(),
    url: input.url.trim(),
    username,
    password,
    created_at: now,
  };
}

export function deleteOpdsSource(id: string): boolean {
  const db = getDb();
  const res = db.prepare(`DELETE FROM opds_sources WHERE id = ?`).run(id);
  return res.changes > 0;
}

