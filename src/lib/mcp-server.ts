import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { retrieveBookPassages } from "./book-rag";
import {
  BOOKS_DIR,
  ShelfError,
  batchUpdateBooks,
  cancelMcpWritePlan,
  confirmMcpWritePlan,
  createBookmark,
  createHighlight,
  createMcpWritePlan,
  createShelf,
  deleteBook,
  deleteBookmark,
  deleteHighlightById,
  deleteShelf,
  deleteVocabulary,
  executeConfirmedMcpWritePlan,
  getBookById,
  getBookPdfPassword,
  getHighlightById,
  getMcpSettings,
  getPdfOcrPagesMap,
  getProgress,
  getShelfById,
  getVocabularyById,
  getVocabularyStats,
  listAllBookmarks,
  listAllHighlights,
  listBookmarks,
  listBooks,
  listHighlights,
  listMcpAuditLogs,
  listMcpWritePlans,
  listShelves,
  listTags,
  listVocabulary,
  updateBookMetadata,
  updateHighlightById,
  updateShelf,
  upsertProgress,
  upsertVocabulary,
} from "./db";
import { extractEpubChapters, searchEpubText } from "./epub-parser";
import {
  PdfPasswordError,
  extractPdfPageRange,
  getPdfPageCount,
  searchPdfText,
} from "./pdf-parser";
import { getReadingStatsSummary } from "./phase12-db";
import type {
  Book,
  HighlightColor,
  McpSettingsPublic,
  McpWritePlanStatus,
  ReadingStatus,
} from "./types";

export const MCP_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"] as const;
export const MCP_DEFAULT_PROTOCOL_VERSION = "2025-03-26";
export const MCP_SERVER_INFO = {
  name: "inkleaf-mcp",
  version: "1.0.0",
};

const VALID_HIGHLIGHT_COLORS = new Set<HighlightColor>([
  "yellow",
  "green",
  "blue",
  "pink",
]);
const VALID_READING_STATUSES = new Set<ReadingStatus | "auto">([
  "unread",
  "reading",
  "finished",
  "auto",
]);
const HEAVY_CONTENT_TOOLS = new Set([
  "search_book_content",
  "get_book_content",
  "get_book_toc",
  "get_reading_recap",
]);
const SEARCH_WALL_BUDGET_MS = 8_000;

export class McpDomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpDomainError";
  }
}

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: unknown;
  method?: unknown;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpDispatchOutcome {
  response: JsonRpcResponse | null;
  protocolVersion?: string;
  httpStatus?: number;
}

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpResourceTemplateDefinition {
  uriTemplate: string;
  name: string;
  description: string;
  mimeType: string;
}

export function maskMcpToken(token: string): string {
  if (!token) return "";
  if (token.length <= 16) return "••••••••";
  return `${token.slice(0, 12)}••••${token.slice(-4)}`;
}

export function toPublicMcpSettings(): McpSettingsPublic {
  const settings = getMcpSettings();
  return {
    enabled: settings.enabled,
    hasToken: settings.token.length >= 16,
    tokenPreview: maskMcpToken(settings.token),
    allowWrites: settings.allowWrites,
  };
}

/**
 * Authenticates `/api/mcp` requests strictly via `Authorization: Bearer <token>`
 * using constant-time SHA-256 comparison (never via Web session cookies).
 */
export function verifyMcpBearerToken(
  authHeader: string | null
):
  | { ok: true }
  | { ok: false; status: 401 | 403 | 503; error: string } {
  const settings = getMcpSettings();
  if (!settings.enabled) {
    return {
      ok: false,
      status: 403,
      error: "MCP 服务未启用，请先在墨笺设置中开启 MCP 协议服务",
    };
  }
  if (!settings.token || settings.token.length < 16) {
    return {
      ok: false,
      status: 503,
      error: "MCP 访问令牌未配置，请在设置页生成访问令牌",
    };
  }
  if (!authHeader) {
    return {
      ok: false,
      status: 401,
      error: "缺少 Authorization: Bearer <token> 认证头",
    };
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match) {
    return {
      ok: false,
      status: 401,
      error: "Authorization 头格式无效，应为 Bearer <token>",
    };
  }
  const presented = match[1];
  const expectedHash = crypto.createHash("sha256").update(settings.token).digest();
  const presentedHash = crypto.createHash("sha256").update(presented).digest();
  if (!crypto.timingSafeEqual(expectedHash, presentedHash)) {
    return {
      ok: false,
      status: 401,
      error: "MCP 访问令牌无效",
    };
  }
  return { ok: true };
}

export function isHeavyMcpMessage(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  if (obj.method === "tools/call" && obj.params && typeof obj.params === "object") {
    const name = (obj.params as Record<string, unknown>).name;
    return typeof name === "string" && HEAVY_CONTENT_TOOLS.has(name);
  }
  if (obj.method === "resources/read" && obj.params && typeof obj.params === "object") {
    const uri = (obj.params as Record<string, unknown>).uri;
    return typeof uri === "string" && uri.endsWith("/toc");
  }
  return false;
}

function toSafeMcpError(err: unknown, fallback: string): string {
  if (err instanceof McpDomainError || err instanceof ShelfError) {
    return err.message;
  }
  if (err instanceof PdfPasswordError) {
    return "该 PDF 已加密且密码不可用，无法解析正文";
  }
  console.error("[MCP] Internal error:", err);
  return fallback;
}

function sanitizeBookForMcp(book: Book) {
  return {
    id: book.id,
    title: book.title,
    author: book.author,
    description: book.description,
    language: book.language,
    format:
      book.format || (book.file_path.toLowerCase().endsWith(".pdf") ? "pdf" : "epub"),
    file_size: book.file_size,
    has_cover: Boolean(book.cover_path),
    is_encrypted: Boolean(book.is_encrypted),
    series: book.series || "",
    series_index: book.series_index ?? null,
    reading_status: book.reading_status || "unread",
    shelf_ids: book.shelf_ids || [],
    tags: book.tags || [],
    percentage: Number(book.percentage ?? 0),
    chapter_title: book.chapter_title || "",
    created_at: book.created_at,
    last_opened_at: book.last_opened_at,
    progress_updated_at: book.progress_updated_at ?? null,
    reader_url: `/read/${book.id}`,
  };
}

function resolveBookDiskPath(book: Book): string | null {
  const base = path.basename((book.file_path || "").trim());
  if (!base || base === "." || base === "..") return null;
  const root = path.resolve(BOOKS_DIR);
  const fullPath = path.resolve(root, base);
  if (!fullPath.startsWith(`${root}${path.sep}`)) return null;
  try {
    if (!fs.statSync(fullPath).isFile()) return null;
  } catch {
    return null;
  }
  return fullPath;
}

function isPdfBook(book: Book): boolean {
  return book.format === "pdf" || book.file_path.toLowerCase().endsWith(".pdf");
}

function clampInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(raw)));
}

function asString(raw: unknown, maxLen = 2000): string | undefined {
  if (typeof raw !== "string") return undefined;
  return raw.trim().slice(0, maxLen);
}

function parseStrictStringArray(
  raw: unknown,
  fieldName: string,
  maxItems: number,
  maxLen = 120
): { ok: true; values: string[] | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, values: undefined };
  if (!Array.isArray(raw)) {
    return { ok: false, error: `参数 ${fieldName} 必须为字符串数组` };
  }
  if (raw.length > maxItems) {
    return { ok: false, error: `参数 ${fieldName} 数量超出上限（最多 ${maxItems} 项）` };
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.trim()) {
      return { ok: false, error: `参数 ${fieldName} 中包含空值或非字符串项` };
    }
    out.push(item.trim().slice(0, maxLen));
  }
  return { ok: true, values: Array.from(new Set(out)) };
}

function validateShelfIdsExist(shelfIds: string[]): string[] {
  const missing: string[] = [];
  for (const id of shelfIds) {
    if (!getShelfById(id)) missing.push(id);
  }
  return missing;
}

function validateBookIdsExist(bookIds: string[]): string[] {
  const missing: string[] = [];
  for (const id of bookIds) {
    if (!getBookById(id)) missing.push(id);
  }
  return missing;
}

function hasShelfNameCollision(name: string, excludeShelfId?: string): boolean {
  const norm = name.trim().toLowerCase();
  return listShelves().some(
    (s) => s.id !== excludeShelfId && s.name.trim().toLowerCase() === norm
  );
}

function toolSuccess(data: unknown) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(data, null, 2),
      },
    ],
    isError: false,
  };
}

function toolError(message: string, details?: Record<string, unknown>) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            error: message,
            ...(details || {}),
          },
          null,
          2
        ),
      },
    ],
    isError: true,
  };
}

function ensureWritesAllowed(): string | null {
  const settings = getMcpSettings();
  if (!settings.allowWrites) {
    return "当前 MCP 服务处于只读模式（设置页已关闭允许写入），拒绝执行写操作";
  }
  return null;
}

// ─── Tool & Resource Definitions ─────────────────────────────────────

