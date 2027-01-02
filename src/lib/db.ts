import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  AiCitation,
  AiMessage,
  AiModelProfile,
  AiRetrievalCoverage,
  AiSession,
  AiSettings,
  AiUsageModelBreakdown,
  AiUsageStats,
  Book,
  BookFormat,
  BookTtsPreferences,
  Bookmark,
  DEFAULT_AI_SETTINGS,
  DEFAULT_BOOK_TTS_PREFERENCES,
  DEFAULT_KOREADER_SETTINGS,
  DEFAULT_MCP_SETTINGS,
  DEFAULT_PDF_BOOK_PREFERENCES,
  DEFAULT_READER_SETTINGS,
  DEFAULT_TTS_SETTINGS,
  Highlight,
  HighlightColor,
  HighlightWithBook,
  KoreaderSettings,
  KoreaderSyncRecord,
  McpAuditLogEntry,
  McpSettings,
  McpWritePlan,
  McpWritePlanStatus,
  OpdsSource,
  PdfBookPreferences,
  PdfOcrPageRecord,
  ReaderSettings,
  ReadingAnchor,
  ReadingProgress,
  ReadingStatus,
  Shelf,
  SpoilerGranularity,
  Tag,
  TtsCodeBlockMode,
  TtsSettings,
  VocabReviewRating,
  VocabularyItem,
  VocabularyStats,
} from "./types";
import {
  isVocabMastered,
  normalizeVocabTerm,
  scheduleVocabReview,
  startOfLocalDayMs,
} from "./srs";
import { parseAnchorJson, sanitizeAnchor, serializeAnchor } from "./anchors";
import {
  computeKoreaderPartialMd5FromFile,
  getBookCandidateFilenameHashes,
  md5Hex,
  parseKoreaderProgressToWeb,
} from "./koreader";
import { sanitizePdfBookPreferences } from "./pdf-enhancements";
import { evictPdfCache } from "./pdf-parser";
import { sanitizePronunciationRules } from "./tts-preprocess";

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

    CREATE TABLE IF NOT EXISTS shelves (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS book_shelves (
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      shelf_id TEXT NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (book_id, shelf_id)
    );
    CREATE INDEX IF NOT EXISTS idx_book_shelves_shelf ON book_shelves(shelf_id, added_at DESC);

    CREATE TABLE IF NOT EXISTS tags (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS book_tags (
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
      PRIMARY KEY (book_id, tag_id)
    );
    CREATE INDEX IF NOT EXISTS idx_book_tags_tag ON book_tags(tag_id);

    CREATE TABLE IF NOT EXISTS pdf_ocr_pages (
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      page_num INTEGER NOT NULL,
      text TEXT NOT NULL,
      lang TEXT NOT NULL DEFAULT 'chi_sim+eng',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (book_id, page_num)
    );
    CREATE INDEX IF NOT EXISTS idx_pdf_ocr_book ON pdf_ocr_pages(book_id, page_num ASC);

    CREATE TABLE IF NOT EXISTS ai_sessions (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT '新对话',
      archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_sessions_book ON ai_sessions(book_id, archived ASC, updated_at DESC);

    CREATE TABLE IF NOT EXISTS koreader_sync_state (
      document TEXT PRIMARY KEY,
      book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
      username TEXT NOT NULL DEFAULT '',
      progress TEXT NOT NULL DEFAULT '',
      percentage REAL NOT NULL DEFAULT 0,
      device TEXT NOT NULL DEFAULT '',
      device_id TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_koreader_sync_book ON koreader_sync_state(book_id);

    CREATE TABLE IF NOT EXISTS book_pdf_preferences (
      book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
      prefs_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS book_tts_preferences (
      book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
      prefs_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reading_sessions (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      date_key TEXT NOT NULL,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      pages_delta INTEGER NOT NULL DEFAULT 0,
      chars_delta INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL,
      ended_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(book_id, date_key)
    );
    CREATE INDEX IF NOT EXISTS idx_reading_sessions_date ON reading_sessions(date_key DESC);
    CREATE INDEX IF NOT EXISTS idx_reading_sessions_book ON reading_sessions(book_id, date_key DESC);

    CREATE TABLE IF NOT EXISTS chapter_translations (
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      spine_index INTEGER NOT NULL,
      target_lang TEXT NOT NULL,
      para_hash TEXT NOT NULL,
      translated_text TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (book_id, spine_index, target_lang, para_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_chapter_translations_lookup ON chapter_translations(book_id, spine_index, target_lang);

    CREATE TABLE IF NOT EXISTS vocabulary (
      id TEXT PRIMARY KEY,
      term TEXT NOT NULL,
      normalized_term TEXT NOT NULL,
      book_key TEXT NOT NULL DEFAULT '',
      book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
      book_title TEXT NOT NULL DEFAULT '',
      chapter_title TEXT NOT NULL DEFAULT '',
      phonetic TEXT NOT NULL DEFAULT '',
      meaning TEXT NOT NULL DEFAULT '',
      translation TEXT NOT NULL DEFAULT '',
      context TEXT NOT NULL DEFAULT '',
      cfi_range TEXT NOT NULL DEFAULT '',
      anchor_json TEXT,
      lookup_mode TEXT NOT NULL DEFAULT 'dictionary',
      ease REAL NOT NULL DEFAULT 2.5,
      interval_days INTEGER NOT NULL DEFAULT 0,
      repetitions INTEGER NOT NULL DEFAULT 0,
      lapses INTEGER NOT NULL DEFAULT 0,
      due_at INTEGER NOT NULL DEFAULT 0,
      last_reviewed_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_vocabulary_unique_term ON vocabulary(normalized_term, book_key);
    CREATE INDEX IF NOT EXISTS idx_vocabulary_due ON vocabulary(due_at ASC);
    CREATE INDEX IF NOT EXISTS idx_vocabulary_book ON vocabulary(book_id);

    CREATE TABLE IF NOT EXISTS mcp_write_plans (
      id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      summary TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'planned',
      result_json TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      confirmed_at INTEGER,
      applied_at INTEGER,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mcp_write_plans_status ON mcp_write_plans(status, created_at DESC);

    CREATE TABLE IF NOT EXISTS mcp_audit_log (
      id TEXT PRIMARY KEY,
      plan_id TEXT,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      summary TEXT NOT NULL,
      entity_id TEXT,
      error TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mcp_audit_log_created ON mcp_audit_log(created_at DESC);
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
  ensureColumn("books", "koreader_hash", "TEXT");
  ensureColumn("books", "format", "TEXT NOT NULL DEFAULT 'epub'");
  ensureColumn("books", "series", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("books", "series_index", "REAL");
  ensureColumn("books", "reading_status", "TEXT");
  ensureColumn("books", "pdf_password", "TEXT NOT NULL DEFAULT ''");
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_books_content_hash ON books(content_hash);`
  );
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_books_koreader_hash ON books(koreader_hash);`
  );
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_books_series ON books(series, series_index);`
  );
  ensureColumn("reading_progress", "anchor_json", "TEXT");
  ensureColumn("bookmarks", "anchor_json", "TEXT");
  ensureColumn("highlights", "anchor_json", "TEXT");
  ensureColumn("ai_messages", "session_id", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("ai_messages", "model", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("ai_messages", "mode", "TEXT NOT NULL DEFAULT 'chat'");
  ensureColumn("ai_messages", "citations_json", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("ai_messages", "prompt_tokens", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("ai_messages", "completion_tokens", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("ai_messages", "total_tokens", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("ai_messages", "estimated_tokens", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("ai_messages", "retrieval_coverage_json", "TEXT NOT NULL DEFAULT ''");
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_ai_messages_session ON ai_messages(book_id, session_id, created_at ASC);`
  );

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

type RawBookRow = Omit<
  Book,
  "reading_status" | "reading_status_manual" | "shelf_ids" | "tags" | "is_encrypted"
> & {
  reading_status?: string | null;
  pdf_password?: string | null;
};

const VALID_READING_STATUSES = new Set<ReadingStatus>([
  "unread",
  "reading",
  "finished",
]);

function deriveReadingStatus(row: {
  reading_status?: string | null;
  percentage?: number;
  last_opened_at?: number | null;
  progress_updated_at?: number | null;
}): { reading_status: ReadingStatus; reading_status_manual: boolean } {
  if (
    row.reading_status &&
    VALID_READING_STATUSES.has(row.reading_status as ReadingStatus)
  ) {
    return {
      reading_status: row.reading_status as ReadingStatus,
      reading_status_manual: true,
    };
  }
  const pct = Number(row.percentage ?? 0);
  if (pct >= 98) {
    return { reading_status: "finished", reading_status_manual: false };
  }
  if (pct > 0 || row.last_opened_at != null || row.progress_updated_at != null) {
    return { reading_status: "reading", reading_status_manual: false };
  }
  return { reading_status: "unread", reading_status_manual: false };
}

export function normalizeTagNames(input: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const cleaned = raw
      .replace(/^#+/, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 40);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= 30) break;
  }
  return out;
}

function pruneOrphanTags(db: Database.Database) {
  db.prepare(
    `DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM book_tags)`
  ).run();
}

function ensureTagId(db: Database.Database, name: string): string {
  const existing = db
    .prepare(`SELECT id FROM tags WHERE name = ? COLLATE NOCASE LIMIT 1`)
    .get(name) as { id: string } | undefined;
  if (existing) return existing.id;
  const id = crypto.randomUUID();
  db.prepare(`INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)`).run(
    id,
    name,
    Date.now()
  );
  return id;
}

function setBookTagsTx(
  db: Database.Database,
  bookId: string,
  tagNames: string[]
) {
  const normalized = normalizeTagNames(tagNames);
  db.prepare(`DELETE FROM book_tags WHERE book_id = ?`).run(bookId);
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?, ?)`
  );
  for (const name of normalized) {
    const tagId = ensureTagId(db, name);
    insertStmt.run(bookId, tagId);
  }
  pruneOrphanTags(db);
}

function filterValidShelfIds(
  db: Database.Database,
  shelfIds: string[]
): string[] {
  const unique = Array.from(
    new Set(shelfIds.filter((s) => typeof s === "string" && s.trim().length > 0))
  );
  if (unique.length === 0) return [];
  const valid: string[] = [];
  const CHUNK = 400;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const slice = unique.slice(i, i + CHUNK);
    const placeholders = slice.map(() => "?").join(",");
    const rows = db
      .prepare(`SELECT id FROM shelves WHERE id IN (${placeholders})`)
      .all(...slice) as Array<{ id: string }>;
    for (const r of rows) valid.push(r.id);
  }
  return valid;
}

function addBookToShelvesTx(
  db: Database.Database,
  bookId: string,
  shelfIds: string[]
) {
  const validIds = filterValidShelfIds(db, shelfIds);
  if (validIds.length === 0) return;
  const now = Date.now();
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO book_shelves (book_id, shelf_id, added_at) VALUES (?, ?, ?)`
  );
  for (const sid of validIds) {
    insertStmt.run(bookId, sid, now);
  }
}

export function addBookToShelves(
  bookId: string,
  shelfIds: string[]
): Book | null {
  const db = getDb();
  const runTx = db.transaction(() => {
    const exists = db
      .prepare(`SELECT id FROM books WHERE id = ? LIMIT 1`)
      .get(bookId) as { id: string } | undefined;
    if (!exists) return false;
    addBookToShelvesTx(db, bookId, shelfIds);
    return true;
  });
  if (!runTx()) return null;
  return getBookById(bookId);
}

function setBookShelvesTx(
  db: Database.Database,
  bookId: string,
  shelfIds: string[]
) {
  const validIds = filterValidShelfIds(db, shelfIds);
  db.prepare(`DELETE FROM book_shelves WHERE book_id = ?`).run(bookId);
  const now = Date.now();
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO book_shelves (book_id, shelf_id, added_at) VALUES (?, ?, ?)`
  );
  for (const sid of validIds) {
    insertStmt.run(bookId, sid, now);
  }
}

function enrichBookRows(db: Database.Database, rows: RawBookRow[]): Book[] {
  if (rows.length === 0) return [];

  const shelfMap = new Map<string, string[]>();
  const tagMap = new Map<string, string[]>();

  if (rows.length === 1) {
    const bid = rows[0].id;
    const sRows = db
      .prepare(
        `SELECT shelf_id FROM book_shelves WHERE book_id = ? ORDER BY added_at ASC`
      )
      .all(bid) as Array<{ shelf_id: string }>;
    shelfMap.set(
      bid,
      sRows.map((r) => r.shelf_id)
    );

    const tRows = db
      .prepare(
        `
        SELECT t.name
        FROM book_tags bt
        JOIN tags t ON t.id = bt.tag_id
        WHERE bt.book_id = ?
        ORDER BY t.name COLLATE NOCASE ASC
      `
      )
      .all(bid) as Array<{ name: string }>;
    tagMap.set(
      bid,
      tRows.map((r) => r.name)
    );
  } else {
    const allShelves = db
      .prepare(`SELECT book_id, shelf_id FROM book_shelves ORDER BY added_at ASC`)
      .all() as Array<{ book_id: string; shelf_id: string }>;
    for (const r of allShelves) {
      let arr = shelfMap.get(r.book_id);
      if (!arr) {
        arr = [];
        shelfMap.set(r.book_id, arr);
      }
      arr.push(r.shelf_id);
    }

    const allTags = db
      .prepare(
        `
        SELECT bt.book_id, t.name
        FROM book_tags bt
        JOIN tags t ON t.id = bt.tag_id
        ORDER BY t.name COLLATE NOCASE ASC
      `
      )
      .all() as Array<{ book_id: string; name: string }>;
    for (const r of allTags) {
      let arr = tagMap.get(r.book_id);
      if (!arr) {
        arr = [];
        tagMap.set(r.book_id, arr);
      }
      arr.push(r.name);
    }
  }

  return rows.map((row) => {
    const statusInfo = deriveReadingStatus(row);
    const { pdf_password, ...safeRow } = row;
    return {
      ...safeRow,
      is_encrypted: Boolean(pdf_password && pdf_password.length > 0),
      series: safeRow.series ?? "",
      series_index:
        typeof safeRow.series_index === "number" &&
        Number.isFinite(safeRow.series_index)
          ? safeRow.series_index
          : null,
      reading_status: statusInfo.reading_status,
      reading_status_manual: statusInfo.reading_status_manual,
      shelf_ids: shelfMap.get(safeRow.id) ?? [],
      tags: tagMap.get(safeRow.id) ?? [],
    };
  });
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
    .all() as RawBookRow[];
  return enrichBookRows(db, rows);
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
    .get(id) as RawBookRow | undefined;
  if (!row) return null;
  return enrichBookRows(db, [row])[0];
}

function insertBookTx(
  db: Database.Database,
  book: {
    id: string;
    title: string;
    author: string;
    description: string;
    language: string;
    format?: BookFormat;
    content_hash?: string | null;
    koreader_hash?: string | null;
    file_path: string;
    cover_path: string | null;
    file_size: number;
    series?: string;
    series_index?: number | null;
    tags?: string[];
    shelf_ids?: string[];
    pdf_password?: string;
  }
) {
  const now = Date.now();
  const series = (book.series ?? "").trim().slice(0, 200);
  const seriesIndex =
    series &&
    typeof book.series_index === "number" &&
    Number.isFinite(book.series_index) &&
    book.series_index >= 0
      ? Math.round(book.series_index * 100) / 100
      : null;

  db.prepare(
    `
    INSERT INTO books (
      id, title, author, description, language, format, content_hash, koreader_hash,
      file_path, cover_path, file_size, created_at, last_opened_at,
      series, series_index, reading_status, pdf_password
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?)
  `
  ).run(
    book.id,
    book.title,
    book.author,
    book.description,
    book.language,
    book.format ?? "epub",
    book.content_hash ?? null,
    book.koreader_hash ?? null,
    book.file_path,
    book.cover_path,
    book.file_size,
    now,
    series,
    seriesIndex,
    book.pdf_password ?? ""
  );

  if (book.tags && book.tags.length > 0) {
    setBookTagsTx(db, book.id, book.tags);
  }
  if (book.shelf_ids && book.shelf_ids.length > 0) {
    setBookShelvesTx(db, book.id, book.shelf_ids);
  }
}

export function insertBook(book: {
  id: string;
  title: string;
  author: string;
  description: string;
  language: string;
  format?: BookFormat;
  content_hash?: string | null;
  koreader_hash?: string | null;
  file_path: string;
  cover_path: string | null;
  file_size: number;
  series?: string;
  series_index?: number | null;
  tags?: string[];
  shelf_ids?: string[];
  pdf_password?: string;
}): Book {
  const db = getDb();
  const runTx = db.transaction(() => {
    insertBookTx(db, book);
  });
  runTx();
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
  koreader_hash?: string | null;
  file_path: string;
  cover_path: string | null;
  file_size: number;
  series?: string;
  series_index?: number | null;
  tags?: string[];
  shelf_ids?: string[];
  pdf_password?: string;
}): { book: Book; duplicate: boolean } {
  const db = getDb();
  const runTx = db.transaction(() => {
    if (book.content_hash) {
      const existingRow = db
        .prepare(`SELECT id FROM books WHERE content_hash = ? LIMIT 1`)
        .get(book.content_hash) as { id: string } | undefined;
      if (existingRow) {
        if (book.shelf_ids && book.shelf_ids.length > 0) {
          addBookToShelvesTx(db, existingRow.id, book.shelf_ids);
        }
        if (book.pdf_password) {
          db.prepare(`UPDATE books SET pdf_password = ? WHERE id = ?`).run(
            book.pdf_password,
            existingRow.id
          );
        }
        if (book.koreader_hash) {
          db.prepare(
            `UPDATE books SET koreader_hash = COALESCE(koreader_hash, ?) WHERE id = ?`
          ).run(book.koreader_hash, existingRow.id);
        }
        const existingBook = getBookById(existingRow.id);
        if (existingBook) {
          return { book: existingBook, duplicate: true };
        }
      }
    }
    insertBookTx(db, book);
    return { book: getBookById(book.id)!, duplicate: false };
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
    series?: string;
    series_index?: number | null;
    reading_status?: ReadingStatus | "auto" | null;
    tags?: string[];
    shelf_ids?: string[];
  }
): Book | null {
  const db = getDb();
  const existingRow = db
    .prepare(`SELECT * FROM books WHERE id = ?`)
    .get(id) as RawBookRow | undefined;
  if (!existingRow) return null;

  const runTx = db.transaction(() => {
    const title =
      patch.title !== undefined && patch.title.trim()
        ? patch.title.trim().slice(0, 300)
        : existingRow.title;
    const author =
      patch.author !== undefined
        ? (patch.author.trim() || "未知作者").slice(0, 200)
        : existingRow.author;
    const description =
      patch.description !== undefined
        ? patch.description.trim().slice(0, 4000)
        : existingRow.description;
    const language =
      patch.language !== undefined
        ? patch.language.trim().slice(0, 32)
        : existingRow.language;
    const series =
      patch.series !== undefined
        ? patch.series.trim().slice(0, 200)
        : existingRow.series ?? "";
    const seriesIndex =
      patch.series_index !== undefined
        ? typeof patch.series_index === "number" &&
          Number.isFinite(patch.series_index)
          ? Math.round(patch.series_index * 100) / 100
          : null
        : existingRow.series_index ?? null;
    // Clear series_index automatically when series name is cleared
    const finalSeriesIndex = series ? seriesIndex : null;

    let readingStatusCol: string | null = existingRow.reading_status ?? null;
    if (patch.reading_status !== undefined) {
      if (patch.reading_status === null || patch.reading_status === "auto") {
        readingStatusCol = null;
      } else if (VALID_READING_STATUSES.has(patch.reading_status)) {
        readingStatusCol = patch.reading_status;
      }
    }

    db.prepare(
      `
      UPDATE books
      SET title = ?, author = ?, description = ?, language = ?,
          series = ?, series_index = ?, reading_status = ?
      WHERE id = ?
    `
    ).run(
      title,
      author,
      description,
      language,
      series,
      finalSeriesIndex,
      readingStatusCol,
      id
    );

    if (patch.tags !== undefined) {
      setBookTagsTx(db, id, patch.tags);
    }
    if (patch.shelf_ids !== undefined) {
      setBookShelvesTx(db, id, patch.shelf_ids);
    }
  });
  runTx();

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

function cleanupBookDiskFiles(file_path: string, cover_path: string | null) {
  try {
    const abs = path.join(BOOKS_DIR, path.basename(file_path));
    evictPdfCache(abs);
    if (fs.existsSync(abs)) fs.unlinkSync(abs);
  } catch {
    // ignore cleanup failure
  }
  if (cover_path) {
    try {
      const coverAbs = path.join(COVERS_DIR, path.basename(cover_path));
      if (fs.existsSync(coverAbs)) fs.unlinkSync(coverAbs);
    } catch {
      // ignore cleanup failure
    }
  }
}

export function deleteBook(id: string): boolean {
  const db = getDb();
  const book = getBookById(id);
  if (!book) return false;

  const runTx = db.transaction(() => {
    db.prepare(`DELETE FROM books WHERE id = ?`).run(id);
    pruneOrphanTags(db);
  });
  runTx();

  cleanupBookDiskFiles(book.file_path, book.cover_path);
  return true;
}

export function batchDeleteBooks(ids: string[]): string[] {
  const uniqueIds = Array.from(
    new Set(ids.filter((id) => typeof id === "string" && id.trim().length > 0))
  );
  if (uniqueIds.length === 0) return [];

  const db = getDb();
  const runTx = db.transaction(() => {
    const placeholders = uniqueIds.map(() => "?").join(",");
    const targets = db
      .prepare(
        `SELECT id, file_path, cover_path FROM books WHERE id IN (${placeholders})`
      )
      .all(...uniqueIds) as Array<{
      id: string;
      file_path: string;
      cover_path: string | null;
    }>;
    if (targets.length === 0) return [];

    const foundIds = targets.map((t) => t.id);
    const delPlaceholders = foundIds.map(() => "?").join(",");
    db.prepare(`DELETE FROM books WHERE id IN (${delPlaceholders})`).run(
      ...foundIds
    );
    pruneOrphanTags(db);
    return targets;
  });

  const deletedTargets = runTx();
  for (const t of deletedTargets) {
    cleanupBookDiskFiles(t.file_path, t.cover_path);
  }
  return deletedTargets.map((t) => t.id);
}

export interface BatchUpdateBooksPatch {
  author?: string;
  language?: string;
  series?: string;
  reading_status?: ReadingStatus | "auto" | null;
  addTags?: string[];
  removeTags?: string[];
  setTags?: string[];
  addShelfIds?: string[];
  removeShelfIds?: string[];
  setShelfIds?: string[];
}

export function batchUpdateBooks(
  ids: string[],
  patch: BatchUpdateBooksPatch
): string[] {
  const uniqueIds = Array.from(
    new Set(ids.filter((id) => typeof id === "string" && id.trim().length > 0))
  );
  if (uniqueIds.length === 0) return [];

  const db = getDb();
  const runTx = db.transaction(() => {
    const placeholders = uniqueIds.map(() => "?").join(",");
    const existing = db
      .prepare(`SELECT id FROM books WHERE id IN (${placeholders})`)
      .all(...uniqueIds) as Array<{ id: string }>;
    const targetIds = existing.map((r) => r.id);
    if (targetIds.length === 0) return [];

    const inPlaceholders = targetIds.map(() => "?").join(",");
    const sets: string[] = [];
    const vals: unknown[] = [];

    if (patch.author !== undefined) {
      sets.push("author = ?");
      vals.push((patch.author.trim() || "未知作者").slice(0, 200));
    }
    if (patch.language !== undefined) {
      sets.push("language = ?");
      vals.push(patch.language.trim().slice(0, 32));
    }
    if (patch.series !== undefined) {
      const cleanedSeries = patch.series.trim().slice(0, 200);
      sets.push("series = ?");
      vals.push(cleanedSeries);
      if (!cleanedSeries) {
        sets.push("series_index = NULL");
      }
    }
    if (patch.reading_status !== undefined) {
      if (patch.reading_status === null || patch.reading_status === "auto") {
        sets.push("reading_status = NULL");
      } else if (VALID_READING_STATUSES.has(patch.reading_status)) {
        sets.push("reading_status = ?");
        vals.push(patch.reading_status);
      }
    }

    if (sets.length > 0) {
      db.prepare(
        `UPDATE books SET ${sets.join(", ")} WHERE id IN (${inPlaceholders})`
      ).run(...vals, ...targetIds);
    }

    // Tags (hoisted outside per-book loop to avoid O(N) redundant lookups & orphan scans)
    let needPruneTags = false;
    if (patch.setTags !== undefined) {
      db.prepare(`DELETE FROM book_tags WHERE book_id IN (${inPlaceholders})`).run(
        ...targetIds
      );
      const normalized = normalizeTagNames(patch.setTags);
      const insertStmt = db.prepare(
        `INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?, ?)`
      );
      for (const name of normalized) {
        const tagId = ensureTagId(db, name);
        for (const bid of targetIds) {
          insertStmt.run(bid, tagId);
        }
      }
      needPruneTags = true;
    } else {
      if (patch.addTags && patch.addTags.length > 0) {
        const normalized = normalizeTagNames(patch.addTags);
        const insertStmt = db.prepare(
          `INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?, ?)`
        );
        for (const name of normalized) {
          const tagId = ensureTagId(db, name);
          for (const bid of targetIds) {
            insertStmt.run(bid, tagId);
          }
        }
      }
      if (patch.removeTags && patch.removeTags.length > 0) {
        const normalized = normalizeTagNames(patch.removeTags);
        const findTagStmt = db.prepare(
          `SELECT id FROM tags WHERE name = ? COLLATE NOCASE LIMIT 1`
        );
        const delStmt = db.prepare(
          `DELETE FROM book_tags WHERE book_id = ? AND tag_id = ?`
        );
        for (const name of normalized) {
          const row = findTagStmt.get(name) as { id: string } | undefined;
          if (!row) continue;
          for (const bid of targetIds) {
            delStmt.run(bid, row.id);
          }
          needPruneTags = true;
        }
      }
    }
    if (needPruneTags) {
      pruneOrphanTags(db);
    }

    // Shelves (hoisted validation outside per-book loop)
    const now = Date.now();
    if (patch.setShelfIds !== undefined) {
      const validIds = filterValidShelfIds(db, patch.setShelfIds);
      db.prepare(
        `DELETE FROM book_shelves WHERE book_id IN (${inPlaceholders})`
      ).run(...targetIds);
      const insertStmt = db.prepare(
        `INSERT OR IGNORE INTO book_shelves (book_id, shelf_id, added_at) VALUES (?, ?, ?)`
      );
      for (const sid of validIds) {
        for (const bid of targetIds) {
          insertStmt.run(bid, sid, now);
        }
      }
    } else {
      if (patch.addShelfIds && patch.addShelfIds.length > 0) {
        const validIds = filterValidShelfIds(db, patch.addShelfIds);
        const insertStmt = db.prepare(
          `INSERT OR IGNORE INTO book_shelves (book_id, shelf_id, added_at) VALUES (?, ?, ?)`
        );
        for (const sid of validIds) {
          for (const bid of targetIds) {
            insertStmt.run(bid, sid, now);
          }
        }
      }
      if (patch.removeShelfIds && patch.removeShelfIds.length > 0) {
        const delStmt = db.prepare(
          `DELETE FROM book_shelves WHERE book_id = ? AND shelf_id = ?`
        );
        for (const sid of patch.removeShelfIds) {
          for (const bid of targetIds) {
            delStmt.run(bid, sid);
          }
        }
      }
    }

    return targetIds;
  });

  return runTx();
}

// ─── Shelves & Tags ─────────────────────────────────────────────────

export class ShelfError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "ShelfError";
    this.status = status;
  }
}

export function listShelves(): Shelf[] {
  const db = getDb();
  return db
    .prepare(
      `
      SELECT
        s.*,
        COUNT(bs.book_id) AS book_count
      FROM shelves s
      LEFT JOIN book_shelves bs ON bs.shelf_id = s.id
      GROUP BY s.id
      ORDER BY s.sort_order ASC, s.created_at ASC
    `
    )
    .all() as Shelf[];
}

export function getShelfById(id: string): Shelf | null {
  const db = getDb();
  const row = db
    .prepare(
      `
      SELECT
        s.*,
        COUNT(bs.book_id) AS book_count
      FROM shelves s
      LEFT JOIN book_shelves bs ON bs.shelf_id = s.id
      WHERE s.id = ?
      GROUP BY s.id
    `
    )
    .get(id) as Shelf | undefined;
  return row ?? null;
}

export function createShelf(input: {
  name: string;
  description?: string;
}): Shelf {
  const db = getDb();
  const name = input.name.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) {
    throw new ShelfError("书架名称不能为空", 400);
  }
  const description = (input.description ?? "").trim().slice(0, 300);
  const runTx = db.transaction(() => {
    const dup = db
      .prepare(`SELECT id FROM shelves WHERE name = ? COLLATE NOCASE LIMIT 1`)
      .get(name) as { id: string } | undefined;
    if (dup) {
      throw new ShelfError("已存在同名书架", 409);
    }
    const maxOrder = db
      .prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM shelves`)
      .get() as { m: number };
    const id = crypto.randomUUID();
    const now = Date.now();
    db.prepare(
      `
      INSERT INTO shelves (id, name, description, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `
    ).run(id, name, description, (maxOrder?.m ?? -1) + 1, now, now);
    return id;
  });

  try {
    const createdId = runTx.immediate();
    return getShelfById(createdId)!;
  } catch (err) {
    if (err instanceof ShelfError) throw err;
    const code = (err as { code?: string })?.code;
    if (code === "SQLITE_CONSTRAINT_UNIQUE") {
      throw new ShelfError("已存在同名书架", 409);
    }
    throw err;
  }
}

export function updateShelf(
  id: string,
  patch: { name?: string; description?: string; sort_order?: number }
): Shelf | null {
  const db = getDb();
  const runTx = db.transaction(() => {
    const existing = getShelfById(id);
    if (!existing) return false;

    let name = existing.name;
    if (patch.name !== undefined) {
      const cleaned = patch.name.replace(/\s+/g, " ").trim().slice(0, 60);
      if (!cleaned) {
        throw new ShelfError("书架名称不能为空", 400);
      }
      const dup = db
        .prepare(
          `SELECT id FROM shelves WHERE name = ? COLLATE NOCASE AND id != ? LIMIT 1`
        )
        .get(cleaned, id) as { id: string } | undefined;
      if (dup) {
        throw new ShelfError("已存在同名书架", 409);
      }
      name = cleaned;
    }

    const description =
      patch.description !== undefined
        ? patch.description.trim().slice(0, 300)
        : existing.description;
    const sortOrder =
      typeof patch.sort_order === "number" && Number.isFinite(patch.sort_order)
        ? Math.round(patch.sort_order)
        : existing.sort_order;

    db.prepare(
      `UPDATE shelves SET name = ?, description = ?, sort_order = ?, updated_at = ? WHERE id = ?`
    ).run(name, description, sortOrder, Date.now(), id);
    return true;
  });

  try {
    const found = runTx.immediate();
    return found ? getShelfById(id) : null;
  } catch (err) {
    if (err instanceof ShelfError) throw err;
    const code = (err as { code?: string })?.code;
    if (code === "SQLITE_CONSTRAINT_UNIQUE") {
      throw new ShelfError("已存在同名书架", 409);
    }
    throw err;
  }
}

export function deleteShelf(id: string): boolean {
  const db = getDb();
  const res = db.prepare(`DELETE FROM shelves WHERE id = ?`).run(id);
  return res.changes > 0;
}

export function listTags(): Tag[] {
  const db = getDb();
  return db
    .prepare(
      `
      SELECT
        t.*,
        COUNT(bt.book_id) AS book_count
      FROM tags t
      JOIN book_tags bt ON bt.tag_id = t.id
      GROUP BY t.id
      ORDER BY book_count DESC, t.name COLLATE NOCASE ASC
    `
    )
    .all() as Tag[];
}

export function deleteTag(id: string): boolean {
  const db = getDb();
  const res = db.prepare(`DELETE FROM tags WHERE id = ?`).run(id);
  return res.changes > 0;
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
  const pct = Math.max(0, Math.min(100, input.percentage));
  const anchorJson = serializeAnchor(input.anchor);
  const runTx = db.transaction(() => {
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
      pct,
      input.chapter_title ?? "",
      input.spine_index ?? 0,
      now,
      anchorJson
    );
    // Clear manual 'unread' once reading past 1%, and clear manual 'reading' once reaching >= 98%
    db.prepare(
      `
      UPDATE books
      SET last_opened_at = ?,
          reading_status = CASE
            WHEN ? >= 1 AND reading_status = 'unread' THEN NULL
            WHEN ? >= 98 AND reading_status = 'reading' THEN NULL
            ELSE reading_status
          END
      WHERE id = ?
    `
    ).run(now, pct, pct, input.book_id);
  });
  runTx();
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

type HighlightWithBookRow = Omit<HighlightWithBook, "anchor" | "book_format"> & {
  anchor_json?: string | null;
  book_format?: string | null;
  book_file_path?: string | null;
};

function mapHighlightWithBookRow(row: HighlightWithBookRow): HighlightWithBook {
  const { anchor_json, book_format, book_file_path, ...rest } = row;
  const resolvedFormat: BookFormat =
    book_format === "pdf" ||
    (book_file_path && book_file_path.toLowerCase().endsWith(".pdf"))
      ? "pdf"
      : "epub";
  return {
    ...rest,
    book_format: resolvedFormat,
    anchor: parseAnchorJson(anchor_json),
  };
}

export function listAllBookmarks(bookId?: string): Bookmark[] {
  const db = getDb();
  const rows = bookId
    ? (db
        .prepare(
          `SELECT * FROM bookmarks WHERE book_id = ? ORDER BY created_at DESC`
        )
        .all(bookId) as BookmarkRow[])
    : (db
        .prepare(`SELECT * FROM bookmarks ORDER BY created_at DESC`)
        .all() as BookmarkRow[]);
  return rows.map(mapBookmarkRow);
}

export function listAllHighlights(filters?: {
  q?: string;
  bookId?: string;
  color?: HighlightColor;
  hasNote?: boolean;
}): HighlightWithBook[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters?.bookId) {
    clauses.push("h.book_id = ?");
    params.push(filters.bookId);
  }
  if (filters?.color) {
    clauses.push("h.color = ?");
    params.push(filters.color);
  }
  if (filters?.hasNote) {
    clauses.push("TRIM(h.note) != ''");
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db
    .prepare(
      `
      SELECT
        h.*,
        b.title AS book_title,
        b.author AS book_author,
        b.cover_path AS book_cover_path,
        b.format AS book_format,
        b.file_path AS book_file_path
      FROM highlights h
      INNER JOIN books b ON b.id = h.book_id
      ${whereSql}
      ORDER BY h.updated_at DESC, h.created_at DESC
    `
    )
    .all(...params) as HighlightWithBookRow[];

  const mapped = rows.map(mapHighlightWithBookRow);
  const q = filters?.q?.trim().toLowerCase();
  if (!q) return mapped;

  return mapped.filter(
    (h) =>
      h.text.toLowerCase().includes(q) ||
      h.note.toLowerCase().includes(q) ||
      h.chapter_title.toLowerCase().includes(q) ||
      h.book_title.toLowerCase().includes(q) ||
      h.book_author.toLowerCase().includes(q)
  );
}

export function getHighlightById(id: string): HighlightWithBook | null {
  const db = getDb();
  const row = db
    .prepare(
      `
      SELECT
        h.*,
        b.title AS book_title,
        b.author AS book_author,
        b.cover_path AS book_cover_path,
        b.format AS book_format,
        b.file_path AS book_file_path
      FROM highlights h
      INNER JOIN books b ON b.id = h.book_id
      WHERE h.id = ?
    `
    )
    .get(id) as HighlightWithBookRow | undefined;
  return row ? mapHighlightWithBookRow(row) : null;
}

export function updateHighlightById(
  id: string,
  patch: { note?: string; color?: HighlightColor }
): HighlightWithBook | null {
  const db = getDb();
  const existing = db
    .prepare(`SELECT * FROM highlights WHERE id = ?`)
    .get(id) as HighlightRow | undefined;
  if (!existing) return null;

  const nextNote = patch.note !== undefined ? patch.note : existing.note;
  const nextColor = patch.color !== undefined ? patch.color : existing.color;
  const now = Date.now();

  db.prepare(
    `UPDATE highlights SET note = ?, color = ?, updated_at = ? WHERE id = ?`
  ).run(nextNote, nextColor, now, id);

  return getHighlightById(id);
}

export function deleteHighlightById(id: string): boolean {
  const db = getDb();
  const res = db.prepare(`DELETE FROM highlights WHERE id = ?`).run(id);
  return res.changes > 0;
}

// ─── AI Sessions, Messages, Usage & Summary Cache ───────────────────

interface RawAiMessageRow {
  id: string;
  book_id: string;
  session_id: string | null;
  role: "user" | "assistant";
  content: string;
  context_text: string | null;
  chapter_title: string | null;
  model: string | null;
  mode: string | null;
  citations_json: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  estimated_tokens: number | null;
  retrieval_coverage_json: string | null;
  created_at: number;
}

function parseCitationsJson(raw: string | null | undefined): AiCitation[] | undefined {
  if (!raw || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? (parsed as AiCitation[])
      : undefined;
  } catch {
    return undefined;
  }
}

function parseCoverageJson(
  raw: string | null | undefined
): AiRetrievalCoverage | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && typeof parsed.summary === "string") {
      return parsed as AiRetrievalCoverage;
    }
    return null;
  } catch {
    return null;
  }
}

