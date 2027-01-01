import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  getBookById,
  listAllAiMessages,
  listAllBookmarks,
  listAllHighlights,
  listBooks,
} from "@/lib/db";
import {
  encodeRfc5987Value,
  formatLibraryNotesExport,
  parseExportFormat,
  safeDownloadBasename,
} from "@/lib/export-notes";
import { HighlightColor } from "@/lib/types";

export const runtime = "nodejs";

const VALID_COLORS = new Set<HighlightColor>(["yellow", "green", "blue", "pink"]);

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const sp = req.nextUrl.searchParams;
  const format = parseExportFormat(sp.get("format"));
  if (!format) {
    return NextResponse.json(
      { error: "不支持的导出格式（仅支持 md、json、csv）" },
      { status: 400 }
    );
  }

  const q = sp.get("q") || undefined;
  const bookId = sp.get("bookId") || undefined;
  const rawColor = sp.get("color");
  const hasNote = sp.get("hasNote") === "1" || sp.get("hasNote") === "true";

  let color: HighlightColor | undefined;
  if (rawColor && rawColor !== "all") {
    if (!VALID_COLORS.has(rawColor as HighlightColor)) {
      return NextResponse.json({ error: "无效的高亮颜色筛选" }, { status: 400 });
    }
    color = rawColor as HighlightColor;
  }

  try {
    let targetBook = null;
    if (bookId) {
      targetBook = getBookById(bookId);
      if (!targetBook) {
        return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
      }
    }

    const isFiltered = Boolean(q || color || hasNote);
    const books = targetBook ? [targetBook] : listBooks();
    const highlights = listAllHighlights({ q, bookId, color, hasNote });
    const bookmarks = isFiltered ? [] : listAllBookmarks(bookId);
    const includeAi = sp.get("ai") !== "0";
    const aiMessages =
      format === "md" && includeAi && !isFiltered
        ? listAllAiMessages(targetBook?.id)
        : [];

    const { content, contentType, extension } = formatLibraryNotesExport({
      books,
      highlights,
      bookmarks,
      includeBookmarks: !isFiltered,
      format,
      aiMessages,
      includeAi,
    });

    const inline = sp.get("inline") === "1";
    const dateTag = new Date().toISOString().slice(0, 10);
    const baseLabel = targetBook
      ? safeDownloadBasename(targetBook.title, "book")
      : `墨笺全库笔记-${dateTag}`;
    const downloadName = targetBook
      ? `${baseLabel}-笔记.${extension}`
      : `${baseLabel}.${extension}`;
    const asciiFallback = targetBook
      ? `book-notes.${extension}`
      : `inkleaf-notes-${dateTag}.${extension}`;
    const encoded = encodeRfc5987Value(downloadName);

    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };
    if (!inline) {
      headers[
        "Content-Disposition"
      ] = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
    }

    return new NextResponse(content, { status: 200, headers });
  } catch (err) {
    console.error("Failed to export library notes:", err);
    return NextResponse.json({ error: "导出笔记失败" }, { status: 500 });
  }
}