export const MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  // Read tools
  {
    name: "health",
    description: "检查墨笺 (InkLeaf) MCP 服务运行状态、版本与可写权限。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "library_stats",
    description:
      "获取书库统计概览：书籍总数、格式与阅读状态分布、书架/标签/划线/书签/生词本及近期阅读时长汇总。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_books",
    description:
      "列出书库中的电子书，支持按关键词、格式、阅读状态、书架、标签筛选及排序分页，并返回阅读器跳转路径 /read/<bookId>。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "按书名、作者、简介、系列或标签模糊匹配" },
        format: { type: "string", enum: ["epub", "pdf", "mobi"], description: "电子书格式" },
        status: { type: "string", enum: ["unread", "reading", "finished"], description: "阅读状态" },
        shelf_id: { type: "string", description: "按书架 ID 筛选" },
        tag: { type: "string", description: "按标签名筛选" },
        sort: {
          type: "string",
          enum: ["recent", "created", "progress", "title", "author"],
          description: "排序方式，默认 recent",
        },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "返回条数，默认 30" },
        offset: { type: "integer", minimum: 0, description: "分页偏移，默认 0" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "search_books",
    description: "按关键词快速搜索书库中的电子书（匹配书名、作者、简介、系列、标签）。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索关键词" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "最大返回数量，默认 20" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_book",
    description: "获取单本书籍的完整元数据、阅读进度、划线与书签数量。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "书籍 ID" },
      },
      required: ["book_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_book_toc",
    description: "获取书籍目录结构（EPUB 返回章节索引、标题与字数；PDF 返回总页数信息）。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "书籍 ID" },
      },
      required: ["book_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_book_content",
    description:
      "读取书籍指定章节或页码范围的正文内容。EPUB 使用 0-based start_chapter/end_chapter（单次最多 5 章）；PDF 使用 1-based start_page/end_page（单次最多 10 页，自动合并 OCR 文本）。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "书籍 ID" },
        start_chapter: { type: "integer", minimum: 0, description: "EPUB 起始章节索引（0-based）" },
        end_chapter: { type: "integer", minimum: 0, description: "EPUB 结束章节索引（0-based，含）" },
        start_page: { type: "integer", minimum: 1, description: "PDF 起始页码（1-based）" },
        end_page: { type: "integer", minimum: 1, description: "PDF 结束页码（1-based，含）" },
        max_chars: {
          type: "integer",
          minimum: 500,
          maximum: 40000,
          description: "最大返回字符数，默认 16000",
        },
      },
      required: ["book_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "search_book_content",
    description: "在单本书或全书库正文中全文检索关键词，返回命中章节/页码与上下文摘录。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "检索关键词" },
        book_id: { type: "string", description: "可选：限定在某本书内检索；留空则跨书检索" },
        max_results: { type: "integer", minimum: 1, maximum: 100, description: "最大命中数，默认 30" },
        max_books: { type: "integer", minimum: 1, maximum: 20, description: "跨书检索时最多扫描书数，默认 10" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_bookshelves",
    description: "列出所有自定义书架及标签（包含关联书籍数量）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_highlights",
    description: "列出或搜索划线与批注，支持按书籍、关键词、颜色、是否含批注筛选。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "可选：按书籍 ID 筛选" },
        query: { type: "string", description: "可选：按划线原文、批注、章节或书名搜索" },
        color: { type: "string", enum: ["yellow", "green", "blue", "pink"], description: "可选：按颜色筛选" },
        has_note: { type: "boolean", description: "可选：仅返回带有批注的划线" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "返回条数，默认 50" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_bookmarks",
    description: "列出书签，支持按书籍 ID 筛选。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "可选：按书籍 ID 筛选" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "返回条数，默认 50" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_reading_progress",
    description: "获取指定书籍或全部在读书籍的当前阅读进度与章节位置。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "可选：指定书籍 ID；留空则返回所有有阅读进度的书籍" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_reading_recap",
    description:
      "防剧透前情回顾：仅提取读者当前已读进度之前的原文片段与引用位置，避免向 AI 泄露未读章节内容。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "书籍 ID" },
        query: { type: "string", description: "可选：围绕特定人物/问题检索已读片段" },
        max_passages: { type: "integer", minimum: 1, maximum: 16, description: "最大片段数，默认 8" },
        max_chars: { type: "integer", minimum: 1000, maximum: 24000, description: "最大总字符数，默认 10000" },
      },
      required: ["book_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_reading_stats",
    description: "获取阅读统计数据：总时长、今日/本周/本月时长、连续阅读天数、每日明细及最常读书籍。",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "integer", minimum: 7, maximum: 365, description: "统计天数窗口，默认 30" },
        book_id: { type: "string", description: "可选：限定统计单本书" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_vocabulary",
    description: "查询生词本与间隔重复 (SRS) 复习统计。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "可选：搜索词条、释义、例句或书名" },
        book_id: { type: "string", description: "可选：按书籍筛选" },
        filter: { type: "string", enum: ["all", "due", "mastered"], description: "筛选状态，默认 all" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "返回条数，默认 50" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_pending_writes",
    description: "查看当前待确认/已确认的写入计划（两阶段写入状态）。",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["active", "planned", "confirmed", "applied", "cancelled", "failed"],
          description: "筛选状态，默认 active",
        },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "返回条数，默认 20" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_audit_logs",
    description: "查看 MCP 写操作审计日志（记录已执行、失败与已取消的写入）。",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 200, description: "返回条数，默认 30" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },

  // Two-phase write planning tools
  {
    name: "update_book_metadata",
    description:
      "【需两阶段确认】生成更新书籍元数据（书名、作者、简介、语言、系列、阅读状态、标签、书架）的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "书籍 ID" },
        title: { type: "string" },
        author: { type: "string" },
        description: { type: "string" },
        language: { type: "string" },
        series: { type: "string" },
        series_index: { type: ["number", "null"] },
        reading_status: {
          type: ["string", "null"],
          enum: ["unread", "reading", "finished", "auto", null],
        },
        tags: { type: "array", items: { type: "string" } },
        shelf_ids: { type: "array", items: { type: "string" } },
      },
      required: ["book_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "delete_book",
    description:
      "【高危·需两阶段确认】生成永久删除书籍及其文件、封面、进度和笔记的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "要删除的书籍 ID" },
      },
      required: ["book_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "create_shelf",
    description: "【需两阶段确认】生成创建自定义书架的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "书架名称" },
        description: { type: "string", description: "可选：书架简介" },
      },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "update_shelf",
    description: "【需两阶段确认】生成修改自定义书架名称或简介的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        shelf_id: { type: "string", description: "书架 ID" },
        name: { type: "string", description: "新书架名称" },
        description: { type: "string", description: "新简介" },
      },
      required: ["shelf_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "delete_shelf",
    description: "【需两阶段确认】生成删除自定义书架的写入计划（不会删除书籍本身），返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        shelf_id: { type: "string", description: "书架 ID" },
      },
      required: ["shelf_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "move_books_to_shelf",
    description: "【需两阶段确认】生成批量调整书籍所属书架的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        book_ids: { type: "array", items: { type: "string" }, description: "书籍 ID 列表" },
        add_shelf_ids: { type: "array", items: { type: "string" }, description: "要加入的书架 ID" },
        remove_shelf_ids: { type: "array", items: { type: "string" }, description: "要移出的书架 ID" },
        set_shelf_ids: { type: "array", items: { type: "string" }, description: "覆盖设置为这些书架 ID（不可与 add/remove 同传）" },
      },
      required: ["book_ids"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "create_highlight",
    description: "【需两阶段确认】生成在指定书籍添加划线/批注的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "书籍 ID" },
        text: { type: "string", description: "摘录原文" },
        note: { type: "string", description: "可选：批注内容" },
        color: { type: "string", enum: ["yellow", "green", "blue", "pink"], description: "颜色，默认 yellow" },
        chapter_title: { type: "string", description: "可选：章节标题" },
        cfi_range: { type: "string", description: "可选：EPUB CFI 范围或页码定位" },
      },
      required: ["book_id", "text"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "update_highlight",
    description: "【需两阶段确认】生成修改已有划线批注或颜色的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        highlight_id: { type: "string", description: "划线 ID" },
        note: { type: "string", description: "新批注内容" },
        color: { type: "string", enum: ["yellow", "green", "blue", "pink"], description: "新颜色" },
      },
      required: ["highlight_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "delete_highlight",
    description: "【需两阶段确认】生成删除划线的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        highlight_id: { type: "string", description: "划线 ID" },
      },
      required: ["highlight_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "create_bookmark",
    description: "【需两阶段确认】生成添加书签的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "书籍 ID" },
        label: { type: "string", description: "书签标题/说明" },
        cfi: { type: "string", description: "可选：定位 CFI；默认复用当前阅读位置" },
        percentage: { type: "number", minimum: 0, maximum: 100, description: "可选：进度百分比 (0-100)" },
      },
      required: ["book_id", "label"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "delete_bookmark",
    description: "【需两阶段确认】生成删除书签的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "书籍 ID" },
        bookmark_id: { type: "string", description: "书签 ID" },
      },
      required: ["book_id", "bookmark_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "update_reading_progress",
    description: "【需两阶段确认】生成更新指定书籍阅读进度的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "书籍 ID" },
        percentage: { type: "number", minimum: 0, maximum: 100, description: "阅读进度百分比 (0-100)" },
        chapter_title: { type: "string", description: "可选：当前章节名" },
        spine_index: { type: "integer", minimum: 0, description: "可选：章节索引 (0-based)" },
        cfi: { type: "string", description: "可选：定位 CFI" },
      },
      required: ["book_id", "percentage"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "save_vocabulary",
    description: "【需两阶段确认】生成新增或更新生词本词条的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        term: { type: "string", description: "词条或短语" },
        book_id: { type: "string", description: "可选：关联书籍 ID" },
        phonetic: { type: "string", description: "可选：音标" },
        meaning: { type: "string", description: "可选：释义" },
        translation: { type: "string", description: "可选：译文" },
        context: { type: "string", description: "可选：原文例句" },
        chapter_title: { type: "string", description: "可选：章节名" },
      },
      required: ["term"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "delete_vocabulary",
    description: "【需两阶段确认】生成删除生词本词条的写入计划，返回 plan_id。",
    inputSchema: {
      type: "object",
      properties: {
        vocab_id: { type: "string", description: "生词 ID" },
      },
      required: ["vocab_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },

  // Two-phase lifecycle controls
  {
    name: "confirm_write",
    description: "两阶段写入第 1 步确认：校验并确认一个待执行的写入计划（planned -> confirmed）。",
    inputSchema: {
      type: "object",
      properties: {
        plan_id: { type: "string", description: "写入计划 ID" },
      },
      required: ["plan_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "apply_write",
    description:
      "两阶段写入第 2 步执行：原子执行已确认的写入计划（confirmed -> applied）并写入审计日志。",
    inputSchema: {
      type: "object",
      properties: {
        plan_id: { type: "string", description: "已确认的写入计划 ID" },
      },
      required: ["plan_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "cancel_write",
    description: "取消尚未执行的写入计划（planned/confirmed -> cancelled）并记录审计日志。",
    inputSchema: {
      type: "object",
      properties: {
        plan_id: { type: "string", description: "要取消的写入计划 ID" },
      },
      required: ["plan_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

export const MCP_STATIC_RESOURCES: McpResourceDefinition[] = [
  {
    uri: "inkleaf://library/stats",
    name: "书库统计概览",
    description: "墨笺书库书籍、书架、笔记、生词本与阅读时长汇总统计",
    mimeType: "application/json",
  },
  {
    uri: "inkleaf://books",
    name: "书库全部书籍目录",
    description: "所有电子书的元数据、阅读进度与跳转链接",
    mimeType: "application/json",
  },
  {
    uri: "inkleaf://shelves",
    name: "书架与标签",
    description: "所有自定义书架与标签及其书籍计数",
    mimeType: "application/json",
  },
  {
    uri: "inkleaf://highlights",
    name: "近期划线与批注",
    description: "跨书最近的 100 条划线摘录与批注",
    mimeType: "application/json",
  },
  {
    uri: "inkleaf://reading-stats",
    name: "近 30 天阅读统计",
    description: "近 30 天阅读时长、连续天数与热力图统计",
    mimeType: "application/json",
  },
  {
    uri: "inkleaf://vocabulary",
    name: "生词本与复习进度",
    description: "生词本词条列表及间隔重复统计",
    mimeType: "application/json",
  },
];

export const MCP_RESOURCE_TEMPLATES: McpResourceTemplateDefinition[] = [
  {
    uriTemplate: "inkleaf://books/{bookId}",
    name: "单本书籍详情",
    description: "指定书籍的元数据、进度与笔记计数",
    mimeType: "application/json",
  },
  {
    uriTemplate: "inkleaf://books/{bookId}/toc",
    name: "单本书籍目录",
    description: "指定书籍的 EPUB 章节列表或 PDF 页数信息",
    mimeType: "application/json",
  },
  {
    uriTemplate: "inkleaf://books/{bookId}/progress",
    name: "单本书籍阅读进度",
    description: "指定书籍当前的阅读百分比、章节与定位",
    mimeType: "application/json",
  },
  {
    uriTemplate: "inkleaf://books/{bookId}/highlights",
    name: "单本书籍划线与批注",
    description: "指定书籍下的全部划线与批注",
    mimeType: "application/json",
  },
];

// ─── Shared Data Builders ────────────────────────────────────────────

function buildLibraryStats() {
  const books = listBooks();
  const shelves = listShelves();
  const tags = listTags();
  const highlights = listAllHighlights();
  const bookmarks = listAllBookmarks();
  const vocabStats = getVocabularyStats();
  const readingStats = getReadingStatsSummary({ days: 30 });

  const byFormat: Record<string, number> = { epub: 0, pdf: 0, mobi: 0 };
  const byStatus: Record<string, number> = { unread: 0, reading: 0, finished: 0 };
  for (const b of books) {
    const fmt =
      b.format || (b.file_path.toLowerCase().endsWith(".pdf") ? "pdf" : "epub");
    byFormat[fmt] = (byFormat[fmt] || 0) + 1;
    const st = b.reading_status || "unread";
    byStatus[st] = (byStatus[st] || 0) + 1;
  }

  return {
    total_books: books.length,
    by_format: byFormat,
    by_status: byStatus,
    total_shelves: shelves.length,
    total_tags: tags.length,
    total_highlights: highlights.length,
    total_bookmarks: bookmarks.length,
    vocabulary: vocabStats,
    reading_time: {
      total_seconds: readingStats.totalSeconds,
      today_seconds: readingStats.todaySeconds,
      week_seconds: readingStats.weekSeconds,
      month_seconds: readingStats.monthSeconds,
      current_streak_days: readingStats.currentStreakDays,
      longest_streak_days: readingStats.longestStreakDays,
    },
  };
}

function buildBookDetail(bookId: string) {
  const book = getBookById(bookId);
  if (!book) return null;
  const progress = getProgress(bookId);
  const highlights = listHighlights(bookId);
  const bookmarks = listBookmarks(bookId);
  return {
    book: sanitizeBookForMcp(book),
    progress: progress
      ? {
          percentage: progress.percentage,
          chapter_title: progress.chapter_title,
          spine_index: progress.spine_index,
          cfi: progress.cfi,
          updated_at: progress.updated_at,
        }
      : null,
    highlight_count: highlights.length,
    bookmark_count: bookmarks.length,
  };
}

async function buildBookToc(bookId: string) {
  const book = getBookById(bookId);
  if (!book) return null;
  const filePath = resolveBookDiskPath(book);
  if (!filePath) {
    throw new McpDomainError("电子书文件不存在");
  }
  if (isPdfBook(book)) {
    const totalPages = await getPdfPageCount(
      filePath,
      getBookPdfPassword(bookId) || undefined
    );
    return {
      book_id: book.id,
      title: book.title,
      format: "pdf",
      total_pages: totalPages,
      reader_url: `/read/${book.id}`,
      hint: "PDF 书籍请使用 get_book_content 并指定 1-based start_page 与 end_page 读取页面文本。",
    };
  }
  const chapters = await extractEpubChapters(filePath);
  return {
    book_id: book.id,
    title: book.title,
    format: book.format || "epub",
    total_chapters: chapters.length,
    reader_url: `/read/${book.id}`,
    chapters: chapters.map((c) => ({
      index: c.index,
      title: c.title,
      href: c.href,
      char_count: c.text.length,
    })),
  };
}

// ─── Write Plan Execution Engine ─────────────────────────────────────

function executeWritePlan(
  action: string,
  payload: Record<string, unknown>
): { result: Record<string, unknown>; entityId: string | null } {
  switch (action) {
    case "update_book_metadata": {
      const bookId = String(payload.book_id || "");
      const patch = (payload.patch || {}) as Parameters<typeof updateBookMetadata>[1];
      if (Array.isArray(patch.shelf_ids) && patch.shelf_ids.length > 0) {
        const missing = validateShelfIdsExist(patch.shelf_ids);
        if (missing.length > 0) {
          throw new McpDomainError(`书架不存在：${missing.join(", ")}`);
        }
      }
      const updated = updateBookMetadata(bookId, patch);
      if (!updated) throw new McpDomainError("目标书籍不存在或已被删除");
      return {
        result: { book: sanitizeBookForMcp(updated) },
        entityId: updated.id,
      };
    }

    case "delete_book": {
      const bookId = String(payload.book_id || "");
      const ok = deleteBook(bookId);
      if (!ok) throw new McpDomainError("目标书籍不存在或已被删除");
      return {
        result: { deleted: true, book_id: bookId },
        entityId: bookId,
      };
    }

    case "create_shelf": {
      const shelf = createShelf({
        name: String(payload.name || ""),
        description:
          typeof payload.description === "string" ? payload.description : "",
      });
      return {
        result: { shelf },
        entityId: shelf.id,
      };
    }

    case "update_shelf": {
      const shelfId = String(payload.shelf_id || "");
      const patch: { name?: string; description?: string } = {};
      if (typeof payload.name === "string") patch.name = payload.name;
      if (typeof payload.description === "string")
        patch.description = payload.description;
      const updated = updateShelf(shelfId, patch);
      if (!updated) throw new McpDomainError("目标书架不存在");
      return {
        result: { shelf: updated },
        entityId: updated.id,
      };
    }

    case "delete_shelf": {
      const shelfId = String(payload.shelf_id || "");
      const ok = deleteShelf(shelfId);
      if (!ok) throw new McpDomainError("目标书架不存在");
      return {
        result: { deleted: true, shelf_id: shelfId },
        entityId: shelfId,
      };
    }

    case "move_books_to_shelf": {
      const bookIds = Array.isArray(payload.book_ids)
        ? (payload.book_ids as string[])
        : [];
      const missingBooks = validateBookIdsExist(bookIds);
      if (missingBooks.length > 0) {
        throw new McpDomainError(`目标书籍不存在：${missingBooks.join(", ")}`);
      }
      const addShelfIds = Array.isArray(payload.add_shelf_ids)
        ? (payload.add_shelf_ids as string[])
        : undefined;
      const removeShelfIds = Array.isArray(payload.remove_shelf_ids)
        ? (payload.remove_shelf_ids as string[])
        : undefined;
      const setShelfIds = Array.isArray(payload.set_shelf_ids)
        ? (payload.set_shelf_ids as string[])
        : undefined;
      const allTargetShelves = [
        ...(addShelfIds || []),
        ...(removeShelfIds || []),
        ...(setShelfIds || []),
      ];
      const missingShelves = validateShelfIdsExist(allTargetShelves);
      if (missingShelves.length > 0) {
        throw new McpDomainError(`目标书架不存在：${missingShelves.join(", ")}`);
      }

      const updatedIds = batchUpdateBooks(bookIds, {
        addShelfIds,
        removeShelfIds,
        setShelfIds,
      });
      return {
        result: { updated_count: updatedIds.length, updated_book_ids: updatedIds },
        entityId: updatedIds[0] ?? null,
      };
    }

    case "create_highlight": {
      const bookId = String(payload.book_id || "");
      if (!getBookById(bookId)) throw new McpDomainError("目标书籍不存在");
      const created = createHighlight({
        book_id: bookId,
        text: String(payload.text || ""),
        note: typeof payload.note === "string" ? payload.note : "",
        color: VALID_HIGHLIGHT_COLORS.has(payload.color as HighlightColor)
          ? (payload.color as HighlightColor)
          : "yellow",
        chapter_title:
          typeof payload.chapter_title === "string" ? payload.chapter_title : "",
        cfi_range:
          typeof payload.cfi_range === "string" && payload.cfi_range.trim()
            ? payload.cfi_range.trim()
            : `mcp:note:${crypto.randomUUID()}`,
      });
      return {
        result: { highlight: created, reader_url: `/read/${bookId}` },
        entityId: created.id,
      };
    }

    case "update_highlight": {
      const highlightId = String(payload.highlight_id || "");
      const patch: { note?: string; color?: HighlightColor } = {};
      if (typeof payload.note === "string") patch.note = payload.note;
      if (VALID_HIGHLIGHT_COLORS.has(payload.color as HighlightColor)) {
        patch.color = payload.color as HighlightColor;
      }
      const updated = updateHighlightById(highlightId, patch);
      if (!updated) throw new McpDomainError("目标划线不存在");
      return {
        result: { highlight: updated },
        entityId: updated.id,
      };
    }

    case "delete_highlight": {
      const highlightId = String(payload.highlight_id || "");
      const ok = deleteHighlightById(highlightId);
      if (!ok) throw new McpDomainError("目标划线不存在");
      return {
        result: { deleted: true, highlight_id: highlightId },
        entityId: highlightId,
      };
    }

    case "create_bookmark": {
      const bookId = String(payload.book_id || "");
      if (!getBookById(bookId)) throw new McpDomainError("目标书籍不存在");
      const existingProgress = getProgress(bookId);
      const cfi =
        typeof payload.cfi === "string" && payload.cfi.trim()
          ? payload.cfi.trim()
          : existingProgress?.cfi || `mcp:bookmark:${crypto.randomUUID()}`;
      const percentage =
        typeof payload.percentage === "number" && Number.isFinite(payload.percentage)
          ? Math.max(0, Math.min(100, payload.percentage))
          : existingProgress?.percentage ?? 0;
      const created = createBookmark({
        book_id: bookId,
        label: String(payload.label || ""),
        cfi,
        percentage,
      });
      return {
        result: { bookmark: created, reader_url: `/read/${bookId}` },
        entityId: created.id,
      };
    }

    case "delete_bookmark": {
      const bookId = String(payload.book_id || "");
      const bookmarkId = String(payload.bookmark_id || "");
      const ok = deleteBookmark(bookmarkId, bookId);
      if (!ok) throw new McpDomainError("目标书签不存在");
      return {
        result: { deleted: true, book_id: bookId, bookmark_id: bookmarkId },
        entityId: bookmarkId,
      };
    }

    case "update_reading_progress": {
      const bookId = String(payload.book_id || "");
      if (!getBookById(bookId)) throw new McpDomainError("目标书籍不存在");
      const existing = getProgress(bookId);
      const pct = Math.max(0, Math.min(100, Number(payload.percentage ?? 0)));
      const cfi =
        typeof payload.cfi === "string" && payload.cfi.trim()
          ? payload.cfi.trim()
          : existing?.cfi || `mcp:progress:${Math.round(pct * 100) / 100}`;
      const updated = upsertProgress({
        book_id: bookId,
        cfi,
        percentage: pct,
        chapter_title:
          typeof payload.chapter_title === "string"
            ? payload.chapter_title
            : existing?.chapter_title || "",
        spine_index:
          typeof payload.spine_index === "number" &&
          Number.isFinite(payload.spine_index)
            ? Math.max(0, Math.floor(payload.spine_index))
            : existing?.spine_index ?? 0,
      });
      return {
        result: { progress: updated, reader_url: `/read/${bookId}` },
        entityId: bookId,
      };
    }

    case "save_vocabulary": {
      const bookId =
        typeof payload.book_id === "string" && payload.book_id.trim()
          ? payload.book_id.trim()
          : null;
      const book = bookId ? getBookById(bookId) : null;
      if (bookId && !book) throw new McpDomainError("关联书籍不存在");
      const saved = upsertVocabulary({
        term: String(payload.term || ""),
        bookId,
        bookTitle: book?.title || "",
        phonetic: typeof payload.phonetic === "string" ? payload.phonetic : undefined,
        meaning: typeof payload.meaning === "string" ? payload.meaning : undefined,
        translation:
          typeof payload.translation === "string" ? payload.translation : undefined,
        context: typeof payload.context === "string" ? payload.context : undefined,
        chapterTitle:
          typeof payload.chapter_title === "string"
            ? payload.chapter_title
            : undefined,
        lookupMode: "mcp",
      });
      return {
        result: { item: saved.item, created: saved.created },
        entityId: saved.item.id,
      };
    }

    case "delete_vocabulary": {
      const vocabId = String(payload.vocab_id || "");
      const ok = deleteVocabulary(vocabId);
      if (!ok) throw new McpDomainError("目标生词不存在");
      return {
        result: { deleted: true, vocab_id: vocabId },
        entityId: vocabId,
      };
    }

    default:
      throw new McpDomainError(`未知写入操作类型：${action}`);
  }
}

function planResponse(plan: ReturnType<typeof createMcpWritePlan>) {
  return toolSuccess({
    requires_confirmation: true,
    plan_id: plan.id,
    action: plan.action,
    status: plan.status,
    summary: plan.summary,
    expires_at: plan.expires_at,
    next_steps: [
      `1. 向用户确认上述变更摘要后，调用 confirm_write({ plan_id: "${plan.id}" })`,
      `2. 再调用 apply_write({ plan_id: "${plan.id}" }) 执行变更（或调用 cancel_write 放弃）`,
    ],
  });
}

// ─── Tool Call Dispatcher ────────────────────────────────────────────

async function handleToolCall(
  name: string,
  args: Record<string, unknown>
) {
  switch (name) {
    // ── Read tools ──
    case "health": {
      const mcp = getMcpSettings();
      const books = listBooks();
      return toolSuccess({
        status: "ok",
        server: MCP_SERVER_INFO,
        protocol_version: MCP_DEFAULT_PROTOCOL_VERSION,
        allow_writes: mcp.allowWrites,
        books_count: books.length,
        timestamp: Date.now(),
      });
    }

    case "library_stats": {
      return toolSuccess(buildLibraryStats());
    }

    case "list_books":
    case "search_books": {
      const query = (asString(args.query, 200) || "").toLowerCase();
      if (name === "search_books" && !query) {
        return toolError("请提供搜索关键词 query");
      }
      const format = asString(args.format, 16);
      const status = asString(args.status, 16);
      const shelfId = asString(args.shelf_id, 120);
      const tag = asString(args.tag, 80)?.toLowerCase();
      const sort = asString(args.sort, 20) || "recent";
      const limit = clampInt(args.limit, name === "search_books" ? 20 : 30, 1, 100);
      const offset = clampInt(args.offset, 0, 0, 10000);

      let items = listBooks();
      if (query) {
        items = items.filter((b) => {
          const tagsStr = (b.tags || []).join(" ").toLowerCase();
          return (
            b.title.toLowerCase().includes(query) ||
            b.author.toLowerCase().includes(query) ||
            b.description.toLowerCase().includes(query) ||
            (b.series || "").toLowerCase().includes(query) ||
            tagsStr.includes(query)
          );
        });
      }
      if (format && (format === "epub" || format === "pdf" || format === "mobi")) {
        items = items.filter(
          (b) =>
            (b.format || (b.file_path.toLowerCase().endsWith(".pdf") ? "pdf" : "epub")) ===
            format
        );
      }
      if (status && (status === "unread" || status === "reading" || status === "finished")) {
        items = items.filter((b) => (b.reading_status || "unread") === status);
      }
      if (shelfId) {
        items = items.filter((b) => (b.shelf_ids || []).includes(shelfId));
      }
      if (tag) {
        items = items.filter((b) =>
          (b.tags || []).some((t) => t.toLowerCase() === tag)
        );
      }

      if (sort === "created") {
        items.sort((a, b) => b.created_at - a.created_at);
      } else if (sort === "progress") {
        items.sort((a, b) => (b.percentage ?? 0) - (a.percentage ?? 0));
      } else if (sort === "title") {
        items.sort((a, b) => a.title.localeCompare(b.title, "zh-Hans-CN"));
      } else if (sort === "author") {
        items.sort((a, b) => a.author.localeCompare(b.author, "zh-Hans-CN"));
      }

      const total = items.length;
      const sliced = items.slice(offset, offset + limit).map(sanitizeBookForMcp);
      return toolSuccess({
        total,
        offset,
        limit,
        books: sliced,
      });
    }

    case "get_book": {
      const bookId = asString(args.book_id, 120);
      if (!bookId) return toolError("缺少必需参数 book_id");
      const detail = buildBookDetail(bookId);
      if (!detail) return toolError("书籍不存在");
      return toolSuccess(detail);
    }

    case "get_book_toc": {
      const bookId = asString(args.book_id, 120);
      if (!bookId) return toolError("缺少必需参数 book_id");
      try {
        const toc = await buildBookToc(bookId);
        if (!toc) return toolError("书籍不存在");
        return toolSuccess(toc);
      } catch (err) {
        return toolError(toSafeMcpError(err, "读取书籍目录失败"));
      }
    }

    case "get_book_content": {
      const bookId = asString(args.book_id, 120);
      if (!bookId) return toolError("缺少必需参数 book_id");
      const book = getBookById(bookId);
      if (!book) return toolError("书籍不存在");
      const filePath = resolveBookDiskPath(book);
      if (!filePath) return toolError("电子书文件不存在");

      const maxChars = clampInt(args.max_chars, 16000, 500, 40000);
      try {
        if (isPdfBook(book)) {
          const password = getBookPdfPassword(bookId) || undefined;
          const totalPages = await getPdfPageCount(filePath, password);
          if (totalPages <= 0) {
            return toolSuccess({
              book_id: book.id,
              title: book.title,
              format: "pdf",
              total_pages: 0,
              pages: [],
            });
          }
          const startPage = clampInt(args.start_page, 1, 1, 1_000_000);
          if (startPage > totalPages) {
            return toolError(
              `起始页码 ${startPage} 超出总页数（本书共 ${totalPages} 页）`
            );
          }
          const requestedEnd = clampInt(
            args.end_page,
            startPage + 2,
            startPage,
            startPage + 9
          );
          const endPage = Math.min(totalPages, Math.min(requestedEnd, startPage + 9));
          const { pages } = await extractPdfPageRange(
            filePath,
            startPage - 1,
            endPage - 1,
            {
              password,
              ocrPages: getPdfOcrPagesMap(bookId),
            }
          );

          let remaining = maxChars;
          let truncated = false;
          const outPages = [];
          for (const p of pages) {
            if (remaining <= 0) {
              truncated = true;
              break;
            }
            const text =
              p.text.length > remaining
                ? ((truncated = true), p.text.slice(0, remaining))
                : p.text;
            remaining -= text.length;
            outPages.push({
              page: p.index + 1,
              title: p.title,
              text,
            });
          }

          return toolSuccess({
            book_id: book.id,
            title: book.title,
            format: "pdf",
            total_pages: totalPages,
            start_page: outPages[0]?.page ?? startPage,
            end_page: outPages[outPages.length - 1]?.page ?? endPage,
            truncated,
            reader_url: `/read/${book.id}`,
            pages: outPages,
          });
        }

        const chapters = await extractEpubChapters(filePath);
        if (chapters.length === 0) {
          return toolSuccess({
            book_id: book.id,
            title: book.title,
            format: book.format || "epub",
            total_chapters: 0,
            chapters: [],
          });
        }
        const startChapter = clampInt(args.start_chapter, 0, 0, 1_000_000);
        if (startChapter >= chapters.length) {
          return toolError(
            `起始章节索引 ${startChapter} 超出范围（本书共 ${chapters.length} 章，索引 0..${chapters.length - 1}）`
          );
        }
        const requestedEnd = clampInt(
          args.end_chapter,
          startChapter,
          startChapter,
          Math.min(chapters.length - 1, startChapter + 4)
        );
        const endChapter = Math.min(
          chapters.length - 1,
          Math.min(requestedEnd, startChapter + 4)
        );

        let remaining = maxChars;
        let truncated = false;
        const outChapters = [];
        for (let i = startChapter; i <= endChapter; i++) {
          const ch = chapters[i];
          if (remaining <= 0) {
            truncated = true;
            break;
          }
          const text =
            ch.text.length > remaining
              ? ((truncated = true), ch.text.slice(0, remaining))
              : ch.text;
          remaining -= text.length;
          outChapters.push({
            index: ch.index,
            title: ch.title,
            href: ch.href,
            text,
          });
        }

        return toolSuccess({
          book_id: book.id,
          title: book.title,
          format: book.format || "epub",
          total_chapters: chapters.length,
          start_chapter: outChapters[0]?.index ?? startChapter,
          end_chapter: outChapters[outChapters.length - 1]?.index ?? endChapter,
          truncated,
          reader_url: `/read/${book.id}`,
          chapters: outChapters,
        });
      } catch (err) {
        return toolError(toSafeMcpError(err, "读取书籍正文失败"));
      }
    }

    case "search_book_content": {
      const query = asString(args.query, 200);
      if (!query) return toolError("缺少必需参数 query");
      const bookId = asString(args.book_id, 120);
      const maxResults = clampInt(args.max_results, 30, 1, 100);
      const maxBooks = clampInt(args.max_books, 10, 1, 20);

      const targetBooks: Book[] = [];
      if (bookId) {
        const b = getBookById(bookId);
        if (!b) return toolError("书籍不存在");
        targetBooks.push(b);
      } else {
        targetBooks.push(...listBooks().slice(0, maxBooks));
      }

      const results: Array<{
        book_id: string;
        book_title: string;
        author: string;
        reader_url: string;
        chapter_index: number;
        chapter_title: string;
        href: string;
        excerpt: string;
      }> = [];
      let scannedBooks = 0;
      let partial = false;
      const deadline = Date.now() + SEARCH_WALL_BUDGET_MS;

      for (const b of targetBooks) {
        if (results.length >= maxResults) break;
        if (scannedBooks > 0 && Date.now() >= deadline) {
          partial = true;
          break;
        }
        const filePath = resolveBookDiskPath(b);
        if (!filePath) continue;
        scannedBooks += 1;
        const remaining = maxResults - results.length;
        try {
          const matches = isPdfBook(b)
            ? await searchPdfText(filePath, query, Math.min(remaining, 15), {
                password: getBookPdfPassword(b.id),
                ocrPages: getPdfOcrPagesMap(b.id),
              })
            : await searchEpubText(filePath, query, Math.min(remaining, 15));
          for (const m of matches) {
            results.push({
              book_id: b.id,
              book_title: b.title,
              author: b.author,
              reader_url: `/read/${b.id}`,
              chapter_index: m.chapterIndex,
              chapter_title: m.chapterTitle,
              href: m.href,
              excerpt: m.excerpt,
            });
            if (results.length >= maxResults) break;
          }
        } catch {
          // Skip unreadable/encrypted books without breaking multi-book search
        }
      }

      return toolSuccess({
        query,
        scanned_books: scannedBooks,
        partial,
        total_matches: results.length,
        matches: results,
      });
    }

    case "list_bookshelves": {
      return toolSuccess({
        shelves: listShelves(),
        tags: listTags(),
      });
    }

    case "list_highlights": {
      const bookId = asString(args.book_id, 120);
      const query = asString(args.query, 200);
      const colorRaw = asString(args.color, 20);
      if (colorRaw && !VALID_HIGHLIGHT_COLORS.has(colorRaw as HighlightColor)) {
        return toolError("无效的颜色筛选，仅支持 yellow / green / blue / pink");
      }
      const color = colorRaw as HighlightColor | undefined;
      const hasNote = args.has_note === true ? true : undefined;
      const limit = clampInt(args.limit, 50, 1, 200);

      const all = listAllHighlights({ bookId, q: query, color, hasNote });
      return toolSuccess({
        total: all.length,
        highlights: all.slice(0, limit).map((h) => ({
          id: h.id,
          book_id: h.book_id,
          book_title: h.book_title,
          book_author: h.book_author,
          chapter_title: h.chapter_title,
          text: h.text,
          note: h.note,
          color: h.color,
          created_at: h.created_at,
          updated_at: h.updated_at,
          reader_url: `/read/${h.book_id}`,
        })),
      });
    }

    case "list_bookmarks": {
      const bookId = asString(args.book_id, 120);
      const limit = clampInt(args.limit, 50, 1, 200);
      const all = listAllBookmarks(bookId);
      const bookTitleMap = new Map(listBooks().map((b) => [b.id, b.title]));
      return toolSuccess({
        total: all.length,
        bookmarks: all.slice(0, limit).map((bm) => ({
          id: bm.id,
          book_id: bm.book_id,
          book_title: bookTitleMap.get(bm.book_id) || "",
          label: bm.label,
          percentage: bm.percentage,
          cfi: bm.cfi,
          created_at: bm.created_at,
          reader_url: `/read/${bm.book_id}`,
        })),
      });
    }

    case "get_reading_progress": {
      const bookId = asString(args.book_id, 120);
      if (bookId) {
        const book = getBookById(bookId);
        if (!book) return toolError("书籍不存在");
        const progress = getProgress(bookId);
        return toolSuccess({
          book_id: book.id,
          title: book.title,
          reading_status: book.reading_status || "unread",
          reader_url: `/read/${book.id}`,
          progress,
        });
      }
      const books = listBooks()
        .filter((b) => (b.percentage ?? 0) > 0 || b.progress_updated_at)
        .map((b) => ({
          book_id: b.id,
          title: b.title,
          author: b.author,
          format: b.format || "epub",
          reading_status: b.reading_status || "unread",
          percentage: Number(b.percentage ?? 0),
          chapter_title: b.chapter_title || "",
          progress_updated_at: b.progress_updated_at ?? null,
          reader_url: `/read/${b.id}`,
        }));
      return toolSuccess({
        total: books.length,
        items: books,
      });
    }

    case "get_reading_recap": {
      const bookId = asString(args.book_id, 120);
      if (!bookId) return toolError("缺少必需参数 book_id");
      const book = getBookById(bookId);
      if (!book) return toolError("书籍不存在");
      const filePath = resolveBookDiskPath(book);
      if (!filePath) return toolError("电子书文件不存在");

      const progress = getProgress(bookId);
      const currentSpineIndex = Math.max(0, progress?.spine_index ?? 0);
      const query = asString(args.query, 400) || "";
      const maxPassages = clampInt(args.max_passages, 8, 1, 16);
      const maxChars = clampInt(args.max_chars, 10000, 1000, 24000);

      try {
        const rag = await retrieveBookPassages({
          book,
          filePath,
          query,
          currentSpineIndex,
          spoilerFree: true,
          scope: "book",
          maxPassages,
          maxChars,
          biasMode: query ? "qa" : "recap",
          spoilerGranularity: "chapter",
        });

        return toolSuccess({
          book_id: book.id,
          title: book.title,
          author: book.author,
          reader_url: `/read/${book.id}`,
          current_progress: {
            percentage: Number(progress?.percentage ?? 0),
            chapter_title: progress?.chapter_title || "",
            spine_index: currentSpineIndex,
          },
          spoiler_free: true,
          read_scope_label: rag.readScopeLabel,
          coverage: rag.coverage,
          passages: rag.passages.map((p) => ({
            ref: p.ref,
            chapter_index: p.chapterIndex,
            chapter_title: p.chapterTitle,
            page: p.page,
            text: p.text,
          })),
        });
      } catch (err) {
        return toolError(toSafeMcpError(err, "获取防剧透前情回顾失败"));
      }
    }

    case "get_reading_stats": {
      const days = clampInt(args.days, 30, 7, 365);
      const bookId = asString(args.book_id, 120);
      return toolSuccess(getReadingStatsSummary({ days, bookId }));
    }

    case "list_vocabulary": {
      const query = asString(args.query, 200);
      const bookId = asString(args.book_id, 120);
      const filterRaw = asString(args.filter, 20);
      const filter =
        filterRaw === "due" || filterRaw === "mastered" ? filterRaw : "all";
      const limit = clampInt(args.limit, 50, 1, 200);
      const items = listVocabulary({ q: query, bookId, filter });
      return toolSuccess({
        stats: getVocabularyStats(),
        total: items.length,
        items: items.slice(0, limit),
      });
    }

    case "list_pending_writes": {
      const statusRaw = asString(args.status, 20) || "active";
      const valid = new Set([
        "active",
        "planned",
        "confirmed",
        "applied",
        "cancelled",
        "failed",
      ]);
      const status = valid.has(statusRaw)
        ? (statusRaw as McpWritePlanStatus | "active")
        : "active";
      const limit = clampInt(args.limit, 20, 1, 100);
      return toolSuccess({
        plans: listMcpWritePlans({ status, limit }),
      });
    }

    case "list_audit_logs": {
      const limit = clampInt(args.limit, 30, 1, 200);
      return toolSuccess({
        logs: listMcpAuditLogs(limit),
      });
    }

    // ── Two-phase write planning tools ──
    case "update_book_metadata": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const bookId = asString(args.book_id, 120);
      if (!bookId) return toolError("缺少必需参数 book_id");
      const book = getBookById(bookId);
      if (!book) return toolError("书籍不存在");

      const patch: Record<string, unknown> = {};
      if (args.title !== undefined) {
        if (typeof args.title !== "string" || !args.title.trim()) {
          return toolError("书名 title 不能为空");
        }
        patch.title = args.title.trim().slice(0, 300);
      }
      if (args.author !== undefined) {
        if (typeof args.author !== "string") {
          return toolError("作者 author 必须为字符串");
        }
        patch.author = args.author.trim().slice(0, 200);
      }
      if (args.description !== undefined) {
        if (typeof args.description !== "string") {
          return toolError("简介 description 必须为字符串");
        }
        patch.description = args.description.trim().slice(0, 4000);
      }
      if (args.language !== undefined) {
        if (typeof args.language !== "string") {
          return toolError("语言 language 必须为字符串");
        }
        patch.language = args.language.trim().slice(0, 40);
      }
      if (args.series !== undefined) {
        if (typeof args.series !== "string") {
          return toolError("系列 series 必须为字符串");
        }
        patch.series = args.series.trim().slice(0, 200);
      }
      if (args.series_index !== undefined) {
        if (args.series_index === null) {
          patch.series_index = null;
        } else if (
          typeof args.series_index === "number" &&
          Number.isFinite(args.series_index) &&
          args.series_index >= 0
        ) {
          patch.series_index = args.series_index;
        } else {
          return toolError("系列序号 series_index 必须为非负数字或 null");
        }
      }
      if (args.reading_status !== undefined) {
        if (args.reading_status === null) {
          patch.reading_status = null;
        } else if (
          typeof args.reading_status === "string" &&
          VALID_READING_STATUSES.has(args.reading_status as ReadingStatus | "auto")
        ) {
          patch.reading_status = args.reading_status;
        } else {
          return toolError(
            "无效的阅读状态 reading_status，仅支持 unread / reading / finished / auto / null"
          );
        }
      }

      const tagsRes = parseStrictStringArray(args.tags, "tags", 50, 60);
      if (!tagsRes.ok) return toolError(tagsRes.error);
      if (tagsRes.values !== undefined) patch.tags = tagsRes.values;

      const shelfIdsRes = parseStrictStringArray(
        args.shelf_ids,
        "shelf_ids",
        200,
        120
      );
      if (!shelfIdsRes.ok) return toolError(shelfIdsRes.error);
      if (shelfIdsRes.values !== undefined) {
        const missing = validateShelfIdsExist(shelfIdsRes.values);
        if (missing.length > 0) {
          return toolError(`以下书架 ID 不存在：${missing.join(", ")}`);
        }
        patch.shelf_ids = shelfIdsRes.values;
      }

      if (Object.keys(patch).length === 0) {
        return toolError("请至少提供一个要修改的元数据字段");
      }

      const plan = createMcpWritePlan({
        action: "update_book_metadata",
        summary: `更新《${book.title}》的元数据字段：${Object.keys(patch).join("、")}`,
        payload: { book_id: bookId, patch },
      });
      return planResponse(plan);
    }

    case "delete_book": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const bookId = asString(args.book_id, 120);
      if (!bookId) return toolError("缺少必需参数 book_id");
      const book = getBookById(bookId);
      if (!book) return toolError("书籍不存在");

      const plan = createMcpWritePlan({
        action: "delete_book",
        summary: `永久删除书籍《${book.title}》（${book.author}）及其文件、进度与全部笔记`,
        payload: { book_id: bookId },
      });
      return planResponse(plan);
    }

    case "create_shelf": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const shelfName = asString(args.name, 60);
      if (!shelfName) return toolError("缺少必需参数 name（书架名称不能为空）");
      if (hasShelfNameCollision(shelfName)) {
        return toolError(`书架「${shelfName}」已存在`);
      }
      const description = asString(args.description, 300) || "";

      const plan = createMcpWritePlan({
        action: "create_shelf",
        summary: `创建书架「${shelfName}」`,
        payload: { name: shelfName, description },
      });
      return planResponse(plan);
    }

    case "update_shelf": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const shelfId = asString(args.shelf_id, 120);
      if (!shelfId) return toolError("缺少必需参数 shelf_id");
      const shelf = getShelfById(shelfId);
      if (!shelf) return toolError("书架不存在");

      let nextName: string | undefined;
      if (args.name !== undefined) {
        if (typeof args.name !== "string" || !args.name.trim()) {
          return toolError("书架名称 name 不能为空");
        }
        nextName = args.name.trim().slice(0, 60);
        if (hasShelfNameCollision(nextName, shelfId)) {
          return toolError(`书架「${nextName}」已存在`);
        }
      }
      let nextDesc: string | undefined;
      if (args.description !== undefined) {
        if (typeof args.description !== "string") {
          return toolError("书架简介 description 必须为字符串");
        }
        nextDesc = args.description.trim().slice(0, 300);
      }
      if (nextName === undefined && nextDesc === undefined) {
        return toolError("请提供要修改的 name 或 description");
      }

      const plan = createMcpWritePlan({
        action: "update_shelf",
        summary: `修改书架「${shelf.name}」${nextName ? ` -> 「${nextName}」` : ""}`,
        payload: {
          shelf_id: shelfId,
          ...(nextName !== undefined ? { name: nextName } : {}),
          ...(nextDesc !== undefined ? { description: nextDesc } : {}),
        },
      });
      return planResponse(plan);
    }

    case "delete_shelf": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const shelfId = asString(args.shelf_id, 120);
      if (!shelfId) return toolError("缺少必需参数 shelf_id");
      const shelf = getShelfById(shelfId);
      if (!shelf) return toolError("书架不存在");

      const plan = createMcpWritePlan({
        action: "delete_shelf",
        summary: `删除书架「${shelf.name}」（共关联 ${shelf.book_count} 本书，书籍本身不会被删除）`,
        payload: { shelf_id: shelfId },
      });
      return planResponse(plan);
    }

    case "move_books_to_shelf": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const bookIdsRes = parseStrictStringArray(args.book_ids, "book_ids", 100, 120);
      if (!bookIdsRes.ok) return toolError(bookIdsRes.error);
      if (!bookIdsRes.values || bookIdsRes.values.length === 0) {
        return toolError("请提供至少一个有效的 book_ids");
      }
      const missingBooks = validateBookIdsExist(bookIdsRes.values);
      if (missingBooks.length > 0) {
        return toolError(`以下书籍 ID 不存在：${missingBooks.join(", ")}`);
      }

      const addRes = parseStrictStringArray(
        args.add_shelf_ids,
        "add_shelf_ids",
        50,
        120
      );
      if (!addRes.ok) return toolError(addRes.error);
      const removeRes = parseStrictStringArray(
        args.remove_shelf_ids,
        "remove_shelf_ids",
        50,
        120
      );
      if (!removeRes.ok) return toolError(removeRes.error);
      const setRes = parseStrictStringArray(
        args.set_shelf_ids,
        "set_shelf_ids",
        50,
        120
      );
      if (!setRes.ok) return toolError(setRes.error);

      if (
        setRes.values !== undefined &&
        ((addRes.values && addRes.values.length > 0) ||
          (removeRes.values && removeRes.values.length > 0))
      ) {
        return toolError(
          "set_shelf_ids 不可与 add_shelf_ids 或 remove_shelf_ids 同时使用"
        );
      }

      const hasEffectiveOp =
        setRes.values !== undefined ||
        (addRes.values !== undefined && addRes.values.length > 0) ||
        (removeRes.values !== undefined && removeRes.values.length > 0);
      if (!hasEffectiveOp) {
        return toolError(
          "请提供非空的 add_shelf_ids / remove_shelf_ids，或显式提供 set_shelf_ids"
        );
      }

      const allShelves = [
        ...(addRes.values || []),
        ...(removeRes.values || []),
        ...(setRes.values || []),
      ];
      const missingShelves = validateShelfIdsExist(allShelves);
      if (missingShelves.length > 0) {
        return toolError(`以下书架 ID 不存在：${missingShelves.join(", ")}`);
      }

      const summary =
        setRes.values !== undefined && setRes.values.length === 0
          ? `清空 ${bookIdsRes.values.length} 本书籍的书架归属`
          : `批量调整 ${bookIdsRes.values.length} 本书籍的书架归属`;

      const plan = createMcpWritePlan({
        action: "move_books_to_shelf",
        summary,
        payload: {
          book_ids: bookIdsRes.values,
          ...(addRes.values && addRes.values.length > 0
            ? { add_shelf_ids: addRes.values }
            : {}),
          ...(removeRes.values && removeRes.values.length > 0
            ? { remove_shelf_ids: removeRes.values }
            : {}),
          ...(setRes.values !== undefined ? { set_shelf_ids: setRes.values } : {}),
        },
      });
      return planResponse(plan);
    }

    case "create_highlight": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const bookId = asString(args.book_id, 120);
      const text = asString(args.text, 4000);
      if (!bookId || !text) return toolError("缺少必需参数 book_id 或 text");
      const book = getBookById(bookId);
      if (!book) return toolError("书籍不存在");
      const note = asString(args.note, 4000) || "";
      let color: HighlightColor = "yellow";
      if (args.color !== undefined) {
        if (
          typeof args.color !== "string" ||
          !VALID_HIGHLIGHT_COLORS.has(args.color as HighlightColor)
        ) {
          return toolError("无效的划线颜色 color，仅支持 yellow / green / blue / pink");
        }
        color = args.color as HighlightColor;
      }
      const chapterTitle = asString(args.chapter_title, 200) || "";
      const cfiRange = asString(args.cfi_range, 500) || "";

      const plan = createMcpWritePlan({
        action: "create_highlight",
        summary: `在《${book.title}》添加划线：「${text.slice(0, 36)}${text.length > 36 ? "…" : ""}」`,
        payload: {
          book_id: bookId,
          text,
          note,
          color,
          chapter_title: chapterTitle,
          cfi_range: cfiRange,
        },
      });
      return planResponse(plan);
    }

    case "update_highlight": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const highlightId = asString(args.highlight_id, 120);
      if (!highlightId) return toolError("缺少必需参数 highlight_id");
      const existing = getHighlightById(highlightId);
      if (!existing) return toolError("划线不存在");

      const patch: Record<string, unknown> = { highlight_id: highlightId };
      if (args.note !== undefined) {
        if (typeof args.note !== "string") {
          return toolError("批注 note 必须为字符串");
        }
        patch.note = args.note.slice(0, 4000);
      }
      if (args.color !== undefined) {
        if (
          typeof args.color !== "string" ||
          !VALID_HIGHLIGHT_COLORS.has(args.color as HighlightColor)
        ) {
          return toolError("无效的划线颜色 color，仅支持 yellow / green / blue / pink");
        }
        patch.color = args.color;
      }
      if (patch.note === undefined && patch.color === undefined) {
        return toolError("请提供要修改的 note 或 color");
      }

      const plan = createMcpWritePlan({
        action: "update_highlight",
        summary: `更新《${existing.book_title}》的划线批注或颜色`,
        payload: patch,
      });
      return planResponse(plan);
    }

    case "delete_highlight": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const highlightId = asString(args.highlight_id, 120);
      if (!highlightId) return toolError("缺少必需参数 highlight_id");
      const existing = getHighlightById(highlightId);
      if (!existing) return toolError("划线不存在");

      const plan = createMcpWritePlan({
        action: "delete_highlight",
        summary: `删除《${existing.book_title}》的一条划线：「${existing.text.slice(0, 32)}${existing.text.length > 32 ? "…" : ""}」`,
        payload: { highlight_id: highlightId },
      });
      return planResponse(plan);
    }

    case "create_bookmark": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const bookId = asString(args.book_id, 120);
      const label = asString(args.label, 200);
      if (!bookId || !label) return toolError("缺少必需参数 book_id 或 label");
      const book = getBookById(bookId);
      if (!book) return toolError("书籍不存在");
      const cfi = asString(args.cfi, 500);
      let percentage: number | undefined;
      if (args.percentage !== undefined) {
        if (
          typeof args.percentage !== "number" ||
          !Number.isFinite(args.percentage) ||
          args.percentage < 0 ||
          args.percentage > 100
        ) {
          return toolError("进度 percentage 必须为 0 至 100 之间的数字");
        }
        percentage = args.percentage;
      }

      const plan = createMcpWritePlan({
        action: "create_bookmark",
        summary: `在《${book.title}》添加书签：「${label}」`,
        payload: {
          book_id: bookId,
          label,
          ...(cfi ? { cfi } : {}),
          ...(percentage !== undefined ? { percentage } : {}),
        },
      });
      return planResponse(plan);
    }

    case "delete_bookmark": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const bookId = asString(args.book_id, 120);
      const bookmarkId = asString(args.bookmark_id, 120);
      if (!bookId || !bookmarkId)
        return toolError("缺少必需参数 book_id 或 bookmark_id");
      const book = getBookById(bookId);
      if (!book) return toolError("书籍不存在");
      const exists = listBookmarks(bookId).find((b) => b.id === bookmarkId);
      if (!exists) return toolError("书签不存在");

      const plan = createMcpWritePlan({
        action: "delete_bookmark",
        summary: `删除《${book.title}》的书签：「${exists.label}」`,
        payload: { book_id: bookId, bookmark_id: bookmarkId },
      });
      return planResponse(plan);
    }

    case "update_reading_progress": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const bookId = asString(args.book_id, 120);
      if (!bookId) return toolError("缺少必需参数 book_id");
      const book = getBookById(bookId);
      if (!book) return toolError("书籍不存在");
      if (
        typeof args.percentage !== "number" ||
        !Number.isFinite(args.percentage) ||
        args.percentage < 0 ||
        args.percentage > 100
      ) {
        return toolError("进度 percentage 必须为 0 至 100 之间的有效数字");
      }
      const percentage = args.percentage;
      const chapterTitle = asString(args.chapter_title, 200);
      let spineIndex: number | undefined;
      if (args.spine_index !== undefined) {
        if (
          typeof args.spine_index !== "number" ||
          !Number.isInteger(args.spine_index) ||
          args.spine_index < 0
        ) {
          return toolError("章节索引 spine_index 必须为非负整数");
        }
        spineIndex = args.spine_index;
      }
      const cfi = asString(args.cfi, 500);

      const plan = createMcpWritePlan({
        action: "update_reading_progress",
        summary: `更新《${book.title}》阅读进度至 ${percentage.toFixed(1)}%${chapterTitle ? `（${chapterTitle}）` : ""}`,
        payload: {
          book_id: bookId,
          percentage,
          ...(chapterTitle !== undefined ? { chapter_title: chapterTitle } : {}),
          ...(spineIndex !== undefined ? { spine_index: spineIndex } : {}),
          ...(cfi !== undefined ? { cfi } : {}),
        },
      });
      return planResponse(plan);
    }

    case "save_vocabulary": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const term = asString(args.term, 160);
      if (!term) return toolError("缺少必需参数 term");
      const bookId = asString(args.book_id, 120);
      if (bookId && !getBookById(bookId)) {
        return toolError("关联书籍不存在");
      }

      const plan = createMcpWritePlan({
        action: "save_vocabulary",
        summary: `保存生词「${term}」至生词本`,
        payload: {
          term,
          book_id: bookId || null,
          phonetic: asString(args.phonetic, 120),
          meaning: asString(args.meaning, 4000),
          translation: asString(args.translation, 4000),
          context: asString(args.context, 1200),
          chapter_title: asString(args.chapter_title, 200),
        },
      });
      return planResponse(plan);
    }

    case "delete_vocabulary": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const vocabId = asString(args.vocab_id, 120);
      if (!vocabId) return toolError("缺少必需参数 vocab_id");
      const existing = getVocabularyById(vocabId);
      if (!existing) return toolError("生词不存在");

      const plan = createMcpWritePlan({
        action: "delete_vocabulary",
        summary: `从生词本删除词条「${existing.term}」`,
        payload: { vocab_id: vocabId },
      });
      return planResponse(plan);
    }

    // ── Two-phase lifecycle tools ──
    case "confirm_write": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const planId = asString(args.plan_id, 120);
      if (!planId) return toolError("缺少必需参数 plan_id");
      const res = confirmMcpWritePlan(planId);
      if (!res.ok) {
        return toolError(
          res.reason,
          res.plan ? { status: res.plan.status } : undefined
        );
      }
      return toolSuccess({
        confirmed: true,
        plan_id: res.plan.id,
        action: res.plan.action,
        status: res.plan.status,
        summary: res.plan.summary,
        next_step: `调用 apply_write({ plan_id: "${res.plan.id}" }) 执行该写入计划`,
      });
    }

    case "apply_write": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const planId = asString(args.plan_id, 120);
      if (!planId) return toolError("缺少必需参数 plan_id");

      const outcome = executeConfirmedMcpWritePlan(
        planId,
        (plan) => executeWritePlan(plan.action, plan.payload),
        (err) => toSafeMcpError(err, "执行写入计划失败")
      );
      if (!outcome.ok) {
        return toolError(
          outcome.reason,
          outcome.status ? { plan_id: planId, status: outcome.status } : undefined
        );
      }
      return toolSuccess({
        applied: true,
        plan_id: planId,
        action: outcome.plan.action,
        summary: outcome.plan.summary,
        status: outcome.plan.status,
        audit_id: outcome.audit.id,
        result: outcome.result,
      });
    }

    case "cancel_write": {
      const denied = ensureWritesAllowed();
      if (denied) return toolError(denied);
      const planId = asString(args.plan_id, 120);
      if (!planId) return toolError("缺少必需参数 plan_id");
      const res = cancelMcpWritePlan(planId);
      if (!res.ok) {
        return toolError(
          res.reason,
          res.plan ? { status: res.plan.status } : undefined
        );
      }
      return toolSuccess({
        cancelled: true,
        plan_id: res.plan.id,
        action: res.plan.action,
        status: res.plan.status,
      });
    }

    default:
      return null;
  }
}