function hydrateAiMessageRow(row: RawAiMessageRow): AiMessage {
  const citations = parseCitationsJson(row.citations_json);
  const coverage = parseCoverageJson(row.retrieval_coverage_json);
  return {
    id: row.id,
    book_id: row.book_id,
    session_id: row.session_id || undefined,
    role: row.role,
    content: row.content,
    context_text: row.context_text ?? null,
    chapter_title: row.chapter_title ?? null,
    model: row.model || undefined,
    mode: row.mode || undefined,
    ...(citations ? { citations } : {}),
    prompt_tokens: Number(row.prompt_tokens || 0),
    completion_tokens: Number(row.completion_tokens || 0),
    total_tokens: Number(row.total_tokens || 0),
    estimated_tokens: Boolean(row.estimated_tokens),
    ...(coverage ? { retrieval_coverage: coverage } : {}),
    created_at: row.created_at,
  };
}

function backfillLegacyAiMessagesToSession(bookId: string): string | null {
  const db = getDb();
  const orphanRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt, MIN(created_at) AS first_at, MAX(created_at) AS last_at
       FROM ai_messages WHERE book_id = ? AND (session_id IS NULL OR session_id = '')`
    )
    .get(bookId) as { cnt: number; first_at: number | null; last_at: number | null };

  if (!orphanRow || orphanRow.cnt === 0) return null;

  // Reuse an existing non-archived session if present, else create a default session
  const existing = db
    .prepare(
      `SELECT id FROM ai_sessions WHERE book_id = ? AND archived = 0 ORDER BY updated_at DESC LIMIT 1`
    )
    .get(bookId) as { id: string } | undefined;

  let sessionId = existing?.id;
  if (!sessionId) {
    sessionId = crypto.randomUUID();
    const firstUser = db
      .prepare(
        `SELECT content FROM ai_messages
         WHERE book_id = ? AND role = 'user' AND (session_id IS NULL OR session_id = '')
         ORDER BY created_at ASC LIMIT 1`
      )
      .get(bookId) as { content: string } | undefined;
    const title = firstUser?.content
      ? firstUser.content.replace(/\s+/g, " ").trim().slice(0, 28)
      : "默认对话";
    const createdAt = orphanRow.first_at ?? Date.now();
    const updatedAt = orphanRow.last_at ?? createdAt;
    db.prepare(
      `INSERT INTO ai_sessions (id, book_id, title, archived, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)`
    ).run(sessionId, bookId, title || "默认对话", createdAt, updatedAt);
  }

  db.prepare(
    `UPDATE ai_messages SET session_id = ? WHERE book_id = ? AND (session_id IS NULL OR session_id = '')`
  ).run(sessionId, bookId);
  return sessionId;
}

export function getAiSessionById(sessionId: string): AiSession | null {
  if (!sessionId) return null;
  const db = getDb();
  const row = db
    .prepare(
      `
      SELECT
        s.id,
        s.book_id,
        s.title,
        s.archived,
        s.created_at,
        s.updated_at,
        COUNT(m.id) AS message_count,
        COALESCE(SUM(m.prompt_tokens), 0) AS prompt_tokens,
        COALESCE(SUM(m.completion_tokens), 0) AS completion_tokens,
        COALESCE(SUM(m.total_tokens), 0) AS total_tokens
      FROM ai_sessions s
      LEFT JOIN ai_messages m ON m.session_id = s.id
      WHERE s.id = ?
      GROUP BY s.id
    `
    )
    .get(sessionId) as
    | {
        id: string;
        book_id: string;
        title: string;
        archived: number;
        created_at: number;
        updated_at: number;
        message_count: number;
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    book_id: row.book_id,
    title: row.title,
    archived: Boolean(row.archived),
    created_at: row.created_at,
    updated_at: row.updated_at,
    message_count: Number(row.message_count || 0),
    prompt_tokens: Number(row.prompt_tokens || 0),
    completion_tokens: Number(row.completion_tokens || 0),
    total_tokens: Number(row.total_tokens || 0),
  };
}

export function listAiSessions(
  bookId: string,
  includeArchived = true
): AiSession[] {
  backfillLegacyAiMessagesToSession(bookId);
  const db = getDb();
  const whereArchived = includeArchived ? "" : "AND s.archived = 0";
  const rows = db
    .prepare(
      `
      SELECT
        s.id,
        s.book_id,
        s.title,
        s.archived,
        s.created_at,
        s.updated_at,
        COUNT(m.id) AS message_count,
        COALESCE(SUM(m.prompt_tokens), 0) AS prompt_tokens,
        COALESCE(SUM(m.completion_tokens), 0) AS completion_tokens,
        COALESCE(SUM(m.total_tokens), 0) AS total_tokens
      FROM ai_sessions s
      LEFT JOIN ai_messages m ON m.session_id = s.id
      WHERE s.book_id = ? ${whereArchived}
      GROUP BY s.id
      ORDER BY s.archived ASC, s.updated_at DESC
    `
    )
    .all(bookId) as Array<{
    id: string;
    book_id: string;
    title: string;
    archived: number;
    created_at: number;
    updated_at: number;
    message_count: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  }>;

  return rows.map((row) => ({
    id: row.id,
    book_id: row.book_id,
    title: row.title,
    archived: Boolean(row.archived),
    created_at: row.created_at,
    updated_at: row.updated_at,
    message_count: Number(row.message_count || 0),
    prompt_tokens: Number(row.prompt_tokens || 0),
    completion_tokens: Number(row.completion_tokens || 0),
    total_tokens: Number(row.total_tokens || 0),
  }));
}

export function createAiSession(bookId: string, title = "新对话"): AiSession {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = Date.now();
  const cleanTitle = title.replace(/\s+/g, " ").trim().slice(0, 60) || "新对话";
  db.prepare(
    `INSERT INTO ai_sessions (id, book_id, title, archived, created_at, updated_at)
     VALUES (?, ?, ?, 0, ?, ?)`
  ).run(id, bookId, cleanTitle, now, now);
  return {
    id,
    book_id: bookId,
    title: cleanTitle,
    archived: false,
    created_at: now,
    updated_at: now,
    message_count: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
  };
}

export function ensureActiveAiSession(
  bookId: string,
  requestedSessionId?: string | null
): AiSession {
  backfillLegacyAiMessagesToSession(bookId);
  if (requestedSessionId) {
    const found = getAiSessionById(requestedSessionId);
    if (found && found.book_id === bookId) {
      return found;
    }
  }
  const active = listAiSessions(bookId, false);
  if (active.length > 0) return active[0];
  return createAiSession(bookId, "新对话");
}

export function updateAiSession(
  sessionId: string,
  patch: { title?: string; archived?: boolean }
): AiSession | null {
  const existing = getAiSessionById(sessionId);
  if (!existing) return null;
  const db = getDb();
  const nextTitle =
    patch.title !== undefined
      ? patch.title.replace(/\s+/g, " ").trim().slice(0, 60) || existing.title
      : existing.title;
  const nextArchived =
    patch.archived !== undefined ? (patch.archived ? 1 : 0) : existing.archived ? 1 : 0;
  db.prepare(
    `UPDATE ai_sessions SET title = ?, archived = ?, updated_at = ? WHERE id = ?`
  ).run(nextTitle, nextArchived, Date.now(), sessionId);
  return getAiSessionById(sessionId);
}

export function deleteAiSession(sessionId: string): boolean {
  const db = getDb();
  const tx = db.transaction((id: string) => {
    db.prepare(`DELETE FROM ai_messages WHERE session_id = ?`).run(id);
    const res = db.prepare(`DELETE FROM ai_sessions WHERE id = ?`).run(id);
    return res.changes > 0;
  });
  return tx(sessionId);
}

export function listAiMessages(
  bookId: string,
  limit = 60,
  sessionId?: string
): AiMessage[] {
  backfillLegacyAiMessagesToSession(bookId);
  const db = getDb();
  if (sessionId) {
    const rows = db
      .prepare(
        `
        SELECT * FROM (
          SELECT * FROM ai_messages
          WHERE book_id = ? AND session_id = ?
          ORDER BY created_at DESC LIMIT ?
        ) ORDER BY created_at ASC
      `
      )
      .all(bookId, sessionId, limit) as RawAiMessageRow[];
    return rows.map(hydrateAiMessageRow);
  }
  const rows = db
    .prepare(
      `
      SELECT * FROM (
        SELECT * FROM ai_messages WHERE book_id = ? ORDER BY created_at DESC LIMIT ?
      ) ORDER BY created_at ASC
    `
    )
    .all(bookId, limit) as RawAiMessageRow[];
  return rows.map(hydrateAiMessageRow);
}

export function listAllAiMessages(bookId?: string): AiMessage[] {
  const db = getDb();
  const rows = (
    bookId
      ? db
          .prepare(
            `SELECT * FROM ai_messages WHERE book_id = ? ORDER BY created_at ASC, rowid ASC`
          )
          .all(bookId)
      : db
          .prepare(`SELECT * FROM ai_messages ORDER BY book_id ASC, created_at ASC, rowid ASC`)
          .all()
  ) as RawAiMessageRow[];
  return rows.map(hydrateAiMessageRow);
}

export function insertAiMessage(input: {
  book_id: string;
  session_id?: string;
  role: "user" | "assistant";
  content: string;
  context_text?: string | null;
  chapter_title?: string | null;
  model?: string;
  mode?: string;
  citations?: AiCitation[];
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  estimated_tokens?: boolean;
  retrieval_coverage?: AiRetrievalCoverage | null;
}): AiMessage {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = Date.now();
  const sessionId =
    input.session_id || ensureActiveAiSession(input.book_id).id;
  const citationsJson =
    input.citations && input.citations.length > 0
      ? JSON.stringify(input.citations)
      : "";
  const coverageJson = input.retrieval_coverage
    ? JSON.stringify(input.retrieval_coverage)
    : "";
  const promptTokens = Math.max(0, Math.floor(Number(input.prompt_tokens || 0)));
  const completionTokens = Math.max(
    0,
    Math.floor(Number(input.completion_tokens || 0))
  );
  const totalTokens = Math.max(
    promptTokens + completionTokens,
    Math.floor(Number(input.total_tokens || 0))
  );
  const estimatedFlag = input.estimated_tokens ? 1 : 0;

  db.prepare(
    `
    INSERT INTO ai_messages (
      id, book_id, session_id, role, content, context_text, chapter_title,
      model, mode, citations_json, prompt_tokens, completion_tokens, total_tokens,
      estimated_tokens, retrieval_coverage_json, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `
  ).run(
    id,
    input.book_id,
    sessionId,
    input.role,
    input.content,
    input.context_text ?? null,
    input.chapter_title ?? null,
    input.model ?? "",
    input.mode ?? "chat",
    citationsJson,
    promptTokens,
    completionTokens,
    totalTokens,
    estimatedFlag,
    coverageJson,
    now
  );

  // Auto-title default session from first user question and bump updated_at
  const sessionRow = db
    .prepare(`SELECT title FROM ai_sessions WHERE id = ?`)
    .get(sessionId) as { title: string } | undefined;
  if (sessionRow) {
    if (
      input.role === "user" &&
      (sessionRow.title === "新对话" || sessionRow.title === "默认对话")
    ) {
      const autoTitle =
        input.content.replace(/\s+/g, " ").trim().slice(0, 28) || sessionRow.title;
      db.prepare(
        `UPDATE ai_sessions SET title = ?, updated_at = ? WHERE id = ?`
      ).run(autoTitle, now, sessionId);
    } else {
      db.prepare(`UPDATE ai_sessions SET updated_at = ? WHERE id = ?`).run(
        now,
        sessionId
      );
    }
  }

  return {
    id,
    book_id: input.book_id,
    session_id: sessionId,
    role: input.role,
    content: input.content,
    context_text: input.context_text ?? null,
    chapter_title: input.chapter_title ?? null,
    model: input.model || undefined,
    mode: input.mode || undefined,
    ...(input.citations && input.citations.length > 0
      ? { citations: input.citations }
      : {}),
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    estimated_tokens: Boolean(input.estimated_tokens),
    ...(input.retrieval_coverage
      ? { retrieval_coverage: input.retrieval_coverage }
      : {}),
    created_at: now,
  };
}

export function clearAiMessages(bookId: string, sessionId?: string) {
  const db = getDb();
  if (sessionId) {
    db.prepare(`DELETE FROM ai_messages WHERE book_id = ? AND session_id = ?`).run(
      bookId,
      sessionId
    );
    db.prepare(`UPDATE ai_sessions SET updated_at = ? WHERE id = ?`).run(
      Date.now(),
      sessionId
    );
    return;
  }
  db.prepare(`DELETE FROM ai_messages WHERE book_id = ?`).run(bookId);
  db.prepare(`DELETE FROM ai_sessions WHERE book_id = ?`).run(bookId);
}

export function getAiUsageStats(bookId?: string): AiUsageStats {
  const db = getDb();
  const where = bookId ? "WHERE book_id = ? AND role = 'assistant'" : "WHERE role = 'assistant'";
  const params = bookId ? [bookId] : [];
  const totals = db
    .prepare(
      `
      SELECT
        COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
        COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
        COALESCE(SUM(total_tokens), 0) AS total_tokens,
        COUNT(*) AS message_count
      FROM ai_messages
      ${where}
    `
    )
    .get(...params) as {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    message_count: number;
  };

  const byModelRows = db
    .prepare(
      `
      SELECT
        CASE WHEN model IS NULL OR model = '' THEN '未知模型' ELSE model END AS model,
        COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
        COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
        COALESCE(SUM(total_tokens), 0) AS total_tokens,
        COUNT(*) AS messages
      FROM ai_messages
      ${where}
      GROUP BY 1
      ORDER BY total_tokens DESC, messages DESC
    `
    )
    .all(...params) as AiUsageModelBreakdown[];

  return {
    prompt_tokens: Number(totals?.prompt_tokens || 0),
    completion_tokens: Number(totals?.completion_tokens || 0),
    total_tokens: Number(totals?.total_tokens || 0),
    message_count: Number(totals?.message_count || 0),
    by_model: byModelRows.map((r) => ({
      model: r.model,
      prompt_tokens: Number(r.prompt_tokens || 0),
      completion_tokens: Number(r.completion_tokens || 0),
      total_tokens: Number(r.total_tokens || 0),
      messages: Number(r.messages || 0),
    })),
  };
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
      mobileGestures: {
        ...DEFAULT_READER_SETTINGS.mobileGestures,
        ...(parsed.mobileGestures || {}),
      },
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
    mobileGestures: {
      ...current.mobileGestures,
      ...(patch.mobileGestures || {}),
    },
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

function normalizeAiProfiles(
  rawProfiles: unknown,
  fallback: { baseUrl: string; apiKey: string; model: string }
): AiModelProfile[] {
  const out: AiModelProfile[] = [];
  const seen = new Set<string>();
  if (Array.isArray(rawProfiles)) {
    for (const item of rawProfiles) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<AiModelProfile>;
      const rawId = typeof obj.id === "string" ? obj.id.trim() : "";
      const id = rawId && !seen.has(rawId) ? rawId : crypto.randomUUID();
      seen.add(id);
      const baseUrl =
        typeof obj.baseUrl === "string" ? obj.baseUrl.trim() : "";
      const model = typeof obj.model === "string" ? obj.model.trim() : "";
      const name =
        typeof obj.name === "string" && obj.name.trim()
          ? obj.name.trim().slice(0, 48)
          : model || "自定义模型";
      const apiKey = typeof obj.apiKey === "string" ? obj.apiKey.trim() : "";
      out.push({ id, name, baseUrl, apiKey, model });
      if (out.length >= 20) break;
    }
  }
  if (out.length === 0) {
    out.push({
      id: "default",
      name: fallback.model || "默认模型",
      baseUrl: fallback.baseUrl,
      apiKey: fallback.apiKey,
      model: fallback.model,
    });
  }
  return out;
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
  const fallbackBaseUrl =
    saved.baseUrl || process.env.OPENAI_BASE_URL || DEFAULT_AI_SETTINGS.baseUrl;
  const fallbackApiKey =
    saved.apiKey || process.env.OPENAI_API_KEY || DEFAULT_AI_SETTINGS.apiKey;
  const fallbackModel =
    saved.model || process.env.OPENAI_MODEL || DEFAULT_AI_SETTINGS.model;

  const profiles = normalizeAiProfiles(saved.profiles, {
    baseUrl: fallbackBaseUrl,
    apiKey: fallbackApiKey,
    model: fallbackModel,
  });

  const activeProfile =
    profiles.find((p) => p.id === saved.activeProfileId) || profiles[0];

  return {
    baseUrl: activeProfile.baseUrl || fallbackBaseUrl,
    apiKey: activeProfile.apiKey || (activeProfile.id === "default" ? fallbackApiKey : ""),
    model: activeProfile.model || fallbackModel,
    systemPrompt: saved.systemPrompt || DEFAULT_AI_SETTINGS.systemPrompt,
    spoilerGranularity:
      saved.spoilerGranularity === "chapter" ? "chapter" : "sentence",
    profiles,
    activeProfileId: activeProfile.id,
  };
}

export function resolveAiProfile(profileId?: string | null): AiModelProfile {
  const ai = getAiSettings();
  if (profileId) {
    const found = ai.profiles.find((p) => p.id === profileId);
    if (found) return found;
  }
  return (
    ai.profiles.find((p) => p.id === ai.activeProfileId) ||
    ai.profiles[0] || {
      id: "default",
      name: ai.model || "默认模型",
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model: ai.model,
    }
  );
}

export function saveAiSettings(
  patch: Partial<AiSettings> & {
    profiles?: Array<
      Partial<AiModelProfile> & { clearApiKey?: boolean }
    >;
  }
): AiSettings {
  const current = getAiSettings();
  const prevById = new Map(current.profiles.map((p) => [p.id, p]));

  let nextProfiles: AiModelProfile[] = current.profiles.map((p) => ({ ...p }));
  let nextActiveId =
    typeof patch.activeProfileId === "string" && patch.activeProfileId.trim()
      ? patch.activeProfileId.trim()
      : current.activeProfileId;

  if (Array.isArray(patch.profiles) && patch.profiles.length > 0) {
    const seen = new Set<string>();
    const rebuilt: AiModelProfile[] = [];
    for (const item of patch.profiles) {
      if (!item || typeof item !== "object") continue;
      const rawId = typeof item.id === "string" ? item.id.trim() : "";
      const id = rawId && !seen.has(rawId) ? rawId : crypto.randomUUID();
      seen.add(id);
      const prev = prevById.get(id);
      const baseUrl =
        typeof item.baseUrl === "string"
          ? item.baseUrl.trim()
          : prev?.baseUrl || "";
      const model =
        typeof item.model === "string" ? item.model.trim() : prev?.model || "";
      const name =
        typeof item.name === "string" && item.name.trim()
          ? item.name.trim().slice(0, 48)
          : model || prev?.name || "自定义模型";
      let apiKey = prev?.apiKey || "";
      if (item.clearApiKey === true) {
        apiKey = "";
      } else if (typeof item.apiKey === "string" && item.apiKey.trim().length > 0) {
        apiKey = item.apiKey.trim();
      }
      rebuilt.push({ id, name, baseUrl, apiKey, model });
      if (rebuilt.length >= 20) break;
    }
    if (rebuilt.length > 0) {
      nextProfiles = rebuilt;
    }
  } else if (
    patch.baseUrl !== undefined ||
    patch.apiKey !== undefined ||
    patch.model !== undefined
  ) {
    // Legacy single-model save updates the currently active profile in place
    const idx = Math.max(
      0,
      nextProfiles.findIndex((p) => p.id === nextActiveId)
    );
    const target = nextProfiles[idx] || {
      id: "default",
      name: "默认模型",
      baseUrl: current.baseUrl,
      apiKey: current.apiKey,
      model: current.model,
    };
    nextProfiles[idx] = {
      ...target,
      baseUrl:
        patch.baseUrl !== undefined ? patch.baseUrl.trim() : target.baseUrl,
      apiKey: patch.apiKey !== undefined ? patch.apiKey.trim() : target.apiKey,
      model: patch.model !== undefined ? patch.model.trim() : target.model,
    };
  }

  const activeProfile =
    nextProfiles.find((p) => p.id === nextActiveId) || nextProfiles[0];
  nextActiveId = activeProfile.id;

  const merged: AiSettings = {
    baseUrl: activeProfile.baseUrl,
    apiKey: activeProfile.apiKey,
    model: activeProfile.model,
    systemPrompt:
      patch.systemPrompt !== undefined
        ? patch.systemPrompt.trim() || DEFAULT_AI_SETTINGS.systemPrompt
        : current.systemPrompt,
    spoilerGranularity:
      patch.spoilerGranularity === "chapter" || patch.spoilerGranularity === "sentence"
        ? patch.spoilerGranularity
        : current.spoilerGranularity,
    profiles: nextProfiles,
    activeProfileId: nextActiveId,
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

const VALID_TTS_CODE_BLOCK_MODES = new Set<TtsCodeBlockMode>([
  "skip",
  "announce",
  "read",
]);

function normalizeCodeBlockMode(raw: unknown): TtsCodeBlockMode {
  return typeof raw === "string" &&
    VALID_TTS_CODE_BLOCK_MODES.has(raw as TtsCodeBlockMode)
    ? (raw as TtsCodeBlockMode)
    : DEFAULT_TTS_SETTINGS.codeBlockMode;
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
    pitch:
      typeof saved.pitch === "number" && Number.isFinite(saved.pitch)
        ? Math.round(Math.max(-20, Math.min(20, saved.pitch)))
        : DEFAULT_TTS_SETTINGS.pitch,
    volume:
      typeof saved.volume === "number" && Number.isFinite(saved.volume)
        ? Math.round(Math.max(0.2, Math.min(1, saved.volume)) * 100) / 100
        : DEFAULT_TTS_SETTINGS.volume,
    sentencePauseMs:
      typeof saved.sentencePauseMs === "number" &&
      Number.isFinite(saved.sentencePauseMs)
        ? Math.round(Math.max(0, Math.min(1200, saved.sentencePauseMs)))
        : DEFAULT_TTS_SETTINGS.sentencePauseMs,
    fallbackToBrowser:
      typeof saved.fallbackToBrowser === "boolean"
        ? saved.fallbackToBrowser
        : DEFAULT_TTS_SETTINGS.fallbackToBrowser,
    cleanTextForSpeech:
      typeof saved.cleanTextForSpeech === "boolean"
        ? saved.cleanTextForSpeech
        : DEFAULT_TTS_SETTINGS.cleanTextForSpeech,
    codeBlockMode: normalizeCodeBlockMode(saved.codeBlockMode),
    resumeBacktrack:
      typeof saved.resumeBacktrack === "boolean"
        ? saved.resumeBacktrack
        : DEFAULT_TTS_SETTINGS.resumeBacktrack,
    sleepFadeOutSec:
      typeof saved.sleepFadeOutSec === "number" &&
      Number.isFinite(saved.sleepFadeOutSec)
        ? Math.round(Math.max(0, Math.min(60, saved.sleepFadeOutSec)))
        : DEFAULT_TTS_SETTINGS.sleepFadeOutSec,
    semanticPauses:
      typeof saved.semanticPauses === "boolean"
        ? saved.semanticPauses
        : DEFAULT_TTS_SETTINGS.semanticPauses,
    autoLanguageVoice:
      typeof saved.autoLanguageVoice === "boolean"
        ? saved.autoLanguageVoice
        : DEFAULT_TTS_SETTINGS.autoLanguageVoice,
    autoEnglishVoice:
      typeof saved.autoEnglishVoice === "string" && saved.autoEnglishVoice.trim()
        ? saved.autoEnglishVoice.trim().slice(0, 120)
        : DEFAULT_TTS_SETTINGS.autoEnglishVoice,
    autoJapaneseVoice:
      typeof saved.autoJapaneseVoice === "string" &&
      saved.autoJapaneseVoice.trim()
        ? saved.autoJapaneseVoice.trim().slice(0, 120)
        : DEFAULT_TTS_SETTINGS.autoJapaneseVoice,
    dialogueVoiceEnabled:
      typeof saved.dialogueVoiceEnabled === "boolean"
        ? saved.dialogueVoiceEnabled
        : DEFAULT_TTS_SETTINGS.dialogueVoiceEnabled,
    dialogueVoice:
      typeof saved.dialogueVoice === "string" && saved.dialogueVoice.trim()
        ? saved.dialogueVoice.trim().slice(0, 120)
        : DEFAULT_TTS_SETTINGS.dialogueVoice,
    pronunciationRules: Array.isArray(saved.pronunciationRules)
      ? sanitizePronunciationRules(saved.pronunciationRules)
      : DEFAULT_TTS_SETTINGS.pronunciationRules,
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
    pitch:
      typeof patch.pitch === "number" && Number.isFinite(patch.pitch)
        ? Math.round(Math.max(-20, Math.min(20, patch.pitch)))
        : typeof saved.pitch === "number" && Number.isFinite(saved.pitch)
        ? Math.round(Math.max(-20, Math.min(20, saved.pitch)))
        : DEFAULT_TTS_SETTINGS.pitch,
    volume:
      typeof patch.volume === "number" && Number.isFinite(patch.volume)
        ? Math.round(Math.max(0.2, Math.min(1, patch.volume)) * 100) / 100
        : typeof saved.volume === "number" && Number.isFinite(saved.volume)
        ? Math.round(Math.max(0.2, Math.min(1, saved.volume)) * 100) / 100
        : DEFAULT_TTS_SETTINGS.volume,
    sentencePauseMs:
      typeof patch.sentencePauseMs === "number" &&
      Number.isFinite(patch.sentencePauseMs)
        ? Math.round(Math.max(0, Math.min(1200, patch.sentencePauseMs)))
        : typeof saved.sentencePauseMs === "number" &&
          Number.isFinite(saved.sentencePauseMs)
        ? Math.round(Math.max(0, Math.min(1200, saved.sentencePauseMs)))
        : DEFAULT_TTS_SETTINGS.sentencePauseMs,
    fallbackToBrowser:
      typeof patch.fallbackToBrowser === "boolean"
        ? patch.fallbackToBrowser
        : typeof saved.fallbackToBrowser === "boolean"
        ? saved.fallbackToBrowser
        : DEFAULT_TTS_SETTINGS.fallbackToBrowser,
    cleanTextForSpeech:
      typeof patch.cleanTextForSpeech === "boolean"
        ? patch.cleanTextForSpeech
        : typeof saved.cleanTextForSpeech === "boolean"
        ? saved.cleanTextForSpeech
        : DEFAULT_TTS_SETTINGS.cleanTextForSpeech,
    codeBlockMode:
      patch.codeBlockMode !== undefined
        ? normalizeCodeBlockMode(patch.codeBlockMode)
        : normalizeCodeBlockMode(saved.codeBlockMode),
    resumeBacktrack:
      typeof patch.resumeBacktrack === "boolean"
        ? patch.resumeBacktrack
        : typeof saved.resumeBacktrack === "boolean"
        ? saved.resumeBacktrack
        : DEFAULT_TTS_SETTINGS.resumeBacktrack,
    sleepFadeOutSec:
      typeof patch.sleepFadeOutSec === "number" &&
      Number.isFinite(patch.sleepFadeOutSec)
        ? Math.round(Math.max(0, Math.min(60, patch.sleepFadeOutSec)))
        : typeof saved.sleepFadeOutSec === "number" &&
          Number.isFinite(saved.sleepFadeOutSec)
        ? Math.round(Math.max(0, Math.min(60, saved.sleepFadeOutSec)))
        : DEFAULT_TTS_SETTINGS.sleepFadeOutSec,
    semanticPauses:
      typeof patch.semanticPauses === "boolean"
        ? patch.semanticPauses
        : typeof saved.semanticPauses === "boolean"
        ? saved.semanticPauses
        : DEFAULT_TTS_SETTINGS.semanticPauses,
    autoLanguageVoice:
      typeof patch.autoLanguageVoice === "boolean"
        ? patch.autoLanguageVoice
        : typeof saved.autoLanguageVoice === "boolean"
        ? saved.autoLanguageVoice
        : DEFAULT_TTS_SETTINGS.autoLanguageVoice,
    autoEnglishVoice:
      typeof patch.autoEnglishVoice === "string" &&
      patch.autoEnglishVoice.trim()
        ? patch.autoEnglishVoice.trim().slice(0, 120)
        : typeof saved.autoEnglishVoice === "string" &&
          saved.autoEnglishVoice.trim()
        ? saved.autoEnglishVoice.trim().slice(0, 120)
        : DEFAULT_TTS_SETTINGS.autoEnglishVoice,
    autoJapaneseVoice:
      typeof patch.autoJapaneseVoice === "string" &&
      patch.autoJapaneseVoice.trim()
        ? patch.autoJapaneseVoice.trim().slice(0, 120)
        : typeof saved.autoJapaneseVoice === "string" &&
          saved.autoJapaneseVoice.trim()
        ? saved.autoJapaneseVoice.trim().slice(0, 120)
        : DEFAULT_TTS_SETTINGS.autoJapaneseVoice,
    dialogueVoiceEnabled:
      typeof patch.dialogueVoiceEnabled === "boolean"
        ? patch.dialogueVoiceEnabled
        : typeof saved.dialogueVoiceEnabled === "boolean"
        ? saved.dialogueVoiceEnabled
        : DEFAULT_TTS_SETTINGS.dialogueVoiceEnabled,
    dialogueVoice:
      typeof patch.dialogueVoice === "string" && patch.dialogueVoice.trim()
        ? patch.dialogueVoice.trim().slice(0, 120)
        : typeof saved.dialogueVoice === "string" && saved.dialogueVoice.trim()
        ? saved.dialogueVoice.trim().slice(0, 120)
        : DEFAULT_TTS_SETTINGS.dialogueVoice,
    pronunciationRules:
      patch.pronunciationRules !== undefined
        ? sanitizePronunciationRules(patch.pronunciationRules)
        : Array.isArray(saved.pronunciationRules)
        ? sanitizePronunciationRules(saved.pronunciationRules)
        : DEFAULT_TTS_SETTINGS.pronunciationRules,
  };
  setSettingRaw("tts_settings", JSON.stringify(merged));
  return getTtsSettings();
}

export function sanitizeBookTtsPreferences(
  raw: unknown,
  base: BookTtsPreferences = DEFAULT_BOOK_TTS_PREFERENCES
): BookTtsPreferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...base };
  }
  const obj = raw as Record<string, unknown>;
  const out: BookTtsPreferences = { ...base };

  if ("voice" in obj) {
    if (obj.voice === null || obj.voice === "") {
      out.voice = null;
    } else if (typeof obj.voice === "string") {
      const trimmed = obj.voice.trim().slice(0, 120);
      out.voice = trimmed || null;
    }
  }
  if ("rate" in obj) {
    if (obj.rate === null) {
      out.rate = null;
    } else if (typeof obj.rate === "number" && Number.isFinite(obj.rate)) {
      out.rate = Math.round(Math.max(0.5, Math.min(2.5, obj.rate)) * 100) / 100;
    }
  }
  if ("pitch" in obj) {
    if (obj.pitch === null) {
      out.pitch = null;
    } else if (typeof obj.pitch === "number" && Number.isFinite(obj.pitch)) {
      out.pitch = Math.round(Math.max(-20, Math.min(20, obj.pitch)));
    }
  }
  if ("autoLanguageVoice" in obj) {
    if (obj.autoLanguageVoice === null) {
      out.autoLanguageVoice = null;
    } else if (typeof obj.autoLanguageVoice === "boolean") {
      out.autoLanguageVoice = obj.autoLanguageVoice;
    }
  }
  if ("dialogueVoiceEnabled" in obj) {
    if (obj.dialogueVoiceEnabled === null) {
      out.dialogueVoiceEnabled = null;
    } else if (typeof obj.dialogueVoiceEnabled === "boolean") {
      out.dialogueVoiceEnabled = obj.dialogueVoiceEnabled;
    }
  }
  if ("dialogueVoice" in obj) {
    if (obj.dialogueVoice === null || obj.dialogueVoice === "") {
      out.dialogueVoice = null;
    } else if (typeof obj.dialogueVoice === "string") {
      const trimmed = obj.dialogueVoice.trim().slice(0, 120);
      out.dialogueVoice = trimmed || null;
    }
  }
  return out;
}

export function getBookTtsPreferences(bookId: string): BookTtsPreferences {
  const db = getDb();
  const row = db
    .prepare(`SELECT prefs_json FROM book_tts_preferences WHERE book_id = ?`)
    .get(bookId) as { prefs_json: string } | undefined;
  if (!row?.prefs_json) return { ...DEFAULT_BOOK_TTS_PREFERENCES };
  try {
    return sanitizeBookTtsPreferences(JSON.parse(row.prefs_json));
  } catch {
    return { ...DEFAULT_BOOK_TTS_PREFERENCES };
  }
}

export function saveBookTtsPreferences(
  bookId: string,
  patch: Partial<BookTtsPreferences>
): BookTtsPreferences {
  const current = getBookTtsPreferences(bookId);
  const next = sanitizeBookTtsPreferences(patch, current);
  const db = getDb();
  db.prepare(
    `
    INSERT INTO book_tts_preferences (book_id, prefs_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(book_id) DO UPDATE SET
      prefs_json = excluded.prefs_json,
      updated_at = excluded.updated_at
  `
  ).run(bookId, JSON.stringify(next), Date.now());
  return next;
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

// ─── PDF Password & OCR Cache ───────────────────────────────────────

export function getBookPdfPassword(bookId: string): string {
  const db = getDb();
  const row = db
    .prepare(`SELECT pdf_password FROM books WHERE id = ? LIMIT 1`)
    .get(bookId) as { pdf_password?: string } | undefined;
  return row?.pdf_password || "";
}

export function updateBookPdfPassword(bookId: string, password: string): boolean {
  const db = getDb();
  const res = db
    .prepare(`UPDATE books SET pdf_password = ? WHERE id = ?`)
    .run(password, bookId);
  return res.changes > 0;
}

export function getPdfOcrPage(
  bookId: string,
  pageNum: number
): PdfOcrPageRecord | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT book_id, page_num, text, lang, updated_at FROM pdf_ocr_pages WHERE book_id = ? AND page_num = ? LIMIT 1`
    )
    .get(bookId, pageNum) as PdfOcrPageRecord | undefined;
  return row ?? null;
}

export function getPdfOcrPagesMap(bookId: string): Map<number, string> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT page_num, text FROM pdf_ocr_pages WHERE book_id = ? ORDER BY page_num ASC`
    )
    .all(bookId) as Array<{ page_num: number; text: string }>;
  const map = new Map<number, string>();
  for (const r of rows) {
    if (r.text && r.text.trim()) {
      map.set(r.page_num, r.text);
    }
  }
  return map;
}

export function listPdfOcrPageNums(bookId: string): number[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT page_num FROM pdf_ocr_pages WHERE book_id = ? ORDER BY page_num ASC`
    )
    .all(bookId) as Array<{ page_num: number }>;
  return rows.map((r) => r.page_num);
}

