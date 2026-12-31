import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  deleteBook,
  getBookById,
  getBookPdfPassword,
  getBookPdfPreferences,
  getProgress,
  listBookmarks,
  listHighlights,
  listShelves,
  listTags,
  touchBookOpened,
  updateBookMetadata,
} from "@/lib/db";
import { ReadingStatus } from "@/lib/types";

export const runtime = "nodejs";

const VALID_STATUS_PATCH = new Set(["unread", "reading", "finished", "auto"]);

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const book = getBookById(id);
  if (!book) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  touchBookOpened(id);
  const freshBook = getBookById(id) ?? book;
  const progress = getProgress(id);
  const bookmarks = listBookmarks(id);
  const highlights = listHighlights(id);
  const isPdf =
    freshBook.format === "pdf" ||
    freshBook.file_path.toLowerCase().endsWith(".pdf");
  const pdfPassword = isPdf ? getBookPdfPassword(id) : "";
  const pdfPrefs = isPdf ? getBookPdfPreferences(id) : undefined;

  return NextResponse.json({
    book: freshBook,
    progress,
    bookmarks,
    highlights,
    ...(pdfPassword ? { pdfPassword } : {}),
    ...(pdfPrefs ? { pdfPrefs } : {}),
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "请求参数无效" }, { status: 400 });
  }

  const patch: {
    title?: string;
    author?: string;
    description?: string;
    language?: string;
    series?: string;
    series_index?: number | null;
    reading_status?: ReadingStatus | "auto" | null;
    tags?: string[];
    shelf_ids?: string[];
  } = {};

  if (typeof body.title === "string") {
    if (!body.title.trim()) {
      return NextResponse.json({ error: "书名不能为空" }, { status: 400 });
    }
    patch.title = body.title;
  }
  if (typeof body.author === "string") patch.author = body.author;
  if (typeof body.description === "string") patch.description = body.description;
  if (typeof body.language === "string") patch.language = body.language;
  if (typeof body.series === "string") patch.series = body.series;

  if (body.series_index !== undefined) {
    if (
      body.series_index === null ||
      (typeof body.series_index === "string" && !body.series_index.trim())
    ) {
      patch.series_index = null;
    } else if (typeof body.series_index === "number") {
      if (!Number.isFinite(body.series_index) || body.series_index < 0) {
        return NextResponse.json({ error: "系列序号必须为非负数字" }, { status: 400 });
      }
      patch.series_index = body.series_index;
    } else if (typeof body.series_index === "string") {
      const parsed = Number(body.series_index.trim());
      if (!Number.isFinite(parsed) || parsed < 0) {
        return NextResponse.json({ error: "系列序号必须为非负数字" }, { status: 400 });
      }
      patch.series_index = parsed;
    } else {
      return NextResponse.json({ error: "系列序号必须为非负数字" }, { status: 400 });
    }
  }

  if (body.reading_status !== undefined) {
    if (body.reading_status === null) {
      patch.reading_status = null;
    } else if (
      typeof body.reading_status === "string" &&
      VALID_STATUS_PATCH.has(body.reading_status)
    ) {
      patch.reading_status = body.reading_status as ReadingStatus | "auto";
    } else {
      return NextResponse.json({ error: "无效的阅读状态" }, { status: 400 });
    }
  }

  if (Array.isArray(body.tags)) {
    if (body.tags.length > 50) {
      return NextResponse.json({ error: "单本书最多设置 50 个标签" }, { status: 400 });
    }
    patch.tags = body.tags.filter((t: unknown): t is string => typeof t === "string");
  }
  if (Array.isArray(body.shelf_ids)) {
    if (body.shelf_ids.length > 200) {
      return NextResponse.json({ error: "单本书最多归属 200 个书架" }, { status: 400 });
    }
    patch.shelf_ids = body.shelf_ids.filter(
      (s: unknown): s is string => typeof s === "string"
    );
  }

  try {
    const updated = updateBookMetadata(id, patch);
    if (!updated) {
      return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
    }
    return NextResponse.json({
      book: updated,
      shelves: listShelves(),
      tags: listTags(),
    });
  } catch (err) {
    console.error("Failed to update book metadata:", err);
    return NextResponse.json({ error: "更新书籍信息失败" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const ok = deleteBook(id);
  if (!ok) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }
  return NextResponse.json({
    ok: true,
    shelves: listShelves(),
    tags: listTags(),
  });
}