// ─── Resource Reader ─────────────────────────────────────────────────

async function handleResourceRead(uri: string): Promise<{
  contents: Array<{ uri: string; mimeType: string; text: string }>;
} | null> {
  const wrap = (data: unknown) => ({
    contents: [
      {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(data, null, 2),
      },
    ],
  });

  if (uri === "inkleaf://library/stats") {
    return wrap(buildLibraryStats());
  }
  if (uri === "inkleaf://books") {
    return wrap({ books: listBooks().map(sanitizeBookForMcp) });
  }
  if (uri === "inkleaf://shelves") {
    return wrap({ shelves: listShelves(), tags: listTags() });
  }
  if (uri === "inkleaf://highlights") {
    const items = listAllHighlights().slice(0, 100).map((h) => ({
      id: h.id,
      book_id: h.book_id,
      book_title: h.book_title,
      book_author: h.book_author,
      chapter_title: h.chapter_title,
      text: h.text,
      note: h.note,
      color: h.color,
      created_at: h.created_at,
      reader_url: `/read/${h.book_id}`,
    }));
    return wrap({ total: items.length, highlights: items });
  }
  if (uri === "inkleaf://reading-stats") {
    return wrap(getReadingStatsSummary({ days: 30 }));
  }
  if (uri === "inkleaf://vocabulary") {
    return wrap({
      stats: getVocabularyStats(),
      items: listVocabulary().slice(0, 200),
    });
  }

  const bookSubMatch = /^inkleaf:\/\/books\/([^/]+)(?:\/(toc|progress|highlights))?$/.exec(
    uri
  );
  if (bookSubMatch) {
    let bookId: string;
    try {
      bookId = decodeURIComponent(bookSubMatch[1]);
    } catch {
      return null;
    }
    const sub = bookSubMatch[2];
    if (!sub) {
      const detail = buildBookDetail(bookId);
      return detail ? wrap(detail) : null;
    }
    if (sub === "toc") {
      const toc = await buildBookToc(bookId);
      return toc ? wrap(toc) : null;
    }
    if (sub === "progress") {
      const book = getBookById(bookId);
      if (!book) return null;
      return wrap({
        book_id: book.id,
        title: book.title,
        reading_status: book.reading_status || "unread",
        progress: getProgress(bookId),
        reader_url: `/read/${book.id}`,
      });
    }
    if (sub === "highlights") {
      const book = getBookById(bookId);
      if (!book) return null;
      return wrap({
        book_id: book.id,
        title: book.title,
        highlights: listHighlights(bookId),
        reader_url: `/read/${book.id}`,
      });
    }
  }

  return null;
}