export function upsertPdfOcrPage(
  bookId: string,
  pageNum: number,
  text: string,
  lang: string
): PdfOcrPageRecord {
  const db = getDb();
  const now = Date.now();
  db.prepare(
    `
    INSERT INTO pdf_ocr_pages (book_id, page_num, text, lang, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(book_id, page_num) DO UPDATE SET
      text = excluded.text,
      lang = excluded.lang,
      updated_at = excluded.updated_at
  `
  ).run(bookId, pageNum, text, lang, now);
  return { book_id: bookId, page_num: pageNum, text, lang, updated_at: now };
}

export function deletePdfOcrPages(bookId: string, pageNum?: number): number {
  const db = getDb();
  if (typeof pageNum === "number" && Number.isInteger(pageNum) && pageNum >= 1) {
    const res = db
      .prepare(`DELETE FROM pdf_ocr_pages WHERE book_id = ? AND page_num = ?`)
      .run(bookId, pageNum);
    return res.changes;
  }
  const res = db
    .prepare(`DELETE FROM pdf_ocr_pages WHERE book_id = ?`)
    .run(bookId);
  return res.changes;
}

// ─── Phase 9: KOReader Sync (kosync) Settings & State ───────────────

let legacyKoreaderHashesBackfilled = false;

export function backfillMissingKoreaderHashesOnce() {
  if (legacyKoreaderHashesBackfilled) return;
  legacyKoreaderHashesBackfilled = true;
  const db = getDb();
  const missing = db
    .prepare(
      `SELECT id, file_path FROM books WHERE koreader_hash IS NULL OR koreader_hash = ''`
    )
    .all() as Array<{ id: string; file_path: string }>;
  if (missing.length === 0) return;

  const updateStmt = db.prepare(
    `UPDATE books SET koreader_hash = ? WHERE id = ?`
  );
  for (const row of missing) {
    try {
      const absPath = path.join(BOOKS_DIR, path.basename(row.file_path));
      if (!fs.existsSync(absPath)) continue;
      const koHash = computeKoreaderPartialMd5FromFile(absPath);
      updateStmt.run(koHash, row.id);
    } catch {
      // Ignore unreadable legacy files
    }
  }
}

export function findBookByKoreaderDocument(documentHash: string): Book | null {
  const norm = (documentHash || "").trim().toLowerCase();
  if (!norm) return null;
  const db = getDb();

  // 1. Primary: exact binary util.partialMD5 match
  const direct = db
    .prepare(`SELECT id FROM books WHERE LOWER(koreader_hash) = ? LIMIT 1`)
    .get(norm) as { id: string } | undefined;
  if (direct) return getBookById(direct.id);

  // Backfill legacy books once and re-check binary partialMD5
  backfillMissingKoreaderHashesOnce();
  const afterBackfill = db
    .prepare(`SELECT id FROM books WHERE LOWER(koreader_hash) = ? LIMIT 1`)
    .get(norm) as { id: string } | undefined;
  if (afterBackfill) return getBookById(afterBackfill.id);

  // 2. Fallback: KOReader "Filename" matching mode (MD5 of book download/stored filename)
  const candidates = db
    .prepare(`SELECT id, title, author, file_path FROM books`)
    .all() as Array<{ id: string; title: string; author: string; file_path: string }>;
  for (const row of candidates) {
    const hashes = getBookCandidateFilenameHashes(row);
    if (hashes.includes(norm)) {
      return getBookById(row.id);
    }
  }
  return null;
}

export function getKoreaderSettings(): KoreaderSettings {
  const raw = getSettingRaw("koreader_settings");
  let saved: Partial<KoreaderSettings> = {};
  if (raw) {
    try {
      saved = JSON.parse(raw);
    } catch {
      saved = {};
    }
  }
  return {
    enabled:
      typeof saved.enabled === "boolean"
        ? saved.enabled
        : DEFAULT_KOREADER_SETTINGS.enabled,
    username:
      typeof saved.username === "string" && saved.username.trim()
        ? saved.username.trim()
        : DEFAULT_KOREADER_SETTINGS.username,
    passwordHash:
      typeof saved.passwordHash === "string"
        ? saved.passwordHash.trim().toLowerCase()
        : "",
    allowRegistration:
      typeof saved.allowRegistration === "boolean"
        ? saved.allowRegistration
        : DEFAULT_KOREADER_SETTINGS.allowRegistration,
  };
}