// ─── JSON-RPC 2.0 Dispatcher ─────────────────────────────────────────

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function rpcResult(
  id: string | number | null,
  result: unknown
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    result,
  };
}

function isValidRequestId(val: unknown): val is string | number {
  return (
    typeof val === "string" ||
    (typeof val === "number" && Number.isFinite(val))
  );
}

export async function handleMcpJsonRpcMessage(
  raw: unknown
): Promise<McpDispatchOutcome> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      response: rpcError(null, -32600, "Invalid Request"),
      httpStatus: 400,
    };
  }
  const msg = raw as Partial<JsonRpcRequest>;
  if (msg.jsonrpc !== "2.0") {
    return {
      response: rpcError(null, -32600, "Invalid JSON-RPC 2.0 request"),
      httpStatus: 400,
    };
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
  const hasMethod = Object.prototype.hasOwnProperty.call(msg, "method");

  // Accept incoming JSON-RPC responses from clients per MCP Streamable HTTP spec
  if (!hasMethod) {
    const hasResultOrError =
      Object.prototype.hasOwnProperty.call(msg, "result") ||
      Object.prototype.hasOwnProperty.call(msg, "error");
    if (hasResultOrError && hasId && (isValidRequestId(msg.id) || msg.id === null)) {
      return { response: null };
    }
    return {
      response: rpcError(null, -32600, "Invalid JSON-RPC 2.0 request"),
      httpStatus: 400,
    };
  }

  if (typeof msg.method !== "string" || !msg.method.trim()) {
    return {
      response: rpcError(
        hasId && isValidRequestId(msg.id) ? msg.id : null,
        -32600,
        "Invalid JSON-RPC method"
      ),
      httpStatus: 400,
    };
  }

  // JSON-RPC notifications (no id) require no response body
  if (!hasId) {
    return { response: null };
  }

  // MCP RequestId must be string or finite number (id: null or other types rejected)
  if (!isValidRequestId(msg.id)) {
    return {
      response: rpcError(null, -32600, "Invalid Request: id must be a string or number"),
      httpStatus: 400,
    };
  }

  const id = msg.id;
  const method = msg.method;

  if (
    msg.params !== undefined &&
    (typeof msg.params !== "object" ||
      msg.params === null ||
      Array.isArray(msg.params))
  ) {
    return {
      response: rpcError(id, -32602, "Invalid params: expected an object"),
    };
  }
  const params = (msg.params as Record<string, unknown> | undefined) ?? {};

  switch (method) {
    case "initialize": {
      const requested =
        typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(
        requested
      )
        ? requested
        : MCP_DEFAULT_PROTOCOL_VERSION;
      return {
        protocolVersion,
        response: rpcResult(id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: MCP_SERVER_INFO,
          instructions:
            "InkLeaf (墨笺) 个人书库 MCP 服务。可使用只读工具与 inkleaf:// 资源检索书库、章节、笔记、生词本与防剧透前情回顾；所有写操作工具均采用两阶段安全确认：先调用写操作工具生成 plan_id，再依次调用 confirm_write 与 apply_write 执行（或 cancel_write 取消）。",
        }),
      };
    }

    case "ping":
      return { response: rpcResult(id, {}) };

    case "tools/list":
      return {
        response: rpcResult(id, {
          tools: MCP_TOOL_DEFINITIONS,
        }),
      };

    case "tools/call": {
      const toolName = asString(params.name, 100);
      if (!toolName) {
        return { response: rpcError(id, -32602, "Missing tool name") };
      }
      if (
        params.arguments !== undefined &&
        (typeof params.arguments !== "object" ||
          params.arguments === null ||
          Array.isArray(params.arguments))
      ) {
        return {
          response: rpcError(id, -32602, "Invalid params: arguments must be an object"),
        };
      }
      const toolArgs =
        (params.arguments as Record<string, unknown> | undefined) ?? {};
      const result = await handleToolCall(toolName, toolArgs);
      if (!result) {
        return { response: rpcError(id, -32602, `Unknown tool: ${toolName}`) };
      }
      return { response: rpcResult(id, result) };
    }

    case "resources/list":
      return {
        response: rpcResult(id, {
          resources: MCP_STATIC_RESOURCES,
        }),
      };

    case "resources/templates/list":
      return {
        response: rpcResult(id, {
          resourceTemplates: MCP_RESOURCE_TEMPLATES,
        }),
      };

    case "resources/read": {
      const uri = asString(params.uri, 500);
      if (!uri) {
        return { response: rpcError(id, -32602, "Missing resource uri") };
      }
      try {
        const res = await handleResourceRead(uri);
        if (!res) {
          return { response: rpcError(id, -32002, `Resource not found: ${uri}`) };
        }
        return { response: rpcResult(id, res) };
      } catch (err) {
        return {
          response: rpcError(
            id,
            -32603,
            toSafeMcpError(err, "读取资源失败")
          ),
        };
      }
    }

    default:
      return {
        response: rpcError(id, -32601, `Method not found: ${method}`),
      };
  }
}