export function saveKoreaderSettings(
  patch: Partial<KoreaderSettings> & {
    rawPassword?: string;
    clearPassword?: boolean;
  }
): KoreaderSettings {
  const current = getKoreaderSettings();
  let nextPasswordHash = current.passwordHash;
  if (patch.clearPassword === true) {
    nextPasswordHash = "";
  } else if (typeof patch.passwordHash === "string" && patch.passwordHash.trim()) {
    nextPasswordHash = patch.passwordHash.trim().toLowerCase();
  } else if (typeof patch.rawPassword === "string" && patch.rawPassword.trim()) {
    nextPasswordHash = md5Hex(patch.rawPassword.trim());
  }

  const merged: KoreaderSettings = {
    enabled:
      typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
    username:
      typeof patch.username === "string" && patch.username.trim()
        ? patch.username.trim().slice(0, 64)
        : current.username,
    passwordHash: nextPasswordHash,
    allowRegistration:
      typeof patch.allowRegistration === "boolean"
        ? patch.allowRegistration
        : current.allowRegistration,
  };
  setSettingRaw("koreader_settings", JSON.stringify(merged));
  return merged;
}

export function getKoreaderSyncByDocument(
  documentHash: string
): KoreaderSyncRecord | null {
  const norm = (documentHash || "").trim().toLowerCase();
  if (!norm) return null;
  const db = getDb();
  const row = db
    .prepare(
      `
      SELECT
        k.*,
        b.title AS book_title,
        b.format AS book_format
      FROM koreader_sync_state k
      LEFT JOIN books b ON b.id = k.book_id
      WHERE LOWER(k.document) = ?
      LIMIT 1
    `
    )
    .get(norm) as KoreaderSyncRecord | undefined;
  return row ?? null;
}

export function upsertKoreaderSyncState(input: {
  document: string;
  book_id?: string | null;
  username: string;
  progress: string;
  percentage: number;
  device: string;
  device_id: string;
  updated_at?: number;
}): KoreaderSyncRecord {
  const db = getDb();
  const doc = input.document.trim().toLowerCase();
  const updatedAt =
    typeof input.updated_at === "number" && Number.isFinite(input.updated_at)
      ? Math.floor(input.updated_at)
      : Date.now();
  db.prepare(
    `
    INSERT INTO koreader_sync_state (
      document, book_id, username, progress, percentage, device, device_id, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(document) DO UPDATE SET
      book_id = COALESCE(excluded.book_id, koreader_sync_state.book_id),
      username = excluded.username,
      progress = excluded.progress,
      percentage = excluded.percentage,
      device = excluded.device,
      device_id = excluded.device_id,
      updated_at = excluded.updated_at
  `
  ).run(
    doc,
    input.book_id ?? null,
    input.username,
    input.progress,
    input.percentage,
    input.device,
    input.device_id,
    updatedAt
  );
  return getKoreaderSyncByDocument(doc)!;
}

export function listKoreaderSyncRecords(limit = 50): KoreaderSyncRecord[] {
  const db = getDb();
  return db
    .prepare(
      `
      SELECT
        k.*,
        b.title AS book_title,
        b.format AS book_format
      FROM koreader_sync_state k
      LEFT JOIN books b ON b.id = k.book_id
      ORDER BY k.updated_at DESC
      LIMIT ?
    `
    )
    .all(limit) as KoreaderSyncRecord[];
}

export function deleteKoreaderSyncRecord(documentHash: string): boolean {
  const db = getDb();
  const res = db
    .prepare(`DELETE FROM koreader_sync_state WHERE LOWER(document) = ?`)
    .run(documentHash.trim().toLowerCase());
  return res.changes > 0;
}

/**
 * When a new book is uploaded to InkLeaf, link any pre-existing KOReader sync
 * record matching its partialMD5 and seed Web reading_progress if none exists yet.
 */
export function linkExistingKoreaderSyncForBook(book: Book) {
  if (!book.koreader_hash) return;
  const existingSync = getKoreaderSyncByDocument(book.koreader_hash);
  if (!existingSync) return;
  const db = getDb();
  db.prepare(
    `UPDATE koreader_sync_state SET book_id = ? WHERE LOWER(document) = ?`
  ).run(book.id, book.koreader_hash.toLowerCase());

  const currentProg = getProgress(book.id);
  if (!currentProg || existingSync.updated_at > currentProg.updated_at) {
    const converted = parseKoreaderProgressToWeb({
      progress: existingSync.progress,
      percentage01: existingSync.percentage,
      format: book.format || "epub",
      device: existingSync.device,
    });
    upsertProgress({
      book_id: book.id,
      cfi: converted.cfi,
      percentage: converted.percentage100,
      chapter_title: converted.chapterTitle,
      spine_index: converted.spineIndex,
      updated_at: existingSync.updated_at,
      anchor: converted.anchor,
    });
  }
}

// ─── Phase 11: Per-Book PDF Reading Preferences ──────────────────────

export function getBookPdfPreferences(bookId: string): PdfBookPreferences {
  const db = getDb();
  const row = db
    .prepare(`SELECT prefs_json FROM book_pdf_preferences WHERE book_id = ? LIMIT 1`)
    .get(bookId) as { prefs_json?: string } | undefined;
  if (!row?.prefs_json) {
    return sanitizePdfBookPreferences(null, DEFAULT_PDF_BOOK_PREFERENCES);
  }
  try {
    return sanitizePdfBookPreferences(
      JSON.parse(row.prefs_json),
      DEFAULT_PDF_BOOK_PREFERENCES
    );
  } catch {
    return sanitizePdfBookPreferences(null, DEFAULT_PDF_BOOK_PREFERENCES);
  }
}

export function saveBookPdfPreferences(
  bookId: string,
  patch: unknown
): PdfBookPreferences {
  const current = getBookPdfPreferences(bookId);
  const merged = sanitizePdfBookPreferences(patch, current);
  const db = getDb();
  db.prepare(
    `
    INSERT INTO book_pdf_preferences (book_id, prefs_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(book_id) DO UPDATE SET
      prefs_json = excluded.prefs_json,
      updated_at = excluded.updated_at
  `
  ).run(bookId, JSON.stringify(merged), Date.now());
  return merged;
}




// ─── Phase 13: Vocabulary Notebook & Spaced Repetition ──────────────

interface RawVocabularyRow {
  id: string;
  term: string;
  normalized_term: string;
  book_key: string;
  book_id: string | null;
  book_title: string;
  chapter_title: string;
  phonetic: string;
  meaning: string;
  translation: string;
  context: string;
  cfi_range: string;
  anchor_json: string | null;
  lookup_mode: string;
  ease: number;
  interval_days: number;
  repetitions: number;
  lapses: number;
  due_at: number;
  last_reviewed_at: number | null;
  created_at: number;
  updated_at: number;
}

function hydrateVocabularyRow(row: RawVocabularyRow): VocabularyItem {
  const anchor = parseAnchorJson(row.anchor_json ?? undefined);
  return {
    id: row.id,
    term: row.term,
    normalized_term: row.normalized_term,
    book_key: row.book_key || "",
    book_id: row.book_id ?? null,
    book_title: row.book_title || "",
    chapter_title: row.chapter_title || "",
    phonetic: row.phonetic || "",
    meaning: row.meaning || "",
    translation: row.translation || "",
    context: row.context || "",
    cfi_range: row.cfi_range || "",
    ...(anchor ? { anchor } : {}),
    lookup_mode: row.lookup_mode || "dictionary",
    ease: Number(row.ease || 2.5),
    interval_days: Number(row.interval_days || 0),
    repetitions: Number(row.repetitions || 0),
    lapses: Number(row.lapses || 0),
    due_at: Number(row.due_at || 0),
    last_reviewed_at: row.last_reviewed_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function getVocabularyById(id: string): VocabularyItem | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM vocabulary WHERE id = ?`)
    .get(id) as RawVocabularyRow | undefined;
  return row ? hydrateVocabularyRow(row) : null;
}

export function listVocabulary(options?: {
  q?: string;
  bookId?: string;
  filter?: "all" | "due" | "mastered";
  dueBefore?: number;
}): VocabularyItem[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM vocabulary ORDER BY due_at ASC, updated_at DESC`)
    .all() as RawVocabularyRow[];
  const now = options?.dueBefore ?? Date.now();
  const q = options?.q?.trim().toLowerCase() || "";
  const filter = options?.filter || "all";
  return rows
    .map(hydrateVocabularyRow)
    .filter((item) => {
      if (options?.bookId && item.book_id !== options.bookId) return false;
      if (filter === "due" && item.due_at > now) return false;
      if (filter === "mastered" && !isVocabMastered(item)) return false;
      if (!q) return true;
      return (
        item.term.toLowerCase().includes(q) ||
        item.meaning.toLowerCase().includes(q) ||
        item.translation.toLowerCase().includes(q) ||
        item.context.toLowerCase().includes(q) ||
        item.book_title.toLowerCase().includes(q) ||
        item.chapter_title.toLowerCase().includes(q)
      );
    });
}

export function getVocabularyStats(now = Date.now()): VocabularyStats {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT due_at, repetitions, interval_days, last_reviewed_at FROM vocabulary`
    )
    .all() as Array<{
    due_at: number;
    repetitions: number;
    interval_days: number;
    last_reviewed_at: number | null;
  }>;
  const dayStart = startOfLocalDayMs(now);
  let due = 0;
  let mastered = 0;
  let reviewedToday = 0;
  for (const row of rows) {
    if (Number(row.due_at || 0) <= now) due += 1;
    if (isVocabMastered(row)) mastered += 1;
    if (row.last_reviewed_at != null && row.last_reviewed_at >= dayStart) {
      reviewedToday += 1;
    }
  }
  return { total: rows.length, due, mastered, reviewedToday };
}

export function upsertVocabulary(input: {
  term: string;
  phonetic?: string;
  meaning?: string;
  translation?: string;
  context?: string;
  bookId?: string | null;
  bookTitle?: string;
  chapterTitle?: string;
  cfiRange?: string;
  anchor?: ReadingAnchor | null;
  lookupMode?: string;
}): { item: VocabularyItem; created: boolean } {
  const db = getDb();
  const term = input.term.replace(/\s+/g, " ").trim().slice(0, 160);
  const normalized = normalizeVocabTerm(term);
  const bookKey = input.bookId ? input.bookId.trim() : "";
  const now = Date.now();
  const existing = db
    .prepare(
      `SELECT * FROM vocabulary WHERE normalized_term = ? AND book_key = ? LIMIT 1`
    )
    .get(normalized, bookKey) as RawVocabularyRow | undefined;

  if (existing) {
    const nextPhonetic =
      input.phonetic !== undefined ? input.phonetic.slice(0, 120) : existing.phonetic;
    const nextMeaning =
      input.meaning !== undefined && input.meaning.trim().length > 0
        ? input.meaning.slice(0, 4000)
        : existing.meaning;
    const nextTranslation =
      input.translation !== undefined && input.translation.trim().length > 0
        ? input.translation.slice(0, 4000)
        : existing.translation;
    const nextContext =
      input.context !== undefined && input.context.trim().length > 0
        ? input.context.slice(0, 1200)
        : existing.context;
    const nextBookTitle =
      input.bookTitle && input.bookTitle.trim()
        ? input.bookTitle.slice(0, 200)
        : existing.book_title;
    const nextChapter =
      input.chapterTitle && input.chapterTitle.trim()
        ? input.chapterTitle.slice(0, 200)
        : existing.chapter_title;
    const nextCfi =
      input.cfiRange && input.cfiRange.trim() ? input.cfiRange : existing.cfi_range;
    const anchorJson =
      input.anchor != null
        ? serializeAnchor(sanitizeAnchor(input.anchor))
        : existing.anchor_json;
    const nextMode =
      input.lookupMode && input.lookupMode.trim()
        ? input.lookupMode.slice(0, 32)
        : existing.lookup_mode;

    db.prepare(
      `UPDATE vocabulary SET
        term = ?, phonetic = ?, meaning = ?, translation = ?, context = ?,
        book_title = ?, chapter_title = ?, cfi_range = ?, anchor_json = ?,
        lookup_mode = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      existing.term,
      nextPhonetic,
      nextMeaning,
      nextTranslation,
      nextContext,
      nextBookTitle,
      nextChapter,
      nextCfi,
      anchorJson,
      nextMode,
      now,
      existing.id
    );
    return {
      item: getVocabularyById(existing.id)!,
      created: false,
    };
  }

  const id = crypto.randomUUID();
  const anchorJson =
    input.anchor != null ? serializeAnchor(sanitizeAnchor(input.anchor)) : null;
  db.prepare(
    `INSERT INTO vocabulary (
      id, term, normalized_term, book_key, book_id, book_title, chapter_title,
      phonetic, meaning, translation, context, cfi_range, anchor_json, lookup_mode,
      ease, interval_days, repetitions, lapses, due_at, last_reviewed_at,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 2.5, 0, 0, 0, ?, NULL, ?, ?)`
  ).run(
    id,
    term,
    normalized,
    bookKey,
    input.bookId || null,
    (input.bookTitle || "").slice(0, 200),
    (input.chapterTitle || "").slice(0, 200),
    (input.phonetic || "").slice(0, 120),
    (input.meaning || "").slice(0, 4000),
    (input.translation || "").slice(0, 4000),
    (input.context || "").slice(0, 1200),
    (input.cfiRange || "").slice(0, 500),
    anchorJson,
    (input.lookupMode || "dictionary").slice(0, 32),
    now,
    now,
    now
  );
  return {
    item: getVocabularyById(id)!,
    created: true,
  };
}

export function updateVocabulary(
  id: string,
  patch: {
    term?: string;
    phonetic?: string;
    meaning?: string;
    translation?: string;
    context?: string;
  }
): VocabularyItem | null {
  const db = getDb();
  const existing = getVocabularyById(id);
  if (!existing) return null;
  const now = Date.now();
  let nextTerm = existing.term;
  let nextNormalized = existing.normalized_term;
  if (patch.term !== undefined) {
    nextTerm = patch.term.replace(/\s+/g, " ").trim().slice(0, 160);
    if (!nextTerm) throw new Error("EMPTY_TERM");
    nextNormalized = normalizeVocabTerm(nextTerm);
    const dup = db
      .prepare(
        `SELECT id FROM vocabulary WHERE normalized_term = ? AND book_key = ? AND id != ? LIMIT 1`
      )
      .get(nextNormalized, existing.book_key, id) as { id: string } | undefined;
    if (dup) throw new Error("DUPLICATE_TERM");
  }
  db.prepare(
    `UPDATE vocabulary SET
      term = ?, normalized_term = ?, phonetic = ?, meaning = ?,
      translation = ?, context = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    nextTerm,
    nextNormalized,
    patch.phonetic !== undefined ? patch.phonetic.slice(0, 120) : existing.phonetic,
    patch.meaning !== undefined ? patch.meaning.slice(0, 4000) : existing.meaning,
    patch.translation !== undefined
      ? patch.translation.slice(0, 4000)
      : existing.translation,
    patch.context !== undefined ? patch.context.slice(0, 1200) : existing.context,
    now,
    id
  );
  return getVocabularyById(id);
}

export function reviewVocabulary(
  id: string,
  rating: VocabReviewRating,
  now = Date.now()
): VocabularyItem | null {
  const db = getDb();
  const existing = getVocabularyById(id);
  if (!existing) return null;
  const next = scheduleVocabReview(
    {
      ease: existing.ease,
      interval_days: existing.interval_days,
      repetitions: existing.repetitions,
      lapses: existing.lapses,
      due_at: existing.due_at,
    },
    rating,
    now
  );
  db.prepare(
    `UPDATE vocabulary SET
      ease = ?, interval_days = ?, repetitions = ?, lapses = ?,
      due_at = ?, last_reviewed_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    next.ease,
    next.interval_days,
    next.repetitions,
    next.lapses,
    next.due_at,
    now,
    now,
    id
  );
  return getVocabularyById(id);
}

export function deleteVocabulary(id: string): boolean {
  const db = getDb();
  const res = db.prepare(`DELETE FROM vocabulary WHERE id = ?`).run(id);
  return res.changes > 0;
}

// ─── MCP (Model Context Protocol) Settings, Write Plans & Audit Log ──

export const VALID_MCP_TOKEN_RE = /^[\x21-\x7e]{16,200}$/;

export function generateMcpToken(): string {
  return `inkleaf_mcp_${crypto.randomBytes(24).toString("hex")}`;
}

export function getMcpSettings(): McpSettings {
  const raw = getSettingRaw("mcp_settings");
  let saved: Partial<McpSettings> = {};
  if (raw) {
    try {
      saved = JSON.parse(raw);
    } catch {
      saved = {};
    }
  }
  return {
    enabled:
      typeof saved.enabled === "boolean"
        ? saved.enabled
        : DEFAULT_MCP_SETTINGS.enabled,
    token:
      typeof saved.token === "string" ? saved.token.trim() : DEFAULT_MCP_SETTINGS.token,
    allowWrites:
      typeof saved.allowWrites === "boolean"
        ? saved.allowWrites
        : DEFAULT_MCP_SETTINGS.allowWrites,
  };
}

export function saveMcpSettings(
  patch: Partial<McpSettings> & { rotateToken?: boolean }
): McpSettings {
  const current = getMcpSettings();
  const nextEnabled =
    typeof patch.enabled === "boolean" ? patch.enabled : current.enabled;
  const nextAllowWrites =
    typeof patch.allowWrites === "boolean"
      ? patch.allowWrites
      : current.allowWrites;

  let nextToken = current.token;
  if (patch.rotateToken === true) {
    nextToken = generateMcpToken();
  } else if (typeof patch.token === "string") {
    const trimmed = patch.token.trim();
    if (VALID_MCP_TOKEN_RE.test(trimmed)) {
      nextToken = trimmed;
    }
  }
  if (nextEnabled && !VALID_MCP_TOKEN_RE.test(nextToken)) {
    nextToken = generateMcpToken();
  }

  const merged: McpSettings = {
    enabled: nextEnabled,
    token: nextToken,
    allowWrites: nextAllowWrites,
  };
  setSettingRaw("mcp_settings", JSON.stringify(merged));
  return merged;
}

interface RawMcpWritePlanRow {
  id: string;
  action: string;
  summary: string;
  payload_json: string;
  status: string;
  result_json: string | null;
  error: string | null;
  created_at: number;
  confirmed_at: number | null;
  applied_at: number | null;
  expires_at: number;
}

function hydrateMcpWritePlan(row: RawMcpWritePlanRow): McpWritePlan {
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.payload_json);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      payload = parsed as Record<string, unknown>;
    }
  } catch {
    payload = {};
  }

  let result: Record<string, unknown> | null = null;
  if (row.result_json) {
    try {
      const parsed = JSON.parse(row.result_json);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        result = parsed as Record<string, unknown>;
      }
    } catch {
      result = null;
    }
  }

  const validStatuses = new Set<McpWritePlanStatus>([
    "planned",
    "confirmed",
    "applying",
    "applied",
    "cancelled",
    "failed",
  ]);
  const status: McpWritePlanStatus = validStatuses.has(
    row.status as McpWritePlanStatus
  )
    ? (row.status as McpWritePlanStatus)
    : "planned";

  return {
    id: row.id,
    action: row.action,
    summary: row.summary,
    payload,
    status,
    result,
    error: row.error ?? null,
    created_at: Number(row.created_at || 0),
    confirmed_at: row.confirmed_at != null ? Number(row.confirmed_at) : null,
    applied_at: row.applied_at != null ? Number(row.applied_at) : null,
    expires_at: Number(row.expires_at || 0),
  };
}

function pruneAuditLogRows(db: Database.Database) {
  db.prepare(
    `DELETE FROM mcp_audit_log
     WHERE id NOT IN (
       SELECT id FROM mcp_audit_log ORDER BY created_at DESC LIMIT 1000
     )`
  ).run();
}

export function pruneExpiredMcpWritePlans(now = Date.now()): number {
  const db = getDb();
  const cutoffOld = now - 24 * 60 * 60 * 1000;
  const staleApplyingCutoff = now - 60_000;
  const tx = db.transaction(() => {
    // Recover any plans stranded in 'applying' after an abrupt process crash
    db.prepare(
      `UPDATE mcp_write_plans
       SET status = 'failed', error = COALESCE(error, '执行期间服务中断，已标记失败')
       WHERE status = 'applying' AND COALESCE(confirmed_at, created_at) <= ?`
    ).run(staleApplyingCutoff);
    // Cancel active plans that have expired
    const expired = db
      .prepare(
        `UPDATE mcp_write_plans
         SET status = 'cancelled', error = COALESCE(error, '写入计划已过期')
         WHERE status IN ('planned', 'confirmed') AND expires_at <= ?`
      )
      .run(now);
    // Clean up historical rows older than 24h
    db.prepare(
      `DELETE FROM mcp_write_plans
       WHERE status IN ('applied', 'cancelled', 'failed') AND created_at < ?`
    ).run(cutoffOld);
    return expired.changes;
  });
  return tx.immediate();
}

export function createMcpWritePlan(input: {
  action: string;
  summary: string;
  payload: Record<string, unknown>;
  ttlMs?: number;
}): McpWritePlan {
  const db = getDb();
  const now = Date.now();
  pruneExpiredMcpWritePlans(now);

  const tx = db.transaction(() => {
    // Enforce a soft cap of 100 active write plans to prevent unbounded accumulation
    const activeCountRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM mcp_write_plans WHERE status IN ('planned', 'confirmed') AND expires_at > ?`
      )
      .get(now) as { cnt: number };
    if ((activeCountRow?.cnt || 0) >= 100) {
      db.prepare(
        `UPDATE mcp_write_plans
         SET status = 'cancelled', error = '超出待确认计划数量上限，已自动淘汰较早计划'
         WHERE id IN (
           SELECT id FROM mcp_write_plans
           WHERE status IN ('planned', 'confirmed')
           ORDER BY created_at ASC
           LIMIT 20
         )`
      ).run();
    }

    const id = `plan_${crypto.randomBytes(12).toString("hex")}`;
    const ttlMs = Math.max(
      60_000,
      Math.min(60 * 60 * 1000, Math.floor(input.ttlMs ?? 15 * 60 * 1000))
    );
    const expiresAt = now + ttlMs;

    db.prepare(
      `INSERT INTO mcp_write_plans (
        id, action, summary, payload_json, status, created_at, expires_at
      ) VALUES (?, ?, ?, ?, 'planned', ?, ?)`
    ).run(
      id,
      input.action.slice(0, 80),
      input.summary.slice(0, 500),
      JSON.stringify(input.payload),
      now,
      expiresAt
    );

    return getMcpWritePlan(id)!;
  });

  return tx.immediate();
}

export function getMcpWritePlan(id: string): McpWritePlan | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM mcp_write_plans WHERE id = ?`)
    .get(id) as RawMcpWritePlanRow | undefined;
  return row ? hydrateMcpWritePlan(row) : null;
}

export function listMcpWritePlans(opts?: {
  status?: McpWritePlanStatus | "active";
  limit?: number;
}): McpWritePlan[] {
  const db = getDb();
  const now = Date.now();
  pruneExpiredMcpWritePlans(now);
  const limit = Math.max(1, Math.min(100, Math.floor(opts?.limit ?? 30)));
  const status = opts?.status;

  let rows: RawMcpWritePlanRow[];
  if (status === "active") {
    rows = db
      .prepare(
        `SELECT * FROM mcp_write_plans
         WHERE status IN ('planned', 'confirmed') AND expires_at > ?
         ORDER BY created_at DESC LIMIT ?`
      )
      .all(now, limit) as RawMcpWritePlanRow[];
  } else if (status) {
    rows = db
      .prepare(
        `SELECT * FROM mcp_write_plans
         WHERE status = ?
         ORDER BY created_at DESC LIMIT ?`
      )
      .all(status, limit) as RawMcpWritePlanRow[];
  } else {
    rows = db
      .prepare(
        `SELECT * FROM mcp_write_plans
         ORDER BY created_at DESC LIMIT ?`
      )
      .all(limit) as RawMcpWritePlanRow[];
  }
  return rows.map(hydrateMcpWritePlan);
}

export function confirmMcpWritePlan(
  id: string
):
  | { ok: true; plan: McpWritePlan }
  | { ok: false; reason: string; plan?: McpWritePlan } {
  const db = getDb();
  const now = Date.now();
  const tx = db.transaction(() => {
    const existing = getMcpWritePlan(id);
    if (!existing) {
      return { ok: false as const, reason: "找不到对应的写入计划" };
    }
    if (
      existing.expires_at <= now &&
      (existing.status === "planned" || existing.status === "confirmed")
    ) {
      db.prepare(
        `UPDATE mcp_write_plans SET status = 'cancelled', error = '写入计划已过期' WHERE id = ?`
      ).run(id);
      return {
        ok: false as const,
        reason: "写入计划已过期，请重新生成写入计划",
        plan: getMcpWritePlan(id) ?? existing,
      };
    }
    if (existing.status !== "planned") {
      return {
        ok: false as const,
        reason: `当前写入计划状态为 ${existing.status}，无法重复确认`,
        plan: existing,
      };
    }
    const res = db
      .prepare(
        `UPDATE mcp_write_plans
         SET status = 'confirmed', confirmed_at = ?
         WHERE id = ? AND status = 'planned' AND expires_at > ?`
      )
      .run(now, id, now);
    if (res.changes !== 1) {
      return {
        ok: false as const,
        reason: "确认写入计划失败，状态已变更或已过期",
        plan: getMcpWritePlan(id) ?? existing,
      };
    }
    return { ok: true as const, plan: getMcpWritePlan(id)! };
  });
  return tx.immediate();
}

/**
 * Atomically claims a confirmed write plan, runs the synchronous DB mutation,
 * marks it applied/failed, and writes the audit log inside a single IMMEDIATE
 * transaction — eliminating crash-stranded `applying` rows and TOCTOU replays.
 */
export function executeConfirmedMcpWritePlan(
  id: string,
  executor: (
    plan: McpWritePlan
  ) => {
    result: Record<string, unknown>;
    entityId: string | null;
    afterCommit?: () => void;
  },
  formatError: (err: unknown) => string
):
  | {
      ok: true;
      plan: McpWritePlan;
      audit: McpAuditLogEntry;
      result: Record<string, unknown>;
    }
  | {
      ok: false;
      reason: string;
      status?: McpWritePlanStatus;
    } {
  const db = getDb();
  const now = Date.now();
  let postCommitHook: (() => void) | undefined;

  const tx = db.transaction(() => {
    const existing = getMcpWritePlan(id);
    if (!existing) {
      return { ok: false as const, reason: "找不到对应的写入计划" };
    }
    if (existing.status === "planned") {
      return {
        ok: false as const,
        reason: "写入计划尚未确认，请先调用 confirm_write 确认后再执行 apply_write",
        status: existing.status,
      };
    }
    if (existing.status === "applied") {
      return {
        ok: false as const,
        reason: "该写入计划已执行完成，不可重复执行",
        status: existing.status,
      };
    }
    if (existing.status === "applying") {
      return {
        ok: false as const,
        reason: "该写入计划正在执行中，请勿并发重复调用",
        status: existing.status,
      };
    }
    if (existing.status !== "confirmed") {
      return {
        ok: false as const,
        reason: `当前写入计划状态为 ${existing.status}，无法执行`,
        status: existing.status,
      };
    }
    if (existing.expires_at <= now) {
      db.prepare(
        `UPDATE mcp_write_plans SET status = 'cancelled', error = '写入计划已过期' WHERE id = ?`
      ).run(id);
      return {
        ok: false as const,
        reason: "写入计划已过期，请重新生成计划并确认",
        status: "cancelled" as McpWritePlanStatus,
      };
    }

    const claim = db
      .prepare(
        `UPDATE mcp_write_plans
         SET status = 'applying'
         WHERE id = ? AND status = 'confirmed' AND expires_at > ?`
      )
      .run(id, now);
    if (claim.changes !== 1) {
      return {
        ok: false as const,
        reason: "锁定写入计划失败，状态已变更或已过期",
        status: getMcpWritePlan(id)?.status,
      };
    }

    const auditId = `audit_${crypto.randomBytes(10).toString("hex")}`;
    try {
      const { result, entityId, afterCommit } = executor(existing);
      postCommitHook = afterCommit;

      db.prepare(
        `UPDATE mcp_write_plans
         SET status = 'applied', result_json = ?, error = NULL, applied_at = ?
         WHERE id = ?`
      ).run(JSON.stringify(result), now, id);

      db.prepare(
        `INSERT INTO mcp_audit_log (
          id, plan_id, action, status, summary, entity_id, error, created_at
        ) VALUES (?, ?, ?, 'applied', ?, ?, NULL, ?)`
      ).run(auditId, id, existing.action, existing.summary, entityId ?? null, now);
      pruneAuditLogRows(db);

      const audit: McpAuditLogEntry = {
        id: auditId,
        plan_id: id,
        action: existing.action,
        status: "applied",
        summary: existing.summary,
        entity_id: entityId ?? null,
        error: null,
        created_at: now,
      };
      return {
        ok: true as const,
        plan: getMcpWritePlan(id)!,
        audit,
        result,
      };
    } catch (err) {
      const safeErr = formatError(err).slice(0, 500);
      db.prepare(
        `UPDATE mcp_write_plans
         SET status = 'failed', result_json = NULL, error = ?, applied_at = NULL
         WHERE id = ?`
      ).run(safeErr, id);

      db.prepare(
        `INSERT INTO mcp_audit_log (
          id, plan_id, action, status, summary, entity_id, error, created_at
        ) VALUES (?, ?, ?, 'failed', ?, NULL, ?, ?)`
      ).run(auditId, id, existing.action, existing.summary, safeErr, now);
      pruneAuditLogRows(db);

      return {
        ok: false as const,
        reason: safeErr,
        status: "failed" as McpWritePlanStatus,
      };
    }
  });

  const outcome = tx.immediate();
  if (outcome.ok && postCommitHook) {
    try {
      postCommitHook();
    } catch (err) {
      console.error("Post-commit MCP hook error:", err);
    }
  }
  return outcome;
}

export function cancelMcpWritePlan(
  id: string
):
  | { ok: true; plan: McpWritePlan }
  | { ok: false; reason: string; plan?: McpWritePlan } {
  const db = getDb();
  const now = Date.now();
  const tx = db.transaction(() => {
    const existing = getMcpWritePlan(id);
    if (!existing) {
      return { ok: false as const, reason: "找不到对应的写入计划" };
    }
    if (existing.status !== "planned" && existing.status !== "confirmed") {
      return {
        ok: false as const,
        reason: `当前写入计划状态为 ${existing.status}，无法取消`,
        plan: existing,
      };
    }
    const res = db
      .prepare(
        `UPDATE mcp_write_plans
         SET status = 'cancelled', error = '已由调用方取消'
         WHERE id = ? AND status IN ('planned', 'confirmed')`
      )
      .run(id);
    if (res.changes !== 1) {
      return {
        ok: false as const,
        reason: "取消写入计划失败，状态已变更",
        plan: getMcpWritePlan(id) ?? existing,
      };
    }
    const auditId = `audit_${crypto.randomBytes(10).toString("hex")}`;
    db.prepare(
      `INSERT INTO mcp_audit_log (
        id, plan_id, action, status, summary, entity_id, error, created_at
      ) VALUES (?, ?, ?, 'cancelled', ?, NULL, '已由调用方取消', ?)`
    ).run(auditId, id, existing.action, existing.summary, now);
    pruneAuditLogRows(db);
    return { ok: true as const, plan: getMcpWritePlan(id)! };
  });
  return tx.immediate();
}

export function listMcpAuditLogs(limit = 50): McpAuditLogEntry[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT id, plan_id, action, status, summary, entity_id, error, created_at
       FROM mcp_audit_log
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(safeLimit) as Array<{
    id: string;
    plan_id: string | null;
    action: string;
    status: string;
    summary: string;
    entity_id: string | null;
    error: string | null;
    created_at: number;
  }>;
  return rows.map((r) => ({
    id: r.id,
    plan_id: r.plan_id ?? null,
    action: r.action,
    status:
      r.status === "applied" || r.status === "failed" || r.status === "cancelled"
        ? r.status
        : "applied",
    summary: r.summary,
    entity_id: r.entity_id ?? null,
    error: r.error ?? null,
    created_at: Number(r.created_at || 0),
  }));
}


